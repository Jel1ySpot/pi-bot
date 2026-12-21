import { test, expect } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { omp, formats, presets } from "../src/omp"
import { Runtime } from "../src/runtime"
import { isBuiltinApi } from "@oh-my-pi/pi-ai"
import { getBundledModels, getBundledProviders } from "@oh-my-pi/pi-catalog"

test("OMP presets cover the installed chat catalog and dispatch custom OpenAI and Ollama formats", async () => {
  expect(formats.every(isBuiltinApi)).toBe(true)
  for (const id of getBundledProviders()) {
    if (getBundledModels(id).some((m) => isBuiltinApi(m.api))) expect(presets[id]).toBeDefined()
  }
  const seen: string[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname
      seen.push(path)
      const body = (await req.json()) as any
      if (path === "/api/chat")
        return new Response(
          JSON.stringify({
            model: "two",
            message: { role: "assistant", content: "hello" },
            done: true,
            done_reason: "stop",
          }) + "\n",
          { headers: { "content-type": "application/x-ndjson" } },
        )
      const chunk = {
        id: "chatcmpl-1",
        created: 1,
        model: body.model,
        object: "chat.completion.chunk",
        choices: [
          { index: 0, delta: { role: "assistant", content: "hello" }, finish_reason: "stop" },
        ],
      }
      return new Response("data: " + JSON.stringify(chunk) + "\n\ndata: [DONE]\n\n", {
        headers: { "content-type": "text/event-stream" },
      })
    },
  })
  const root = mkdtempSync(join(tmpdir(), "omp-"))
  let app = new Runtime(root, [omp])
  try {
    await app.start()
    const base = server.url.origin
    const providers: import("../src/sdk").Values[] = [
      {
        provider: "custom-a",
        models: ["path/one"],
        base: base + "/v1",
        key: "test-secret",
        api: "openai-completions",
      },
      { provider: "custom-b", models: ["two"], base, key: "test-key", api: "ollama-chat" },
      { ...presets.anthropic!, enabled: false },
    ]
    await app.plugins.configure("omp", { providers })
    expect(app.models()).toEqual(["custom-a/path/one", "custom-b/two"])
    expect(JSON.stringify(app.plugins.list())).not.toContain("test-secret")
    const c = app.bus.scope("web", new AbortController().signal)
    for (const model of app.models()) {
      const answer = await c.request(
        "model.generate",
        {
          model,
          messages: [
            { role: "system", content: "respond" },
            { role: "user", content: "hi" },
          ],
        },
        AbortSignal.timeout(4000),
      )
      expect(answer).toBe("hello")
    }
    expect(seen).toEqual(["/v1/chat/completions", "/api/chat"])
    await app.close()
    app = new Runtime(root, [omp])
    await app.start()
    expect(app.models()).toHaveLength(2)
  } finally {
    await app.close()
    await server.stop(true)
    rmSync(root, { recursive: true, force: true })
  }
}, 12000)
