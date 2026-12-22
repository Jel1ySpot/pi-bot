import { writeFile, mkdir } from "node:fs/promises"
import { listen } from "../src/platform"
import { test } from "node:test"
import { expect } from "expect"
import { mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { Runtime } from "../src/runtime"
import { builtins } from "../src/builtins"
import type { Context, Message } from "../src/sdk"
import { serve } from "../src/server"
import { httpClient } from "../src/remote"

test("Chat and Agent own independent selections, transform ephemeral context and pin tools", async () => {
  const root = mkdtempSync(join(tmpdir(), "selection-"))
  await mkdir(join(root, "storage/skills/file-skill"), { recursive: true })
  await writeFile(
    join(root, "storage/skills/file-skill/SKILL.md"),
    "---\nname: file-skill\ndescription: testing\n---\nfile body",
  )
  let ctx!: Context
  const observed: string[] = []
  let bad = false,
    invoked = 0
  const app = new Runtime(root, [
    ...builtins,
    {
      manifest: { api: 1, id: "demo", version: "1.0.0", name: "Demo", description: "", files: {} },
      enabled: true,
      plugin: {
        setup(c) {
          ctx = c
          c.context((d) => {
            d.messages.unshift({ role: "system", content: d.origin })
          }, 20)
          c.context((d) => {
            d.messages.at(-1)!.content += "!"
          }, 10)
          c.on("tool.started", (e) => {
            observed.push("start " + e.id)
          })
          c.on("tool.finished", (e) => {
            observed.push("end " + e.id)
          })
          c.tool(
            {
              id: "add",
              description: "add",
              inputSchema: {
                type: "object",
                required: ["n"],
                properties: { n: { type: "integer" } },
              },
            },
            (a) => {
              invoked++
              return { text: String(Number(a.n) + 1) }
            },
          )
          const dump = (r: { messages: Message[] }) => r.messages.map((m) => m.content).join("|")
          c.provider("demo", ["one"], dump, (r) => {
            if (r.previous) return { text: dump(r) + "|" + r.previous.results[0]!.text, calls: [] }
            return {
              text: "",
              calls: [
                { id: "a", name: bad ? "unlisted" : r.definitions[0]!.name, arguments: { n: 2 } },
              ],
            }
          })
        },
      },
    },
  ])
  try {
    await app.start()
    await ctx.settings.update("skills", {
      entries: [{ name: "inline", description: "describe", instructions: "secret instructions" }],
    })
    const catalog = await ctx.client.capabilities()
    expect(catalog.skills.map((s) => s.id).sort()).toEqual(["skills/file-skill", "skills/inline"])
    expect(JSON.stringify(catalog)).not.toContain("secret instructions")
    await ctx.settings.update("chat", { skills: ["skills/inline"] })
    await ctx.settings.update("agent", { skills: ["skills/file-skill"], tools: ["demo/add"] })
    const model = "demo/one"
    const chat = await ctx.client.chat.send("hi", { model })
    expect(chat.turn.content).toContain("chat|[Skill skills/inline]\nsecret instructions|hi!")
    expect(ctx.chat.history(chat.conversation)[0]?.content).toBe("hi")
    expect((await ctx.chat.send("hi", { model, skills: [], tools: [] })).turn.content).toBe(
      "chat|hi!",
    )
    const messages: Message[] = [{ role: "user", content: "ask" }]
    expect(await ctx.request("agent.run", { model, messages })).toBe(
      "agent|[Skill skills/file-skill]\nfile body|ask!|3",
    )
    expect(messages[0]?.content).toBe("ask")
    expect(observed).toEqual(["start demo/add", "end demo/add"])
    expect(await ctx.request("agent.run", { model, messages, skills: [], tools: [] })).toBe(
      "agent|ask!",
    )
    bad = true
    await expect(ctx.request("agent.run", { model, messages })).rejects.toThrow("未选择")
    await expect(
      ctx.request("tool.call", { id: "demo/add", arguments: { n: "invalid" } }),
    ).rejects.toThrow("参数")
    expect(invoked).toBe(1)
    const revision = catalog.tools[0]!.revision
    const executing = Promise.withResolvers<AbortSignal>()
    ctx.tool(
      { id: "wait", description: "test cancellation", inputSchema: { type: "object" } },
      (_, meta) => {
        executing.resolve(meta.signal)
        return new Promise((_, reject) =>
          meta.signal.addEventListener("abort", () => reject(meta.signal.reason), { once: true }),
        )
      },
    )
    const pending = app.bus
      .scope("another", AbortSignal.timeout(3000))
      .request("tool.call", { id: "demo/wait", arguments: {} })
      .catch(() => null)
    const signal = await executing.promise
    await app.plugins.reload("demo")
    expect(signal.aborted).toBe(true)
    expect(await pending).toBeNull()
    await expect(
      ctx.request("tool.call", { id: "demo/add", revision, arguments: { n: 2 } }),
    ).rejects.toThrow("重载")
    await app.plugins.disable("skills")
    expect((await ctx.client.capabilities()).skills).toHaveLength(0)
    await expect(
      ctx.request("model.generate", { model, messages, skills: ["skills/inline"] }),
    ).rejects.toThrow("skill.read")
  } finally {
    await app.close()
    rmSync(root, { recursive: true, force: true })
  }
})

const rpc = (m: any) => {
  const tool = {
    name: "double",
    description: "multiply",
    inputSchema: { type: "object", properties: { n: { type: "number" } }, required: ["n"] },
  }
  const data =
    m.method === "initialize"
      ? {
          protocolVersion: "2025-11-25",
          capabilities: { tools: {} },
          serverInfo: { name: "test", version: "1.0.0" },
        }
      : m.method === "tools/list"
        ? { tools: [tool, { ...tool, name: "other" }] }
        : m.method === "tools/call"
          ? { content: [{ type: "text", text: String(m.params.arguments.n * 2) }] }
          : null
  return {
    jsonrpc: "2.0",
    id: m.id,
    ...(data ? { result: data } : { error: { code: -32601, message: "not found" } }),
  }
}

test("MCP stdio connects, allows selected names, validates calls and closes its child", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-stdio-"))
  const script = join(dir, "rpc.js")
  await writeFile(
    script,
    `import {createInterface} from "node:readline"
  const rpc=${rpc.toString()}
  for await(const line of createInterface({input:process.stdin})){
    const msg=JSON.parse(line)
    if(msg.id!=null)console.log(JSON.stringify(rpc(msg)))
  }`,
  )
  const app = new Runtime(dir, builtins)
  try {
    await app.start()
    await app.settings.update("mcp", {
      servers: [
        {
          transport: "stdio",
          id: "local",
          command: process.execPath,
          args: [script],
          allow: ["double"],
        },
      ],
    })
    await app.plugins.enable("mcp")
    const c = app.client("test", new AbortController().signal)
    const id = "mcp/local/double"
    expect((await c.capabilities()).tools.map((t) => t.id)).toEqual([id])
    const bus = app.bus.scope("test", AbortSignal.timeout(5000))
    expect((await bus.request("tool.call", { id, arguments: { n: 5 } })).text).toBe("10")
    await app.plugins.disable("mcp")
    expect((await c.capabilities()).tools).toEqual([])
    await expect(bus.request("tool.call", { id, arguments: { n: 5 } })).rejects.toThrow("tool.call")
  } finally {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("HTTP Client chat -> native model step -> Streamable HTTP MCP -> model result", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-http-"))
  const history: any[] = []
  let calls = 0,
    auth = ""
  const server = await listen({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      if (req.method !== "POST") return new Response(null, { status: 405 })
      const body = (await req.json()) as any
      if (new URL(req.url).pathname === "/mcp") {
        if (body.method === "tools/call") {
          calls++
          auth = req.headers.get("authorization") ?? ""
        }
        if (body.id == null) return new Response(null, { status: 202 })
        return Response.json(rpc(body))
      }
      history.push(body)
      const delta =
        history.length <= 2
          ? {
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  type: "function",
                  id: "call_" + history.length,
                  function: { name: body.tools[0].function.name, arguments: '{"n":8}' },
                },
              ],
            }
          : { role: "assistant", content: "answer:16" }
      const data = {
        id: "chatcmpl-x",
        created: 1,
        model: body.model,
        object: "chat.completion.chunk",
        choices: [{ index: 0, delta, finish_reason: history.length <= 2 ? "tool_calls" : "stop" }],
      }
      return new Response("data: " + JSON.stringify(data) + "\n\ndata: [DONE]\n\n", {
        headers: { "content-type": "text/event-stream" },
      })
    },
  })
  const app = await serve(dir, 0, undefined, "test-key")
  try {
    const client = httpClient(app.server.url + "api/", "test-key")
    const base = server.url.origin
    await client.settings.update("mcp", {
      servers: [
        { transport: "http", id: "remote", url: base + "/mcp", token: "preserved-test-key" },
      ],
    })
    await client.plugins.enable("mcp")
    expect(JSON.stringify(await client.state())).not.toContain("preserved-test-key")
    expect((await client.capabilities()).tools.length).toBe(2)
    await client.settings.update("model-service", {
      providers: [
        { provider: "remote", api: "openai-completions", base: base + "/v1", models: ["test"] },
        { provider: "second", api: "openai-completions", base: base + "/v1", models: ["finish"] },
      ],
    })
    const rounds: number[] = []
    app.runtime.bus
      .scope("tuning", AbortSignal.timeout(20000))
      .use("model.prepare", (draft, next) => {
        rounds.push(draft.round)
        draft.messages[0]!.content += "-" + draft.round
        draft.messages.unshift({ role: "system", content: "round " + draft.round })
        draft.options.temperature = draft.round / 10
        if (draft.round === 3) {
          draft.model = "second/finish"
          draft.tools = []
        }
        return next()
      })
    const result = await client.chat.send("hello", {
      model: "remote/test",
      tools: ["mcp/remote/double"],
    })
    expect(result.turn.content).toBe("answer:16")
    expect(auth).toBe("Bearer preserved-test-key")
    expect(history[0].tools).toHaveLength(1)
    expect(history[1].messages.at(-1)).toMatchObject({ role: "tool", content: "16" })
    expect(rounds).toEqual([1, 2, 3])
    expect(calls).toBe(2)
    expect(history[2].model).toBe("finish")
    expect(history[2].tools ?? []).toHaveLength(0)
    for (const [i, body] of history.entries()) {
      expect(body.temperature).toBe((i + 1) / 10)
      expect(body.messages[0].content).toBe("round " + (i + 1))
      expect(body.messages[1].content).toBe("hello-" + (i + 1))
      expect(
        body.messages.filter((m: any) => m.role === "tool").map((m: any) => m.tool_call_id),
      ).toEqual(["call_1", "call_2"].slice(0, i))
    }
    expect((await client.chat.history(result.conversation))[0]?.content).toBe("hello")
  } finally {
    await app.close()
    await server.stop(true)
    rmSync(dir, { recursive: true, force: true })
  }
})
