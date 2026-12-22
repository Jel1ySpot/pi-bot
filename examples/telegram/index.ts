import type { Plugin } from "../../src/sdk"
type Update = {
  update_id: number
  message?: {
    text?: string
    chat: { id: number }
    message_id: number
    message_thread_id?: number
    from?: { id: number; is_bot: boolean }
  }
}

export default {
  async setup(ctx) {
    const { token, allow } = ctx.config
    const users = new Set(allow!.split(",").map((s) => s.trim()))
    if (!/^\d+:[\w-]+$/.test(token!) || [...users].some((id) => !/^\d+$/.test(id)))
      throw Error("请检查 Telegram Token 和用户 ID")
    async function call<T>(method: string, body: unknown, signal = ctx.signal): Promise<T> {
      try {
        const response = await ctx.fetch("https://api.telegram.org/bot" + token + "/" + method, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.any([signal, AbortSignal.timeout(35000)]),
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        })
        const data = (await response.json()) as { ok: boolean; result: T }
        if (!data.ok) throw Error()
        return data.result
      } catch {
        throw Error("Telegram " + method + " 失败")
      }
    }
    const me = await call<{ id: number }>("getMe", {})
    const key = "offset:" + me.id
    const receive = ctx.bot("tg", async ({ channel, text, thread, quote }, { signal }) => {
      for (const part of text.match(/.{1,2000}/gsu) ?? []) {
        await call(
          "sendMessage",
          {
            chat_id: channel,
            text: part,
            message_thread_id: thread ? Number(thread) : undefined,
            reply_parameters: quote ? { message_id: Number(quote) } : undefined,
          },
          signal,
        )
      }
    })
    async function poll() {
      while (!ctx.signal.aborted) {
        try {
          const updates = await call<Update[]>("getUpdates", {
            offset: ctx.get<number>(key),
            timeout: 25,
            allowed_updates: ["message"],
          })
          for (const u of updates) {
            ctx.signal.throwIfAborted()
            const m = u.message
            if (m?.text && m.from && !m.from.is_bot && users.has(String(m.from.id))) {
              try {
                await receive({
                  id: String(m.message_id),
                  channel: String(m.chat.id),
                  thread: m.message_thread_id?.toString(),
                  author: String(m.from.id),
                  text: m.text,
                  raw: u,
                })
              } catch {
                if (!ctx.signal.aborted)
                  console.warn("Telegram message handling failed", u.update_id)
              }
            }
            ctx.set(key, u.update_id + 1)
          }
        } catch {
          if (ctx.signal.aborted) return
          console.warn("Telegram poll failed, retrying")
          await new Promise((resolve) => setTimeout(resolve, 3000))
        }
      }
    }
    let task: Promise<void> | undefined
    function start() {
      task ??= poll()
    }
    ctx.on("app.ready", start)
    ctx.on("plugin.started", ({ id, reason }) => {
      if (id === ctx.id && reason !== "boot") start()
    })
    ctx.dispose(async () => {
      await task
    })
  },
} satisfies Plugin
