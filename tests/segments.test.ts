import { test } from "node:test"
import { expect } from "expect"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { h, type Context, type Segment, type Outgoing } from "../src/sdk"
import { Runtime, type Builtin } from "../src/runtime"
import { inbox, type Line } from "../src/inbox"
import { serve } from "../src/server"
import { httpClient } from "../src/remote"
import { sha } from "../src/packages"

test("segments validate sources and structured data, with safe text fallback", () => {
  expect(
    h.message([
      h.at("22"),
      h.text(" hi"),
      h.face("1", "笑"),
      h.sticker("1", "挥手"),
      h.sticker("pack-2"),
      h.file("data:text/plain;base64,YQ==", "note"),
    ]).text,
  ).toBe("@22 hi[笑][贴纸 挥手][贴纸 pack-2][文件 note]")
  for (const id of ["", " ", "a\nb", "a".repeat(129)])
    expect(() => h.message([h.sticker(id)])).toThrow()
  expect(() => h.message([h.sticker("1", "笑", "data:audio/wav;base64,YQ==")])).toThrow()
  expect(() => h.message([h.sticker(undefined)])).toThrow()
  const sticker = h.sticker("data:image/gif;base64,YQ==", "挥手")
  expect(h.message([sticker]).segments[0]).toMatchObject({ type: "sticker", size: 1 })
  expect(() => h.message(Array(13).fill(sticker))).toThrow("12 个附件")
  for (const src of [
    "file:///etc/passwd",
    "javascript:void(0)",
    "data:image/svg+xml;base64,AAAA",
    "data:text/html;base64,AAAA",
    "https://user:pass@host/x",
    "data:image/png;base64,?***",
  ])
    expect(() => h.message([h.image(src)])).toThrow()
  expect(() => h.message([h.custom("bad")])).toThrow()
  expect(() => h.message([h.custom("app:x", { raw: "x".repeat(66000) })])).toThrow()
  expect(() => h.message(Array.from({ length: 129 }, () => h.text("x")))).toThrow()
})

test("rich replies, history, member discovery, lazy media, expansion, restart and local deletion", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-parts-"))
  let ctx!: Context
  const sent: Outgoing[] = []
  const bytes = "data:image/png;base64,YWJj"
  const a = { bot: "other", channel: "c" }
  const parts: Segment[] = [
    h.text("look"),
    h.image(bytes),
    { type: "audio", ref: "voice" },
    h.at("8"),
    { ...h.custom("app:post", { id: "3" }), expandable: true },
    h.sticker("1", "挥手"),
    h.sticker("3", "跳舞", bytes),
  ]
  const mock: Builtin = {
    enabled: true,
    manifest: { ...inbox.manifest, id: "test" },
    plugin: {
      setup(c) {
        ctx = c
        const receive = c.bot(
          a.bot,
          (m) => {
            sent.push(m)
          },
          {
            members: () => [{ id: "8" }],
            expand: () => [{ author: "A", text: "post" }],
            media: () => "data:audio/mpeg;base64,YQ==",
            status: () => ({ segments: ["image", "at", "custom", "sticker"] }),
          },
        )
        c.action("post", () =>
          receive({ id: "1", author: "A", channel: a.channel, ...h.message(parts) }),
        )
        c.on("bot.message", async (m) => {
          await m.reply([h.at(m.author), h.text(" ok")], { quote: true })
        })
      },
    },
  }
  let rt = new Runtime(root, [mock, inbox])
  const call = <T>(name: string, body: object) => ctx.call<T>("bot-inbox", name, body)
  try {
    await rt.start()
    await ctx.call("test", "post")
    expect(sent[0]).toMatchObject({
      quote: "1",
      text: "@A ok",
      segments: [
        { type: "at", id: "A" },
        { type: "text", text: " ok" },
      ],
    })
    expect(await call("members", a)).toEqual([{ id: "8" }])
    const rows = await call<Line[]>("messages", a)
    expect(rows).toHaveLength(2)
    expect(rows[0]?.segments?.[1]).toMatchObject({ inline: true, size: 3 })
    expect(JSON.stringify(rows)).not.toContain("YWJj")
    const pointer = { ...a, seq: rows[0]!.seq, position: 1 }
    await rt.close()
    rt = new Runtime(root, [mock, inbox])
    await rt.start()
    expect(await call("media", pointer)).toBe(bytes)
    expect(await call("media", { ...pointer, position: 6 })).toBe(bytes)
    await expect(
      call("send", { ...a, segments: [h.sticker("https://example.com/a.gif")] }),
    ).rejects.toThrow("请从设备上传附件")
    await call("send", { ...a, segments: [h.sticker(undefined, "笑", bytes)] })
    expect(sent.at(-1)?.segments?.[0]).toMatchObject({ type: "sticker", src: bytes, size: 3 })
    expect((await call<Line[]>("messages", a))[0]?.segments?.[5]).toEqual(h.sticker("1", "挥手"))
    await call("send", { ...a, segments: [h.sticker("2")] })
    expect(sent.at(-1)).toMatchObject({
      text: "[贴纸 2]",
      segments: [{ type: "sticker", id: "2" }],
    })
    expect(await call("media", { ...pointer, position: 2 })).toBe("data:audio/mpeg;base64,YQ==")
    expect(await call("expand", { ...pointer, position: 4 })).toEqual([
      { author: "A", text: "post" },
    ])
    await expect(call("media", { ...pointer, channel: "b" })).rejects.toThrow()
    await expect(
      call("send", { ...a, segments: [h.image("https://example.com")] }),
    ).rejects.toThrow()
    await expect(
      call("send", { ...a, segments: [h.audio("data:audio/wav;base64,YWJj")] }),
    ).rejects.toThrow()
    await call("clear", a)
    await expect(call("media", pointer)).rejects.toThrow()
  } finally {
    await rt.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test("HTTP upload accepts a binary attachment over 512 KiB and leaves history lightweight", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-parts-http-"))
  const app = await serve(root, 0, undefined, "test-key")
  try {
    const client = httpClient(app.server.url + "api/", "test-key")
    const { id, token } = await client.plugins.develop("rich")
    const js = Buffer.from(
      'export default {setup(c){c.bot("mock",()=>{},{status:()=>({segments:["file"]})})}}',
    )
    await client.plugins.push(token, {
      manifest: { ...inbox.manifest, id, files: { "plugin.js": sha(js) } },
      files: { "plugin.js": js },
    })
    const a = { bot: "mock", channel: "x" }
    const src = "data:application/octet-stream;base64," + Buffer.alloc(550000).toString("base64")
    await client.call("bot-inbox", "send", { ...a, segments: [h.file(src, "doc.bin")] })
    const rows = await client.call<Line[]>("bot-inbox", "messages", a)
    expect(JSON.stringify(rows).length).toBeLessThan(500)
    expect(await client.call("bot-inbox", "media", { ...a, seq: rows[0]!.seq, position: 0 })).toBe(
      src,
    )
  } finally {
    await app.close()
    rmSync(root, { recursive: true, force: true })
  }
})
