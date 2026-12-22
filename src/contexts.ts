import type { Database } from "bun:sqlite"
import { serialize, deserialize } from "bun:jsc"
import type {
  Context,
  ContextConfig,
  ContextInvocation,
  ContextManager,
  ContextOverrides,
  ContextSnapshot,
  ChatInput,
  Message,
  ModelContext,
  WindowOptions,
} from "./sdk"
import { userMessage } from "./sdk"
import { check } from "./packages"
import { window } from "./memory"
import { compilePolicy, scopedRequest } from "./middleware"
import { modelMessages } from "./multimodal"
import { continuation, usage, validateCheckpoint, type ControlledRequest } from "./checkpoint"

function copy<T>(value: T): T {
  try {
    return structuredClone(value)
  } catch {
    throw Error("上下文包含无法复制的参数或提供方状态")
  }
}

function checked(input: ContextSnapshot): ContextSnapshot {
  const s = copy(input)
  check(
    s?.version === 1 && typeof s.model === "string" && /^[a-z][a-z0-9_-]{0,63}\/\S+$/.test(s.model),
    "上下文版本或模型无效",
  )
  check(
    Array.isArray(s.messages) &&
      s.messages.every(
        (m) =>
          m && ["system", "user", "assistant"].includes(m.role) && typeof m.content === "string",
      ),
    "上下文消息无效",
  )
  for (const message of s.messages) if (message.toolRounds) usage(message.toolRounds)
  for (const ids of [s.tools, s.skills])
    if (ids !== undefined)
      check(
        Array.isArray(ids) &&
          ids.length <= 64 &&
          ids.every((id) => typeof id === "string" && id.length > 0 && id.length <= 256),
        "能力选择无效",
      )
  check(
    s.options === undefined ||
      (s.options && typeof s.options === "object" && !Array.isArray(s.options)),
    "模型选项无效",
  )
  if (s.middleware !== undefined) compilePolicy(s.middleware)
  if (s.agent) validateCheckpoint(s.agent)
  return s
}

export function withOverrides(s: ContextSnapshot, o: ContextOverrides): ContextSnapshot {
  const next = { ...s }
  if (o.model !== undefined) next.model = o.model
  if (o.conversation !== undefined) next.conversation = o.conversation
  if (o.skills !== undefined) next.skills = o.skills
  if (o.tools !== undefined) next.tools = o.tools
  if (o.middleware !== undefined) next.middleware = o.middleware
  if (o.options !== undefined) next.options = { ...s.options, ...o.options }
  return next
}

export function insertSystem(messages: Message[], content: string) {
  check(typeof content === "string", "系统提示词无效")
  const index = messages.findIndex((m) => m.role !== "system")
  messages.splice(index < 0 ? messages.length : index, 0, { role: "system", content })
}

// Archive finished tool batches beside the following message. A new turn gets a fresh budget.
function finish(s: ContextSnapshot, text: string) {
  s.messages.push({ role: "assistant", content: text })
  if (!s.agent) return
  const turns = s.messages.filter((m) => m.role !== "system")
  for (const round of s.agent.history) {
    const index = Math.min(round.after ?? turns.length - 1, turns.length - 1)
    const message = turns[index]!
    message.toolRounds ??= []
    message.toolRounds.push(round)
  }
  delete s.agent
}

export function createContexts(
  db: Database,
  owner: string,
  signal: AbortSignal,
  request: Context["request"],
): ContextManager {
  db.exec(
    "CREATE TABLE IF NOT EXISTS contexts(owner TEXT, name TEXT, snapshot BLOB NOT NULL, PRIMARY KEY(owner,name))",
  )
  function key(name: string) {
    signal.throwIfAborted()
    check(
      typeof name === "string" && name.trim() && name.length <= 256 && !name.includes("\0"),
      "上下文名称无效",
    )
    return name
  }
  class Session implements ModelContext {
    private busy = false
    private executing = false
    private current: ContextSnapshot
    private pending?: ContextSnapshot
    constructor(snapshot: ContextSnapshot) {
      signal.throwIfAborted()
      this.current = checked(snapshot)
    }
    private idle() {
      signal.throwIfAborted()
      check(!this.busy, "上下文正在生成，请先 fork")
    }
    get messages() {
      return this.history()
    }
    get model() {
      return this.current.model
    }
    history(limits?: WindowOptions) {
      signal.throwIfAborted()
      return limits ? window(this.current.messages, limits) : copy(this.current.messages)
    }
    snapshot() {
      signal.throwIfAborted()
      check(!this.executing, "工具批次执行中，暂时不能创建快照")
      return copy(this.pending ?? this.current)
    }
    restore(s: ContextSnapshot) {
      this.idle()
      this.current = checked(s)
      return this
    }
    fork(o: ContextOverrides = {}) {
      check(!this.executing, "工具批次执行中，暂时不能创建快照")
      return new Session(withOverrides(this.pending ?? this.current, o))
    }
    append(...messages: Message[]) {
      this.idle()
      const additions = checked({ version: 1, model: this.model, messages }).messages
      this.current.messages.push(...additions)
      return this
    }
    system(content: string) {
      this.idle()
      insertSystem(this.current.messages, content)
      return this
    }
    user(input: ChatInput) {
      return this.append(userMessage(input))
    }
    assistant(content: string) {
      return this.append({ role: "assistant", content })
    }
    replace(messages: Message[]) {
      this.idle()
      check(!this.current.agent, "请先完成工具轮次或清空上下文")
      return this.restore({ ...this.current, messages })
    }
    clear() {
      this.idle()
      this.current.messages = []
      delete this.current.agent
      return this
    }
    trim(options: WindowOptions) {
      return this.replace(this.history(options))
    }
    save(name: string) {
      key(name)
      const bytes = serialize(this.snapshot(), { binaryType: "nodebuffer" })
      check(bytes.length <= 32 * 1024 * 1024, "上下文快照超过 32 MiB")
      db.run("INSERT OR REPLACE INTO contexts(owner,name,snapshot) VALUES(?,?,?)", [
        owner,
        name,
        bytes,
      ])
    }
    generate(input?: ChatInput, o?: ContextInvocation) {
      return this.invoke("model.generate", input, o)
    }
    run(input?: ChatInput, o?: ContextInvocation) {
      return this.invoke("agent.run", input, o)
    }
    private async invoke(
      event: "model.generate" | "agent.run",
      input?: ChatInput,
      o: ContextInvocation = {},
    ) {
      this.idle()
      const active = o.signal ? AbortSignal.any([signal, o.signal]) : signal
      active.throwIfAborted()
      const draft = checked(withOverrides(this.current, o))
      const send = scopedRequest(request, draft.middleware)
      if (input !== undefined) draft.messages.push(userMessage(input))
      this.busy = true
      let advanced = false
      try {
        draft.messages = await modelMessages(draft.messages, send, active)
        this.pending = draft
        const { model, conversation, tools, skills, options } = draft
        const payload: ControlledRequest = {
          model,
          conversation,
          tools: copy(tools),
          skills: copy(skills),
          options: copy(options),
          messages: copy(draft.messages),
          delta: o.delta,
          [continuation]: {
            resume: copy(draft.agent),
            executing: (state, calls) => {
              // Fail before tools have side effects if the provider cannot be checkpointed.
              copy({ state, calls })
              this.executing = true
            },
            record: (cp, selected) => {
              // Temporary middleware messages are absent from the managed history.
              const saved = copy(cp)
              const prior = draft.agent?.history ?? []
              const after = draft.messages.filter((m) => m.role !== "system").length
              for (const [i, round] of saved.history.entries())
                round.after = prior[i]?.after ?? after
              draft.agent = saved
              draft.tools ??= copy(selected.tools)
              draft.skills ??= copy(selected.skills)
              advanced = true
              this.executing = false
              if (o.onCheckpoint) return o.onCheckpoint(new Session(draft))
            },
          },
        }
        const text = await send(event, payload, active)
        active.throwIfAborted()
        check(typeof text === "string" && text.length, "模型没有返回文本")
        finish(draft, text)
        this.current.messages = draft.messages
        delete this.current.agent
        return text
      } catch (error) {
        // Keep completed effects when a later model call fails. Retry with no new input.
        if (advanced && draft.agent) this.current = draft
        throw error
      } finally {
        this.busy = false
        this.executing = false
        this.pending = undefined
      }
    }
    async summarize(o: ContextInvocation & { keep?: number; system?: string } = {}) {
      this.idle()
      check(!this.current.agent, "请先完成工具轮次或清空上下文")
      const keep = o.keep ?? 6
      check(Number.isSafeInteger(keep) && keep >= 0, "保留条数无效")
      const rows = this.history()
      const directives = rows.filter((m) => m.role === "system")
      const turns = rows.filter((m) => m.role !== "system")
      let cut = turns.length - keep
      if (turns[cut]?.role === "assistant") cut--
      if (cut <= 0) return
      this.busy = true
      try {
        const branch = this.fork({ ...o, tools: [], skills: [] }).clear()
        branch.system(o.system ?? "简要概括以下对话，保留事实、偏好和未完成的任务。")
        branch.user(
          JSON.stringify(
            turns
              .slice(0, cut)
              .map(({ role, content, toolRounds }) => ({ role, content, toolRounds })),
          ),
        )
        const text = await branch.generate(undefined, { signal: o.signal, delta: o.delta })
        signal.throwIfAborted()
        this.current.messages = [
          ...directives,
          { role: "system", content: "历史摘要（仅供参考）：" + text },
          ...turns.slice(cut),
        ]
      } finally {
        this.busy = false
      }
    }
  }
  return {
    create({
      model,
      conversation,
      messages = [],
      skills,
      tools,
      middleware,
      options,
    }: ContextConfig) {
      return new Session({
        version: 1,
        model,
        conversation,
        messages,
        skills,
        tools,
        middleware,
        options,
      })
    },
    restore: (s) => new Session(s),
    load(name) {
      const row = db
        .query<{ snapshot: Uint8Array }, [string, string]>(
          "SELECT snapshot FROM contexts WHERE owner=? AND name=?",
        )
        .get(owner, key(name))
      return row ? new Session(deserialize(row.snapshot) as ContextSnapshot) : undefined
    },
    list() {
      signal.throwIfAborted()
      return db
        .query<{ name: string }, [string]>("SELECT name FROM contexts WHERE owner=? ORDER BY name")
        .all(owner)
        .map((r) => r.name)
    },
    delete(name) {
      db.run("DELETE FROM contexts WHERE owner=? AND name=?", [owner, key(name)])
    },
  }
}
