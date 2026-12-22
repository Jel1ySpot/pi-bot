import { test } from "node:test"
import { expect } from "expect"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Client } from "../src/sdk"
import { serve } from "../src/server"
import { httpClient } from "../src/remote"
import type { Line, Overview } from "../src/inbox"
import { sha } from "../src/packages"

test("inbox shares actions across transports, scopes history by bot/channel/thread and only records successful sends", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-inbox-"))
  let app = await serve(root, 0, undefined, "test-key")
  try {
    const client = httpClient(app.server.url + "api/", "test-key")
    const local = app.runtime.client("tester", new AbortController().signal)
    const { id, token } = await local.plugins.develop("mock")
    const js = Buffer.from(`export default {setup(ctx){
      let next=7; const receive=ctx.bot("first", m=>{
        if(m.text==="fail") throw Error("send failed")
        return {id:String(++next)}
      },{contacts:()=>[{channel:"c",name:"群聊"}]})
      const second=ctx.bot("second",()=>{})
      ctx.action("input", data=>(data.second?second:receive)({...data,author:"a",raw:{private:"SECRET"}}))
      ctx.on("bot.message",async m=>{if(m.text==="ask")await m.reply("answer",{quote:true})})
    }}`)
    await local.plugins.push(token, {
      manifest: {
        api: 1,
        id,
        name: id,
        description: "",
        version: "1.0.0",
        files: { "plugin.js": sha(js) },
      },
      files: { "plugin.js": js },
    })
    const address = { bot: "first", channel: "c", thread: "t" }
    const messages = (c: Client, b: unknown = address) => c.call<Line[]>("bot-inbox", "messages", b)
    const incoming = { channel: "c", thread: "t", text: "hi", id: "1" }
    await client.call(id, "input", incoming)
    await client.call(id, "input", incoming)
    await client.call(id, "input", { ...incoming, second: true })
    await client.call(id, "input", { ...incoming, thread: "other" })
    await client.call(id, "input", { ...incoming, id: "2", text: "ask" })
    const overview = await client.call<Overview>("bot-inbox", "overview", {})
    expect(overview.rooms).toHaveLength(3)
    expect(overview.rooms?.[0]).toMatchObject({ unread: 2, preview: "answer" })
    expect(await client.call("bot-inbox", "contacts", address)).toEqual([
      { channel: "c", name: "群聊" },
    ])
    expect(await local.call("bot-inbox", "contacts", { bot: "second" })).toEqual([])
    const rows = await messages(local)
    expect(rows.map((x) => x.text)).toEqual(["hi", "ask", "answer"])
    expect(rows.at(-1)?.quote).toBe("2")
    expect(JSON.stringify(rows)).not.toContain("SECRET")
    expect(await messages(client, { ...address, before: rows[1]!.seq })).toHaveLength(1)
    expect(await messages(client, { ...address, read: true })).toEqual(rows)
    expect((await client.call<Overview>("bot-inbox", "overview", {})).rooms?.[0]?.unread).toBe(0)
    for (const payload of [{ text: "fail" }, { text: "  " }, { text: "ok", quote: "missing" }])
      await expect(client.call("bot-inbox", "send", { ...address, ...payload })).rejects.toThrow()
    expect(await messages(local)).toHaveLength(3)
    await client.call("bot-inbox", "send", { ...address, text: "ok", quote: "2" })
    await local.call("bot-inbox", "send", { ...address, bot: "second", text: "second reply" })
    expect((await messages(client, { ...address, bot: "second" })).at(-1)?.text).toBe(
      "second reply",
    )
    await app.close()
    app = await serve(root, 0)
    const reopened = app.runtime.client("tester", new AbortController().signal)
    expect(await messages(reopened)).toHaveLength(4)
    await reopened.call("bot-inbox", "clear", address)
    expect(await messages(reopened)).toHaveLength(0)
    expect(await messages(reopened, { ...address, thread: "other" })).toHaveLength(1)
    await reopened.plugins.disable("bot-inbox")
    await expect(messages(reopened)).rejects.toThrow()
  } finally {
    await app.close()
    rmSync(root, { recursive: true, force: true })
  }
})
