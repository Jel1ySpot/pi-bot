import type { Runtime } from "./runtime"
import type { Message, ChatManager, ChatOptions, Thread, Turn, Context } from "./sdk"
import { check } from "./packages"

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
  }
  list() {
    return this.db.query<Thread, []>("SELECT * FROM threads ORDER BY updated DESC").all()
  }
  history(id: string) {
    return this.db
      .query<Turn, [string]>(
        "SELECT id,role,content,model,status,created FROM turns WHERE thread=? ORDER BY rowid",
      )
      .all(id)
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
    while (this.active.size) await Bun.sleep(10)
  }
  scope(origin: string, owner: AbortSignal): ChatManager {
    const events = this.app.bus.scope(origin, owner)
    const send = async (text: string, o: ChatOptions = {}, retry = false) => {
      const conversation = o.conversation ?? crypto.randomUUID()
      const available = this.app.models(),
        fallback = this.app.preferencesView.defaultModel
      const selected = o.model ?? (available.includes(fallback) ? fallback : (available[0] ?? ""))
      const signal = o.signal ? AbortSignal.any([o.signal, owner]) : owner
      const task = this.execute(
        conversation,
        selected,
        text,
        retry,
        signal,
        events.request,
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
  private execute(
    id: string,
    model: string,
    text: string,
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
    check(
      retry || (typeof text === "string" && text.trim() && text.length <= 64000),
      "消息需为 1 至 64000 个字符",
    )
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
      const insert = this.db.query("INSERT INTO turns VALUES (?,?,?,?,?,?,?)")
      if (retry) {
        const last = this.history(id).at(-1)
        check(last?.role === "assistant", "没有可以重新生成的回复")
        this.db.run("DELETE FROM turns WHERE id=?", [last.id])
      } else {
        this.db.run("INSERT OR IGNORE INTO threads VALUES (?,?,?)", [
          id,
          text.trim().slice(0, 40),
          created,
        ])
        insert.run(crypto.randomUUID(), id, "user", text, model, "complete", created)
      }
      this.db.run("UPDATE threads SET updated=? WHERE id=?", [created, id])
      const context = this.db
        .query<Message, [string, number]>(
          "SELECT role,content FROM turns WHERE thread=? AND status='complete' ORDER BY rowid DESC LIMIT ?",
        )
        .all(id, prefs.historyLimit)
        .reverse()
      if (prefs.systemPrompt) context.unshift({ role: "system", content: prefs.systemPrompt })
      insert.run(turn.id, id, turn.role, "", model, turn.status, created)
      return context
    })()
    const stop = new AbortController()
    this.active.set(id, stop)
    const combined = AbortSignal.any([stop.signal, signal, this.controller.signal])
    return (async () => {
      try {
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
          AbortSignal.any([combined, AbortSignal.timeout(prefs.timeout * 1000)]),
        )
        check(
          typeof result === "string" && result.length && result.length <= 2_000_000,
          "模型返回内容无效",
        )
        turn.content = result
        turn.status = "complete"
      } catch (err) {
        turn.status = combined.aborted ? "stopped" : "error"
        if (turn.status === "error")
          turn.content +=
            (turn.content ? "\n\n" : "") + (err instanceof Error ? err.message : "生成失败")
      } finally {
        this.active.delete(id)
        this.db.run("UPDATE threads SET updated=MAX(updated+1,?) WHERE id=?", [Date.now(), id])
        this.db.run("UPDATE turns SET content=?, status=? WHERE id=?", [
          turn.content,
          turn.status,
          turn.id,
        ])
      }
      return turn
    })()
  }
}
