import { test } from "node:test"
import { expect } from "expect"
import { Bus } from "../src/bus"

test("active child events keep inherited limits but detached tasks start with their own policy", async () => {
  const bus = new Bus()
  const ctx = bus.scope("task", new AbortController().signal)
  const gate = Promise.withResolvers<void>()
  const values: string[] = []
  ctx.use("log", (v, next) => next("marked " + v))
  ctx.on("log", (v) => {
    values.push(String(v))
  })
  ctx.handle("child", async () => {
    await gate.promise
    await ctx.emit("log", "child")
  })
  let child!: Promise<unknown>, detached!: Promise<void>
  ctx.handle("outer", () => {
    child = ctx.request("child", null)
    detached = gate.promise.then(() => ctx.emit("log", "later"))
  })
  await ctx.request("outer", null, { middleware: false })
  gate.resolve()
  await Promise.all([child, detached])
  expect(values.sort()).toEqual(["child", "marked later"])
})

test("middleware wraps selected response and can change routing", async () => {
  const bus = new Bus()
  const a = bus.scope("a", new AbortController().signal)
  const b = bus.scope("b", new AbortController().signal)
  a.use("x", async (v, next) => "[" + (await next(v + "!")) + "]", 10)
  b.use("x", async (v, next) => "(" + (await next(v)) + ")")
  a.handle(
    "x",
    () => 0,
    (v) => v === "no",
  )
  b.handle(
    "x",
    (v, m) => m.origin + v,
    (v) => v === "ok!",
  )
  expect(await a.request("x", "ok")).toBe("[(aok!)]")
  await expect(a.request("x", "unknown")).rejects.toThrow("没有插件")
})
test("all subscribers run even if one fails", async () => {
  const ctx = new Bus().scope("a", new AbortController().signal)
  let count = 0
  ctx.on("x", () => {
    throw Error("bad")
  })
  ctx.on("x", () => {
    count++
  })
  await expect(ctx.emit("x", 0)).rejects.toThrow("broadcast")
  expect(count).toBe(1)
})
test("unload cancels pending dispatch and unregisters handlers", async () => {
  const bus = new Bus(),
    stop = new AbortController()
  const a = bus.scope("a", new AbortController().signal)
  bus.scope("b", stop.signal).handle("x", () => new Promise(() => {}))
  const task = a.request("x", 0)
  stop.abort()
  await expect(task).rejects.toThrow()
  await expect(a.request("x", 0)).rejects.toThrow("没有插件")
})

test("middleware policies filter by owner and event, snapshot arrays, and isolate nested and concurrent calls", async () => {
  const bus = new Bus()
  const stop = new AbortController()
  const a = bus.scope("a", stop.signal)
  const b = bus.scope("b", new AbortController().signal)
  for (const [id, ctx] of [
    ["a", a],
    ["b", b],
  ] as const) {
    for (const name of ["outer", "inner", "notice"])
      ctx.use(name, (v, next) => next(String(v) + id))
  }
  b.handle("inner", (v) => v)
  const gate = Promise.withResolvers<void>()
  b.handle("outer", async (v) => {
    await gate.promise
    return b.request("inner", String(v) + "/", { middleware: true })
  })
  const allow = ["a"]
  const first = a.request("outer", "", {
    middleware: { allow, events: { inner: { allow: ["b"] } } },
  })
  allow.push("b")
  const second = a.request("outer", "", { middleware: false })
  const third = a.request("outer", "")
  gate.resolve()
  expect(await Promise.all([first, second, third])).toEqual(["a/b", "/", "ab/ab"])
  const observed: unknown[] = []
  b.on("notice", (v) => {
    observed.push(v)
  })
  a.setMiddlewarePolicy({ deny: ["b"] })
  await a.emit("notice", "")
  await a.emit("notice", "", { middleware: false })
  await a.emit("notice", "", { middleware: { allow: ["a", "b"], deny: ["a"] } })
  expect(observed).toEqual(["a", "", "b"])
  await expect(a.request("outer", "", { middleware: { allow: ["bad id"] } })).rejects.toThrow(
    "中间件策略",
  )
  stop.abort()
  const replacement = bus.scope("a", new AbortController().signal)
  expect(await replacement.request("outer", "")).toBe("b/b")
  await expect(
    replacement.request("outer", "", { signal: AbortSignal.abort(), middleware: false }),
  ).rejects.toThrow()
})
