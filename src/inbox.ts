import { Database } from "bun:sqlite"
import { join } from "node:path"
import { check, identifier } from "./packages"
import type { Builtin } from "./runtime"
import type { Address, BotStatus, Incoming, Outgoing } from "./sdk"

export type Room = Address & {
  title?: string
  last: number
  preview: string
  time: number
  unread: number
}
export type Line = {
  seq: number
  id?: string
  author: string
  text: string
  sent: number
  quote?: string
  time: number
}
export type Overview = { bots: (BotStatus & { bot: string })[]; version: string; rooms?: Room[] }

function field(v: unknown, max = 200) {
  check(
    typeof v === "string" && v.trim() && v.length <= max && !v.includes("\0"),
    "无效的频道或消息",
  )
  return v
}
function input(body: unknown) {
  check(body && typeof body === "object" && !Array.isArray(body), "缺少参数")
  return body as Record<string, unknown>
}
function address(b: Record<string, unknown>): Address {
  const bot = field(b.bot)
  check(identifier.test(bot), "无效的 Bot ID")
  return { bot, channel: field(b.channel), thread: b.thread == null ? undefined : field(b.thread) }
}
function key(a: Address) {
  return [a.bot, a.channel, a.thread ?? ""] as const
}

export const inbox: Builtin = {
  manifest: {
    api: 1,
    id: "bot-inbox",
    name: "消息中心",
    description: "通过已启用的 Bot 适配器直接收发消息，在本地保存最近的文字记录。",
    files: {},
    version: "1.0.0",
  },
  enabled: true,
  plugin: {
    setup(ctx) {
      const db = new Database(join(ctx.dataPath, "inbox.sqlite"), { create: true })
      ctx.dispose(() => db.close())
      db.exec("PRAGMA busy_timeout=2000")
      db.exec(`
      PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS messages (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,bot TEXT,channel TEXT,thread TEXT,
        id TEXT,author TEXT,text TEXT,sent INTEGER,quote TEXT,time INTEGER,title TEXT,unread INTEGER,
        UNIQUE(bot,channel,thread,sent,id)
      );
      CREATE INDEX IF NOT EXISTS by_room ON messages(bot,channel,thread,seq);
      CREATE INDEX IF NOT EXISTS by_bot ON messages(bot,seq);
    `)
      let version = crypto.randomUUID()
      const write = db.transaction((m: Incoming | (Outgoing & { id?: string }), sent: boolean) => {
        const changed = db
          .query(
            `INSERT OR IGNORE INTO messages(bot,channel,thread,id,author,text,sent,quote,time,title,unread)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
          )
          .run(
            ...key(m),
            m.id || null,
            "author" in m ? (m.authorName || m.author).slice(0, 200) : "我",
            m.text.slice(0, 16000),
            +sent,
            m.quote ?? null,
            Date.now(),
            "channelName" in m ? (m.channelName?.slice(0, 200) ?? null) : null,
            +!sent,
          )
        if (!changed.changes) return
        db.query(
          "DELETE FROM messages WHERE bot=? AND seq <= (SELECT seq FROM messages WHERE bot=? ORDER BY seq DESC LIMIT 1 OFFSET 5000)",
        ).run(m.bot, m.bot)
        version = crypto.randomUUID()
      })
      ctx.on("bot.message", (m) => write(m, false))
      ctx.on("bot.sent", (m) => write(m, true))
      ctx.ui({ slot: "page", id: "messages", title: "消息中心" })
      ctx.action("overview", async (body, signal): Promise<Overview> => {
        const ids = ctx.plugins
          .list()
          .filter((p) => p.running)
          .flatMap((p) => p.bots)
        const bots = await Promise.all(
          ids.map(async (bot) => {
            try {
              return { ...(await ctx.request("bot.status", { bot }, signal)), bot }
            } catch {
              return { bot, online: false, contacts: false, detail: "无法读取适配器状态" }
            }
          }),
        )
        signal.throwIfAborted()
        const rooms =
          (body as { version?: string })?.version === version
            ? undefined
            : (db
                .query(
                  `
        SELECT bot,channel,nullif(thread,'') AS thread,max(seq) AS last,substr(text,1,90) AS preview,time,
          sum(unread) AS unread,
          (SELECT title FROM messages t WHERE t.bot=m.bot AND t.channel=m.channel AND t.thread=m.thread AND title IS NOT NULL ORDER BY seq DESC LIMIT 1) AS title
        FROM messages m GROUP BY bot,channel,thread ORDER BY last DESC`,
                )
                .all() as Room[])
        for (const room of rooms ?? []) {
          if (room.thread == null) delete room.thread
          if (room.title == null) delete room.title
        }
        return { bots, rooms, version }
      })
      ctx.action("contacts", (body, signal) =>
        ctx.request("bot.contacts", { bot: field(input(body).bot) }, signal),
      )
      ctx.action("messages", (body) => {
        const b = input(body),
          a = address(b)
        const before = b.before ?? Number.MAX_SAFE_INTEGER
        check(
          typeof before === "number" && Number.isSafeInteger(before) && before > 0,
          "无效的游标",
        )
        const rows = db
          .query(
            `SELECT seq,id,author,text,sent,quote,time FROM messages
        WHERE bot=? AND channel=? AND thread=? AND seq<? ORDER BY seq DESC LIMIT 100`,
          )
          .all(...key(a), before) as Line[]
        if (
          b.read === true &&
          b.before === undefined &&
          db
            .query(
              "UPDATE messages SET unread=0 WHERE bot=? AND channel=? AND thread=? AND unread=1",
            )
            .run(...key(a)).changes
        )
          version = crypto.randomUUID()
        for (const row of rows) {
          if (row.id == null) delete row.id
          if (row.quote == null) delete row.quote
        }
        return rows.reverse()
      })
      ctx.action("clear", (body) => {
        db.query("DELETE FROM messages WHERE bot=? AND channel=? AND thread=?").run(
          ...key(address(input(body))),
        )
        version = crypto.randomUUID()
      })
      ctx.action("send", async (body, signal) => {
        const b = input(body),
          a = address(b)
        const text = field(b.text, 16000)
        const quote = b.quote === undefined ? undefined : field(b.quote)
        if (quote)
          check(
            db
              .query("SELECT 1 FROM messages WHERE bot=? AND channel=? AND thread=? AND id=?")
              .get(...key(a), quote),
            "引用消息不存在",
          )
        await ctx.request("bot.send", { ...a, text, quote }, signal)
      })
    },
  },
}
