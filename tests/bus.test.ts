import { test } from "node:test"
import { expect } from "expect"
import { Bus } from "../src/bus"

test("targeted broadcasts select ready subscribers and preserve middleware and cancellation", async () => {
  const bus = new Bus()
  const stop = new AbortController()
  const sender = bus.scope("source", new AbortController().signal)
  const channel = sender.events.register<string>("demo.collect")
  const one = bus.scope("one", stop.signal)
  const two = bus.scope("two", new AbortController().signal)
  let ready = false
  const three = bus.scope("three", new AbortController().signal, () => ready)
  const log: string[] = []
  one.on(channel.name, (value, meta) => {
    log.push(meta.origin + "/" + value)
  })
  one.events.register<string>(channel.name).on(() => {
    log.push("also one")
  })
  two.on(channel.name, () => {
    log.push("two")
  })
  three.on(channel.name, () => {
    log.push("three")
  })
  sender.handle(channel.name, () => "ignored")
  two.use(channel.name, (value, next) => next("wrapped " + value))
  expect(channel.subscribers()).toEqual(["one", "two"])
  await channel.emitTo("one", "x")
  await channel.emitTo("three", "early")
  await expect(channel.emitTo("", "invalid")).rejects.toThrow()
  await expect(channel.emitTo("one", "cancel", AbortSignal.abort())).rejects.toThrow()
  expect(log).toEqual(["source/wrapped x", "also one"])
  ready = true
  stop.abort()
  expect(channel.subscribers()).toEqual(["two", "three"])
  await channel.emitTo("one", "late")
  await channel.emit("all")
  expect(log.slice(2)).toEqual(["two", "three"])
})

test("registered channels share dispatch by name and keep each owner's scope", async () => {
  const bus = new Bus()
  const stop = new AbortController()
  let ready = false
  const source = bus.scope("source", new AbortController().signal)
  const consumer = bus.scope("consumer", stop.signal, () => ready)
  const seen: string[] = []
  const receive = consumer.events.register<{ text: string }>("notes.created")
  receive.on(({ text }, meta) => {
    seen.push(meta.origin + "/" + text)
  })
  expect(consumer.events.register("notes.created")).toBe(receive)
  expect(source.events.list()).toEqual([])
  await source.emit("notes.created", { text: "early" })
  ready = true
  expect(source.events.list()).toEqual(["notes.created"])
  const send = source.events.register<{ text: string }>("notes.created")
  expect(source.events.list()).toEqual(["notes.created"])
  expect(new Bus().scope("source", new AbortController().signal).events.list()).toEqual([])
  await send.emit({ text: "new" })
  await source.emit("notes.created", { text: "legacy" })
  stop.abort()
  await send.emit({ text: "late" })
  expect(seen).toEqual(["source/new", "source/legacy"])
  expect(source.events.list()).toEqual(["notes.created"])
  expect(() => receive.on(() => {})).toThrow()
  await expect(receive.emit({ text: "late" })).rejects.toThrow()
  expect(() => source.events.register("  ")).toThrow()
})

test("registered requests support middleware policy, cancellation and removal", async () => {
  const bus = new Bus()
  const stop = new AbortController()
  const plugin = bus.scope("numbers", stop.signal)
  const caller = bus.scope("caller", new AbortController().signal)
  const channel = plugin.events.register<number, string>("numbers.format")
  channel.use((n, next) => next(n + 1))
  channel.handle(
    (n) => String(n),
    (n) => n > 0,
  )
  const formatted: string = await channel.request(1)
  expect(formatted).toBe("2")
  expect(await caller.request("numbers.format", 1, { middleware: false })).toBe("1")
  await expect(channel.request(-2)).rejects.toThrow("没有插件处理")
  await expect(channel.request(1, AbortSignal.abort())).rejects.toThrow()
  stop.abort()
  expect(caller.events.list()).toEqual([])
  await expect(caller.request("numbers.format", 1)).rejects.toThrow()
})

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
