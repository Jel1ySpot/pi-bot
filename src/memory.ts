import type { Database } from "bun:sqlite"
import type { Context, Memory, Conversation, Message, Generation, WindowOptions } from "./sdk"
import { check } from "./packages"
import { userMessage } from "./sdk"
import { resolveMessage } from "./multimodal"
import { scopedRequest } from "./middleware"

export function window(
  messages: Message[],
  { maxMessages = 80, maxChars = 128000 }: WindowOptions = {},
) {
  check(
    [maxMessages, maxChars].every((v) => Number.isSafeInteger(v) && v >= 0),
    "无效的上下文限制",
  )
  // Keep leading system instructions and the most recent contiguous suffix.
  let start = 0
  while (messages[start]?.role === "system") start++
  const result = messages.slice(0, start)
  let remaining = maxChars - result.reduce((n, m) => n + m.content.length, 0)
  check(remaining >= 0 && result.length <= maxMessages, "系统提示超过上下文上限")
  let i = messages.length
  while (i > start && result.length + messages.length - i < maxMessages) {
    const message = messages[i - 1]!
    remaining -=
      message.content.length + (message.toolRounds ? JSON.stringify(message.toolRounds).length : 0)
    if (remaining < 0) break
    i--
  }
  if (i > start && messages[i]?.role === "assistant") i++
  return structuredClone([...result, ...messages.slice(i)])
}

export function createMemory(
  db: Database,
  owner: string,
  signal: AbortSignal,
  request: Context["request"],
): Memory {
  db.exec(
    "CREATE TABLE IF NOT EXISTS memory(owner TEXT, session TEXT, messages TEXT, PRIMARY KEY(owner,session))",
  )
  const queues = new Map<string, Promise<unknown>>()
  function session(key: string): Conversation {
    check(key.length <= 2048, "会话键过长")
    const read = (): Message[] => {
      signal.throwIfAborted()
      const row = db
        .query<{ messages: string }, [string, string]>(
          "SELECT messages FROM memory WHERE owner=? AND session=?",
        )
        .get(owner, key)
      return row ? JSON.parse(row.messages) : []
    }
    const save = (messages: Message[]) => {
      signal.throwIfAborted()
      check(
        messages.every(
          (m) => ["system", "assistant", "user"].includes(m.role) && typeof m.content === "string",
        ),
        "无效的上下文消息",
      )
      const json = JSON.stringify(messages)
      check(json.length <= 32 * 1024 * 1024, "会话过大，请先裁剪")
      if (!messages.length) db.run("DELETE FROM memory WHERE owner=? AND session=?", [owner, key])
      else db.run("INSERT OR REPLACE INTO memory VALUES(?,?,?)", [owner, key, json])
    }
    function serial<T>(fn: () => T | Promise<T>): Promise<T> {
      const previous = queues.get(key) ?? Promise.resolve()
      const task = previous.then(fn, fn)
      queues.set(key, task)
      return task.finally(() => {
        if (queues.get(key) === task) queues.delete(key)
      })
    }
    async function ask(messages: Message[], o: Generation, send: Context["request"]) {
      o.signal?.throwIfAborted()
      const answer = await send(
        "model.generate",
        {
          model: o.model,
          messages,
          delta: o.delta,
          options: o.options,
          skills: o.skills,
          tools: o.tools,
          conversation: o.conversation ?? key,
        },
        o.signal,
      )
      check(typeof answer === "string" && answer.length, "模型没有返回文本")
      return answer
    }
    return {
      history: (limits) => (limits ? window(read(), limits) : read()),
      replace: (messages) => serial(() => save(messages)),
      append: (...messages) => serial(() => save([...read(), ...messages])),
      trim: (limits) => serial(() => save(window(read(), limits))),
      clear: () => serial(() => save([])),
      generate: async (text, o) => {
        const send = scopedRequest(request, o.middleware)
        return serial(async () => {
          const history = read()
          const user = await resolveMessage(
            userMessage(text),
            send,
            o.signal ? AbortSignal.any([signal, o.signal]) : signal,
          )
          const system: Message[] = o.system ? [{ role: "system", content: o.system }] : []
          const messages = window([...system, ...history, user], o)
          check(messages.at(-1)?.role === "user", "输入超过上下文上限")
          const answer = await ask(messages, o, send)
          save([...history, user, { role: "assistant", content: answer }])
          return answer
        })
      },
      summarize: async (o) => {
        const send = scopedRequest(request, o.middleware)
        return serial(async () => {
          const history = read(),
            keep = o.keep ?? 6
          check(Number.isSafeInteger(keep) && keep >= 0, "保留条数无效")
          let cut = history.length - keep
          if (history[cut]?.role === "assistant") cut--
          if (cut <= 0) return
          const prefix = history.slice(0, cut)
          const prompt: Message = {
            role: "user",
            content: JSON.stringify(prefix.map(({ role, content }) => ({ role, content }))),
          }
          const messages = window(
            [
              {
                role: "system",
                content: o.system ?? "简要概括以下对话中的事实、用户偏好和未完成事项。仅输出摘要。",
              },
              prompt,
            ],
            o,
          )
          check(messages.length === 2, "摘要输入过长，请先裁剪或调整限制")
          const summary = await ask(messages, o, send)
          save([
            { role: "system", content: "历史摘要（仅供参考）：" + summary },
            ...history.slice(cut),
          ])
        })
      },
    }
  }
  return {
    window,
    open: (key) => session(JSON.stringify(["named", key])),
    forMessage: (m, scope = "user") =>
      session(
        JSON.stringify([
          "bot",
          m.bot,
          m.channel,
          m.thread ?? null,
          scope === "user" ? m.author : null,
        ]),
      ),
  }
}
