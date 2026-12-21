import type { Capabilities, Context, Message, Selection, Skill } from "./sdk"
import type { Bus } from "./bus"
import { check } from "./packages"
import { Ajv, Ajv2020 } from "./deps"
import { modelMessages } from "./multimodal"

export function selection(value: Selection) {
  function ids(list: string[] = []) {
    check(
      Array.isArray(list) &&
        list.length <= 64 &&
        list.every((id) => typeof id === "string" && id.length > 0 && id.length <= 256),
      "能力选择无效",
    )
    return [...new Set(list)]
  }
  return { skills: ids(value.skills), tools: ids(value.tools) }
}

export function extensions(
  events: ReturnType<Bus["scope"]>,
  owner: string,
  revision: string,
  entries: Capabilities,
): Pick<Context, "tool" | "skill" | "context"> {
  function register<T extends Skill>(definition: T, existing: Skill[]) {
    const id = owner + "/" + definition.id
    check(
      /^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/.test(definition.id) &&
        id.length <= 256 &&
        typeof definition.description === "string" &&
        definition.description.length <= 8192 &&
        !existing.some((e) => e.id === id),
      "能力标识重复或无效：" + id,
    )
    return { ...structuredClone(definition), id, owner, revision }
  }
  return {
    skill(skill, read) {
      const entry = register(skill, entries.skills)
      events.handle(
        "skill.read",
        (_, meta) => read(meta.signal),
        (r) => r.id === entry.id,
      )
      entries.skills.push(entry)
    },
    tool(tool, execute) {
      const entry = register(tool, entries.tools)
      check(
        entry.inputSchema.type === "object" && JSON.stringify(entry.inputSchema).length <= 65536,
        "工具参数必须是对象 schema",
      )
      const Validator = String(entry.inputSchema.$schema).includes("2020-12") ? Ajv2020 : Ajv
      const validate = new Validator({
        strict: false,
        ownProperties: true,
        addUsedSchema: false,
        logger: false,
      }).compile(entry.inputSchema)
      events.handle(
        "tool.call",
        async (r, meta) => {
          check(!r.revision || r.revision === revision, "工具已重载，请重新选择")
          check(validate(r.arguments), "工具参数无效：" + entry.id)
          const callId = r.callId ?? meta.id
          const notify = async (end?: boolean) => {
            const signal = AbortSignal.any([meta.signal, AbortSignal.timeout(1500)])
            const info = { id: entry.id, callId }
            try {
              if (end === undefined) await events.emit("tool.started", info, signal)
              else await events.emit("tool.finished", { ...info, isError: end }, signal)
            } catch {
              /* Observers cannot change the result of a tool call. */
            }
          }
          await notify()
          let failed = true
          try {
            meta.signal.throwIfAborted()
            const result = await execute(r.arguments, { ...meta, callId })
            check(
              typeof result.text === "string" && result.text.length <= 128000,
              "工具输出无效或过长",
            )
            failed = !!result.isError
            return result
          } finally {
            await notify(failed)
          }
        },
        (r) => r.id === entry.id,
      )
      entries.tools.push(entry)
    },
    context(transform, priority) {
      events.use(
        "context.prepare",
        async (draft, next, meta) => {
          const updated = await transform(draft, meta)
          return next(updated ? { ...draft, messages: updated } : draft)
        },
        priority,
      )
    },
  }
}

export function contextPipeline(bus: Bus) {
  const host = bus.scope("$context", new AbortController().signal)
  host.handle("context.prepare", (draft) => draft.messages)
  host.use(
    "model.generate",
    async (req, next, { signal, origin }) => {
      const { skills, tools } = selection(req)
      const messages: Message[] = []
      let size = 0
      for (const id of skills) {
        const body = await host.request("skill.read", { id }, signal)
        check(typeof body === "string" && (size += body.length) <= 128000, "技能内容过长")
        messages.push({ role: "system", content: "[Skill " + id + "]\n" + body })
      }
      const original = structuredClone(req.messages)
      const i = original.findIndex((m) => m.role !== "system")
      original.splice(i < 0 ? original.length : i, 0, ...messages)
      const prepared = await host.request(
        "context.prepare",
        {
          origin,
          model: req.model,
          conversation: req.conversation,
          messages: original,
          skills: [...skills],
          tools: [...tools],
        },
        signal,
      )
      check(
        Array.isArray(prepared) &&
          prepared.every(
            (m) =>
              m &&
              ["user", "assistant", "system"].includes(m.role) &&
              typeof m.content === "string",
          ),
        "上下文格式无效",
      )
      return next({
        ...req,
        messages: await modelMessages(prepared, host.request, signal),
        skills,
        tools,
      })
    },
    -10000,
  )
}
