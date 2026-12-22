import type { Capabilities, Context, Skill } from "./sdk"
import type { Bus } from "./bus"
import { check } from "./packages"
import { Ajv, Ajv2020 } from "./deps"
import { applyTransform } from "./rounds"

export function extensions(
  events: ReturnType<Bus["scope"]>,
  owner: string,
  revision: string,
  entries: Capabilities,
  contexts: Context["contexts"],
): Pick<Context, "tool" | "skill" | "context" | "beforeModel"> {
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
    beforeModel(transform, priority) {
      events.use(
        "model.prepare",
        async (draft, next, meta) => {
          await applyTransform(draft, transform, meta, contexts)
          return next()
        },
        priority,
      )
    },
    context(transform, priority) {
      events.use(
        "context.prepare",
        async (draft, next, meta) => {
          await applyTransform(draft, transform, meta, contexts)
          return next()
        },
        priority,
      )
    },
  }
}
