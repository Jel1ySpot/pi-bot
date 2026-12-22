import { setTimeout as sleep } from "node:timers/promises"
import { test } from "node:test"
import { expect } from "expect"
import { Database } from "../src/sqlite"
import { createMemory } from "../src/memory"
import { Bus } from "../src/bus"
test("memory serializes turns, scopes by sender, persists, summarizes and recovers after errors", async () => {
  const db = new Database(":memory:")
  const signal = new AbortController().signal
  const bus = new Bus().scope("demo", signal)
  bus.handle("model.generate", async (m) => {
    if (m.messages.at(-1)?.content === "fail") throw Error("failed")
    await sleep(4)
    return String(m.messages.length)
  })
  const memory = createMemory(db, "test", signal, bus.request)
  const msg = { id: "1", bot: "tg", channel: "1", author: "alice", text: "hi" }
  const c = memory.forMessage(msg)
  const opts = { model: "demo/a" }
  expect(
    await Promise.all([c.generate("first", opts), memory.forMessage(msg).generate("second", opts)]),
  ).toEqual(["1", "3"])
  expect(memory.forMessage({ ...msg, author: "bob" }).history()).toHaveLength(0)
  expect(memory.forMessage({ ...msg, thread: "x" }).history()).toHaveLength(0)
  expect(c.history({ maxMessages: 2 })[0]?.content).toBe("second")
  await expect(c.generate("fail", opts)).rejects.toThrow("failed")
  expect(c.history()).toHaveLength(4)
  await c.summarize({ ...opts, keep: 2 })
  const again = createMemory(db, "test", signal, bus.request).forMessage(msg)
  expect(again.history().map((m) => m.role)).toEqual(["system", "user", "assistant"])
  await again.trim({ maxMessages: 1 })
  expect(again.history()).toHaveLength(1)
  await again.clear()
  expect(c.history()).toEqual([])
  db.close()
})
