import { test, expect } from "bun:test"
import { Bus } from "../src/bus"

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
