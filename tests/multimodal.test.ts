import { listen } from "../src/platform"
import { test } from "node:test"
import { expect } from "expect"
import { mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { Runtime } from "../src/runtime"
import { builtins } from "../src/builtins"
import { h, userMessage, type Context, type Received } from "../src/sdk"
import { handleApi } from "../src/http"
import { httpClient } from "../src/remote"
import { chatPayload, nativeContent, wireContent } from "../src/model-content"

const image = h.image("data:image/png;base64,AQID")
const file = h.file("data:application/octet-stream;base64,BAUG", "doc.pdf")
const audio = h.audio("data:audio/wav;base64,BwgJ")
const sticker = h.sticker("private-sticker", "挥手", "data:image/png;base64,CAkK")

test("native models see sticker pixels and fall back to text only without media", () => {
  expect(nativeContent(userMessage([sticker, h.sticker("42")]), ["image"])).toEqual([
    { type: "image", data: "CAkK", mimeType: "image/png" },
    { type: "text", text: "[贴纸 42]" },
  ])
})

test("Chat, memory and two Agent steps retain attachments without leaking the bot event", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-media-"))
  let ctx!: Context, receive!: ReturnType<Context["bot"]>, msg!: Received
  let loads = 0
  const app = new Runtime(root, [
    ...builtins,
    {
      manifest: {
        api: 1,
        id: "fixture",
        name: "Fixture",
        version: "1.0.0",
        description: "",
        files: {},
      },
      enabled: true,
      plugin: {
        setup(c) {
          ctx = c
          receive = c.bot("fixture", () => {}, {
            media(part, address) {
              expect(address.channel).toBe("private-channel")
              if (part.type === "sticker" && part.ref === "private-sticker") return sticker.src!
              expect(part.ref).toBe("private-id")
              loads++
              return audio.src!
            },
          })
          c.on("bot.message", (m) => {
            msg = m
          })
          c.tool({ id: "probe", description: "probe", inputSchema: { type: "object" } }, () => ({
            text: "done",
          }))
        },
      },
    },
  ])
  const requests: any[] = []
  const server = await listen({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const path = new URL(req.url).pathname
      if (path.startsWith("/api/"))
        return handleApi(app.client("test", req.signal), path.slice(5), req)
      const body = await req.json()
      requests.push(body)
      if (!path.endsWith("/chat/completions"))
        return Response.json({ error: { message: "end of fixture" } }, { status: 400 })
      const call = body.tools?.length && !body.messages.some((m: any) => m.role === "tool")
      const delta = call
        ? {
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                type: "function",
                id: "call_a",
                function: { name: body.tools[0].function.name, arguments: "{}" },
              },
            ],
          }
        : { role: "assistant", content: "ok" }
      const chunk = {
        id: "chatcmpl-x",
        created: 1,
        model: body.model,
        object: "chat.completion.chunk",
        choices: [{ index: 0, delta, finish_reason: call ? "tool_calls" : "stop" }],
      }
      return new Response("data: " + JSON.stringify(chunk) + "\n\ndata: [DONE]\n\n", {
        headers: { "content-type": "text/event-stream" },
      })
    },
  })
  try {
    await app.start()
    const base = server.url.origin + "/v1",
      model = "remote/test"
    await app.settings.update("model-service", {
      providers: [{ provider: "remote", api: "openai-completions", base, models: ["test"] }],
    })
    await ctx.settings.update("openai", { base, models: "test" })
    await ctx.client.plugins.enable("openai")
    await receive({
      channel: "private-channel",
      id: "1",
      author: "private-author",
      raw: { key: "private-raw" },
      ...h.message([
        h.text("describe"),
        image,
        { type: "audio", ref: "private-id", options: { foo: "private-options" } },
        { type: "sticker", ref: "private-sticker", name: "挥手" },
        file,
      ]),
    })
    const expected = [
      { type: "text", text: "describe" },
      { type: "image_url", image_url: { url: image.src } },
      { type: "input_audio", input_audio: { data: "BwgJ", format: "wav" } },
      { type: "image_url", image_url: { url: sticker.src } },
      {
        type: "file",
        file: { filename: "doc.pdf", file_data: "data:application/pdf;base64,BAUG" },
      },
    ]
    const chat = await ctx.client.chat.send(msg, { model })
    expect(chat.turn.content).toBe("ok")
    const history = ctx.chat.history(chat.conversation)
    expect(history[0]!.segments?.[2]).toMatchObject({ type: "audio", src: audio.src })
    expect(JSON.stringify(history)).not.toContain("private-")
    expect((await ctx.chat.retry(chat.conversation, { model })).turn.content).toBe("ok")
    expect(loads).toBe(1)
    const memory = ctx.memory.forMessage(msg)
    const options = { response_format: { type: "json_object" } }
    expect(await memory.generate(msg, { model: "openai/test", options })).toBe("ok")
    expect(memory.history()[0]!.segments).toEqual(history[0]!.segments)
    expect(
      await ctx.request("agent.run", { model, input: msg, tools: ["fixture/probe"], options }),
    ).toBe("ok")
    expect(requests.at(-1).messages.at(-1).role).toBe("tool")
    expect(loads).toBe(3)
    expect(requests.length).toBe(5)
    expect(requests.map((r) => r.response_format)).toEqual([
      undefined,
      undefined,
      ...Array(3).fill(options.response_format),
    ])
    for (const req of requests) {
      expect(JSON.stringify(req)).not.toContain("private-")
      expect(req.messages.find((m: any) => m.role === "user").content).toEqual(expected)
    }
    await ctx.request("model.step", {
      model: "openai/test",
      messages: [userMessage(msg)],
      options,
      definitions: [],
    })
    expect(requests.at(-1)).toMatchObject(options)
    expect(requests.at(-1).messages[0].content).toEqual(expected)
    const remote = httpClient(server.url.origin + "/api/")
    const large = h.image("data:image/png;base64," + Buffer.alloc(550000).toString("base64"))
    const result = await remote.chat.send([large], { model })
    expect(result.turn.content).toBe("ok")
    const stored = (await remote.chat.history(result.conversation))[0]!.segments?.[0]
    expect(stored?.type === "image" && stored.src === large.src).toBe(true)
    expect(requests.at(-1).messages.at(-1).content[0].image_url.url === large.src).toBe(true)
    await expect(
      ctx.request("agent.run", { model, input: [{ type: "audio", ref: "x" }] }),
    ).rejects.toThrow("附件缺少数据")
    expect((await ctx.chat.send([image], { model: "local/echo" })).turn.content).toContain(
      "仅支持文字",
    )
    // Capture the actual SDK wire format. The test server stops at the first HTTP request.
    for (const [api, field] of [
      ["openai-responses", "input_image"],
      ["anthropic-messages", "base64"],
      ["google-generative-ai", "inlineData"],
    ] as const) {
      await app.settings.update("model-service", {
        providers: [{ provider: "remote", api, base, key: "test", models: ["test"] }],
      })
      requests.length = 0
      await expect(
        ctx.request("model.generate", {
          model,
          messages: [userMessage([image, sticker, file])],
          options,
        }),
      ).rejects.toThrow()
      expect(requests[0]).not.toHaveProperty("response_format")
      expect(requests).toHaveLength(1)
      const body = JSON.stringify(requests[0])
      expect(body).toContain(field)
      expect(body).toContain("AQID")
      expect(body).toContain("CAkK")
      expect(body).not.toContain("private-sticker")
      expect(body).toContain("BAUG")
    }
  } finally {
    server.stop(true)
    await app.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test("cancel a pending attachment, then edit only the provider's context copy", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-cancel-media-"))
  const started = Promise.withResolvers<AbortSignal>()
  let ctx!: Context
  const app = new Runtime(root, [
    ...builtins,
    {
      manifest: {
        api: 1,
        id: "media-test",
        name: "Media",
        version: "1.0.0",
        description: "",
        files: {},
      },
      enabled: true,
      plugin: {
        setup(c) {
          ctx = c
          c.bot("slow", () => {}, {
            media(_part, _address, signal) {
              started.resolve(signal)
              return new Promise<string>((_, reject) =>
                signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
              )
            },
          })
          c.context(({ messages }) => {
            messages.at(-1)?.segments?.unshift(h.text("temporary"))
          })
          c.provider("inspect", ["input"], ({ messages }) => {
            const last = messages.at(-1)!
            expect(last.segments?.[1]?.type).toBe("image")
            return last.content
          })
        },
      },
    },
  ])
  try {
    await app.start()
    const model = "inspect/input",
      conversation = crypto.randomUUID()
    const blocked = ctx.chat.send(
      { bot: "slow", channel: "1", ...h.message([{ type: "image", ref: "1" }]) },
      { model, conversation },
    )
    const signal = await started.promise
    await expect(ctx.chat.send("busy", { model, conversation })).rejects.toThrow("会话正在生成")
    ctx.chat.stop(conversation)
    await expect(blocked).rejects.toThrow()
    expect(signal.aborted).toBe(true)
    expect(ctx.chat.history(conversation)).toEqual([])
    const sent = await ctx.chat.send([image], { model, conversation })
    expect(sent.turn.content).toBe("temporary[图片]")
    expect(ctx.chat.history(conversation)[0]?.content).toBe("[图片]")
    expect(ctx.chat.history(conversation)[0]?.segments).toHaveLength(1)
    expect(await ctx.request("agent.run", { model, messages: [userMessage([image])] })).toBe(
      "temporary[图片]",
    )
  } finally {
    await app.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test("map media to Responses, Anthropic and Gemini, never silently downgrade unsupported media", () => {
  const msg = userMessage([image, file])
  const row = () => ({ role: "user", content: msg.content })
  const responses = { input: [row()] }
  wireContent("openai-responses", [msg])!(responses)
  expect(responses.input[0]!.content).toMatchObject([
    { type: "input_image", image_url: image.src },
    { type: "input_file", filename: "doc.pdf" },
  ])
  const anthropic = { messages: [row()] }
  wireContent("anthropic-messages", [msg])!(anthropic)
  expect(anthropic.messages[0]!.content).toMatchObject([
    { type: "image", source: { data: "AQID" } },
    { type: "document", source: { data: "BAUG" } },
  ])
  const media = userMessage([h.video("https://example.org/a.mp4"), audio])
  const google = { contents: [{ role: "user", parts: [{ text: media.content }] }] }
  wireContent("google-generative-ai", [media])!(google)
  expect(google.contents[0]!.parts).toMatchObject([
    { fileData: { mimeType: "video/mp4", fileUri: "https://example.org/a.mp4" } },
    { inlineData: { data: "BwgJ", mimeType: "audio/wav" } },
  ])
  expect(() =>
    wireContent("openai-responses", [msg])!({ input: [{ role: "user", content: "wrong" }] }),
  ).toThrow("匹配附件")
  expect(() => chatPayload([userMessage([h.audio("data:audio/ogg;base64,AAAA")])])).toThrow("MP3")
  expect(
    chatPayload([userMessage([h.file("data:text/plain;base64,YWJj", "a.txt")])])[0]!.content,
  ).toEqual([{ type: "text", text: "[a.txt]\nabc" }])
})
