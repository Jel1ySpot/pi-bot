import { setTimeout as sleep } from "node:timers/promises"
import type { Runtime } from "./runtime"
import type { Message, ChatManager, ChatOptions, Thread, Turn, Context } from "./sdk"
import { check } from "./packages"
import { userMessage, type ChatInput } from "./sdk"
import { resolveMessage } from "./multimodal"
import { scopedRequest } from "./middleware"

function decode<T extends Message>(row: T): T {
  if (typeof row.segments === "string") row.segments = JSON.parse(row.segments)
  else delete row.segments
  return row
}

export class Chat {
  private active = new Map<string, AbortController>()
  private db
  private controller = new AbortController()
  constructor(private app: Runtime) {
    this.db = app.db
    this.db.exec(`PRAGMA foreign_keys=ON;
   CREATE TABLE IF NOT EXISTS threads(id TEXT PRIMARY KEY,title TEXT,updated INTEGER);
   CREATE TABLE IF NOT EXISTS turns(id TEXT PRIMARY KEY,thread TEXT REFERENCES threads(id) ON DELETE CASCADE,role TEXT,content TEXT,model TEXT,status TEXT,created INTEGER);
   CREATE INDEX IF NOT EXISTS turns_thread ON turns(thread);
   UPDATE turns SET status='stopped' WHERE status='pending';`)
    if (!this.db.query("SELECT 1 FROM pragma_table_info('turns') WHERE name='segments'").get())
      this.db.exec("ALTER TABLE turns ADD COLUMN segments TEXT")
  }
  list() {
    return this.db.query<Thread, []>("SELECT * FROM threads ORDER BY updated DESC").all()
  }
  history(id: string) {
    return this.db
      .query<Turn, [string]>(
        "SELECT id,role,content,model,status,created,segments FROM turns WHERE thread=? ORDER BY rowid",
      )
      .all(id)
      .map(decode)
  }
  edit(id: string, title?: string) {
    check(!this.active.has(id), "请先停止生成")
    if (title === undefined) this.db.run("DELETE FROM threads WHERE id=?", [id])
    else {
      check(
        typeof title === "string" && title.trim() && title.length <= 100,
        "标题需为 1 至 100 个字符",
      )
      this.db.run("UPDATE threads SET title=? WHERE id=?", [title.trim(), id])
    }
  }
  stop(id: string) {
    this.active.get(id)?.abort()
  }
  async close() {
    this.controller.abort()
    while (this.active.size) await sleep(10)
  }
  scope(origin: string, owner: AbortSignal): ChatManager {
    const events = this.app.bus.scope(origin, owner)
    const send = async (text: ChatInput, o: ChatOptions = {}, retry = false) => {
      const conversation = o.conversation ?? crypto.randomUUID()
      const available = this.app.models(),
        fallback = this.app.preferencesView.defaultModel
      const selected = o.model ?? (available.includes(fallback) ? fallback : (available[0] ?? ""))
      const signal = o.signal ? AbortSignal.any([o.signal, owner]) : owner
      const task = this.execute(
        conversation,
        selected,
        userMessage(text),
        retry,
        signal,
        scopedRequest(events.request, o.middleware),
        { skills: o.skills, tools: o.tools },
        o.delta,
        o.started,
      )
      return { conversation, turn: await task }
    }
    return {
      list: () => this.list(),
      history: (id) => this.history(id),
      rename: (id, title) => {
        check(typeof title === "string", "缺少标题")
        this.edit(id, title)
      },
      delete: (id) => this.edit(id),
      stop: (id) => this.stop(id),
      send: (text, o) => send(text, o),
      retry: (id, o) => send("", { ...o, conversation: id }, true),
    }
  }
  private async execute(
    id: string,
    model: string,
    input: Message,
    retry: boolean,
    signal: AbortSignal,
    request: Context["request"],
    selection: import("./sdk").Selection,
    delta?: (text: string) => void,
    started?: () => void,
  ) {
    signal.throwIfAborted()
    this.controller.signal.throwIfAborted()
    const prefs = this.app.preferencesView
    check(typeof id === "string" && /^[a-f0-9-]{36}$/.test(id), "会话 ID 无效")
    check(this.app.models().includes(model), "请选择可用模型")
    check(!this.active.has(id), "会话正在生成")
    const text = input.content
    check(
      retry || (typeof text === "string" && text.trim() && text.length <= 64000),
      "消息需为 1 至 64000 个字符",
    )
    const stop = new AbortController()
    this.active.set(id, stop)
    const combined = AbortSignal.any([stop.signal, signal, this.controller.signal])
    const deadline = AbortSignal.any([combined, AbortSignal.timeout(prefs.timeout * 1000)])
    try {
      const user = input.segments ? await resolveMessage(input, request, deadline) : input
      deadline.throwIfAborted()
      const created = Date.now()
      const turn: Turn = {
        id: crypto.randomUUID(),
        model,
        role: "assistant",
        content: "",
        status: "pending",
        created,
      }
      const messages = this.db.transaction(() => {
        const insert = this.db.query(
          "INSERT INTO turns (id,thread,role,content,model,status,created,segments) VALUES (?,?,?,?,?,?,?,?)",
        )
        if (retry) {
          const last = this.db
            .query<Pick<Turn, "id" | "role">, [string]>(
              "SELECT id,role FROM turns WHERE thread=? ORDER BY rowid DESC LIMIT 1",
            )
            .get(id)
          check(last?.role === "assistant", "没有可以重新生成的回复")
          this.db.run("DELETE FROM turns WHERE id=?", [last.id])
        } else {
          this.db.run("INSERT OR IGNORE INTO threads VALUES (?,?,?)", [
            id,
            text.trim().slice(0, 40),
            created,
          ])
          insert.run(
            crypto.randomUUID(),
            id,
            "user",
            user.content,
            model,
            "complete",
            created,
            user.segments ? JSON.stringify(user.segments) : null,
          )
        }
        this.db.run("UPDATE threads SET updated=? WHERE id=?", [created, id])
        const context = this.db
          .query<Message, [string, number]>(
            "SELECT role,content,segments FROM turns WHERE thread=? AND status='complete' ORDER BY rowid DESC LIMIT ?",
          )
          .all(id, prefs.historyLimit)
          .map(decode)
          .reverse()
        if (prefs.systemPrompt) context.unshift({ role: "system", content: prefs.systemPrompt })
        insert.run(turn.id, id, turn.role, "", model, turn.status, created, null)
        return context
      })()
      try {
        this.app.log.debug(retry ? "正在重试对话生成" : "正在生成对话回复")
        started?.()
        const result = await request(
          "chat.send",
          {
            conversation: id,
            ...selection,
            model,
            messages,
            delta: (chunk) => {
              if (combined.aborted || turn.status !== "pending") return
              check(turn.content.length + chunk.length <= 2_000_000, "输出过长")
              turn.content += chunk
              delta?.(chunk)
            },
          },
          deadline,
        )
        check(
          typeof result === "string" && result.length && result.length <= 2_000_000,
          "模型返回内容无效",
        )
        turn.content = result
        turn.status = "complete"
        this.app.log.debug("对话生成完成")
      } catch (err) {
        turn.status = combined.aborted ? "stopped" : "error"
        if (combined.aborted) this.app.log.debug("对话生成已取消")
        else this.app.log.error(deadline.aborted ? "对话生成超时" : "对话生成失败")
        if (turn.status === "error")
          turn.content +=
            (turn.content ? "\n\n" : "") + (err instanceof Error ? err.message : "生成失败")
      } finally {
        this.db.run("UPDATE threads SET updated=MAX(updated+1,?) WHERE id=?", [Date.now(), id])
        this.db.run("UPDATE turns SET content=?, status=? WHERE id=?", [
          turn.content,
          turn.status,
          turn.id,
        ])
      }
      return turn
    } finally {
      this.active.delete(id)
    }
  }
}
