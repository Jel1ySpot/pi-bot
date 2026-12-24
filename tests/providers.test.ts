import { listen } from "../src/platform"
import { test } from "node:test"
import { expect } from "expect"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { modelService, formats, presets } from "../src/providers"
import { Runtime } from "../src/runtime"
import { getBuiltinModels, getBuiltinProviders } from "@earendil-works/pi-ai/providers/all"

test("upgrade preserves disabled provider profiles and never exposes old labels or keys", async () => {
  const root = mkdtempSync(join(tmpdir(), "profile-upgrade-"))
  const previous = new Runtime(root)
  const profile = {
    provider: "legacy",
    models: ["one"],
    base: "http://127.0.0.1:9999/v1",
    key: "test-private",
    api: "openai-completions",
  }
  const id = modelService.previousId!
  previous.db.run("INSERT INTO plugins VALUES(?,?)", [
    id,
    JSON.stringify({
      manifest: { id },
      enabled: false,
      dynamic: { providers: { label: "old-label" } },
      config: { providers: [profile] },
    }),
  ])
  await previous.close()
  const app = new Runtime(root, [modelService])
  try {
    await app.start()
    const [info] = app.plugins.list()
    expect(info?.enabled).toBe(false)
    expect(info?.manifest.id).toBe("model-service")
    expect(JSON.stringify(info)).not.toContain("old-label")
    expect(JSON.stringify(info)).not.toContain("test-private")
    expect(app.db.query("SELECT id FROM plugins WHERE id=?").get(id)).toBeUndefined()
    await app.plugins.enable("model-service")
    expect(app.models()).toEqual(["legacy/one"])
  } finally {
    await app.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test("Provider presets cover the installed chat catalog and dispatch custom OpenAI and Ollama formats", async () => {
  for (const id of getBuiltinProviders()) {
    expect(presets[id]).toBeDefined()
    for (const m of getBuiltinModels(id)) expect(formats).toContain(m.api)
  }
  const seen: string[] = []
  let generation: Record<string, unknown> = {}
  let discoveryAuth: string | null = null
  const server = await listen({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname
      if (path === "/v1/models") {
        discoveryAuth = req.headers.get("authorization")
        return Response.json({ data: [{ id: "path/one" }, { id: "two" }, { id: "two" }] })
      }
      seen.push(path)
      const body = (await req.json()) as any
      if (path === "/v1/chat/completions") generation = body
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
  const root = mkdtempSync(join(tmpdir(), "providers-"))
  let app = new Runtime(root, [modelService])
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
        advanced: true,
        limits: { sampling: true, temperature: 0.25, topP: 0.85, maxTokens: 1234 },
      },
      { provider: "custom-b", models: ["two"], base, key: "test-key", api: "ollama-chat" },
      { ...presets.anthropic!, enabled: false },
    ]
    await app.plugins.configure("model-service", { providers })
    expect(app.models()).toEqual(["custom-a/path/one", "custom-b/two"])
    expect(JSON.stringify(app.plugins.list())).not.toContain("test-secret")
    const saved = (app.plugins.list()[0]!.values.providers as import("../src/sdk").Values[])[0]!
    expect(await app.action("model-service", "discover", saved, AbortSignal.timeout(2000))).toEqual(
      {
        ids: ["path/one", "two"],
        live: true,
      },
    )
    expect(String(discoveryAuth)).toBe("Bearer test-secret")
    await expect(
      app.action(
        "model-service",
        "discover",
        { ...saved, base: base + "/other" },
        AbortSignal.timeout(2000),
      ),
    ).rejects.toThrow("地址")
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
    expect(generation.temperature).toBe(0.25)
    expect(generation.top_p).toBe(0.85)
    expect(generation.max_tokens ?? generation.max_completion_tokens).toBe(1234)
    expect(generation).not.toHaveProperty("response_format")
    const input = {
      model: "custom-a/path/one",
      messages: [{ role: "user" as const, content: "Return a JSON object" }],
    }
    const options = {
      response_format: { type: "json_object" },
      onPayload: (payload: unknown) => {
        expect(payload).toMatchObject({ response_format: { type: "json_object" } })
        return { ...(payload as object), user: "fixture" }
      },
    }
    await c.request("model.generate", { ...input, options })
    expect(generation).toMatchObject({
      response_format: { type: "json_object" },
      user: "fixture",
      top_p: 0.85,
    })
    await c.request("model.step", {
      ...input,
      definitions: [],
      options: { response_format: { type: "json_object" } },
    })
    expect(generation.response_format).toEqual({ type: "json_object" })
    await c.request("model.generate", input)
    expect(generation).not.toHaveProperty("response_format")
    const count = seen.length
    await expect(
      c.request("model.generate", { ...input, options: { response_format: { type: " " } } }),
    ).rejects.toThrow("response_format")
    expect(seen.length).toBe(count)
    await app.close()
    app = new Runtime(root, [modelService])
    await app.start()
    expect(app.models()).toHaveLength(2)
  } finally {
    await app.close()
    await server.stop(true)
    rmSync(root, { recursive: true, force: true })
  }
})
