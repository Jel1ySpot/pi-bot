import { test } from "node:test"
import { expect } from "expect"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { serve } from "../src/server"
import { completions } from "../src/builtins"
test("stream, regenerate, stop, recover history and enforce same origin", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-api-"))
  const app = await serve(root, 0, undefined, "test-key")
  try {
    const base = app.server.url + "api/"
    const post = (route: string, data: unknown, origin?: string) =>
      fetch(base + route, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-pi": "1",
          authorization: "Bearer test-key",
          ...(origin ? { origin } : {}),
        },
        body: JSON.stringify(data),
      })
    const id = crypto.randomUUID()
    const req = { id, text: "测试", model: "local/echo" }
    expect((await post("state", {}, "https://example.org")).status).toBe(403)
    const res = await post("send", req)
    expect(await res.text()).toContain('"status":"complete"')
    const pending = await post("send", { ...req, retry: true })
    expect((await post("send", req)).status).toBe(400)
    await post("stop", { id })
    expect(await pending.text()).toContain('"status":"stopped"')
    expect(await (await post("history", { id })).json()).toHaveLength(2)
    await post("delete", { id })
    expect(await (await post("history", { id })).json()).toHaveLength(0)
    await post("configure", { id: "openai", values: { key: "very-private", models: "a,b" } })
    await post("enable", { id: "openai" })
    const state = await (await post("state", {})).text()
    expect(state).not.toContain("very-private")
    expect(state).toContain("openai/b")
  } finally {
    await app.close()
    rmSync(root, { recursive: true, force: true })
  }
})
test("parse UTF8 SSE split across network chunks", async () => {
  const bytes = new TextEncoder().encode(
    'data: {"choices":[{"delta":{"content":"好"}}]}\r\n\r\ndata: [DONE]\n\n',
  )
  const stream = new ReadableStream({
    start(c) {
      for (const b of bytes) c.enqueue(Uint8Array.of(b))
      c.close()
    },
  })
  expect(await completions(new Response(stream))).toBe("好")
})
