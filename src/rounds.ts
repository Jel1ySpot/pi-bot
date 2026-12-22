import { protocolStage, type Bus } from "./bus"
import type {
  CallResult,
  AgentCheckpoint,
  ContextDraft,
  ContextManager,
  RoundDraft,
  ContextOverrides,
  ContextTransform,
  Message,
  Meta,
  ModelRequest,
  Registered,
  SelectionPatch,
  StepRequest,
  Tool,
} from "./sdk"
import { check } from "./packages"
import { modelMessages } from "./multimodal"
import { object } from "./settings"
import { continuation, type ControlledRequest } from "./checkpoint"
import { insertSystem, withOverrides } from "./contexts"

function ids(list: string[]) {
  check(
    Array.isArray(list) &&
      list.every((id) => typeof id === "string" && id.length > 0 && id.length <= 256),
    "能力选择无效",
  )
  const unique = [...new Set(list)]
  check(unique.length <= 64, "能力选择无效")
  return unique
}

function edit(base: string[], change: SelectionPatch | undefined) {
  if (change === undefined) return ids(base)
  if (Array.isArray(change)) return ids(change)
  check(object(change), "能力变更无效")
  const remove = new Set(ids(change.remove ?? []))
  return ids([...base, ...ids(change.add ?? [])].filter((id) => !remove.has(id)))
}

function validate(draft: RoundDraft) {
  check(
    typeof draft.model === "string" && /^[a-z][a-z0-9_-]{0,63}\/\S+$/.test(draft.model),
    "模型 ID 无效",
  )
  check(object(draft.options), "模型选项无效")
  check(
    Array.isArray(draft.messages) &&
      draft.messages.every(
        (m) =>
          m && ["user", "assistant", "system"].includes(m.role) && typeof m.content === "string",
      ),
    "上下文格式无效",
  )
  draft.skills = ids(draft.skills)
  draft.tools = ids(draft.tools)
}

// Carried by object spread when a legacy context.prepare middleware replaces the draft.
const reconcile = Symbol("reconcileSkills")
const checkpoint = Symbol("checkpoint")
type Hydrated = RoundDraft & {
  [reconcile]?: (current: RoundDraft) => Promise<void>
  [checkpoint]?: AgentCheckpoint
}

export async function applyTransform(
  draft: Hydrated,
  fn: ContextTransform,
  meta: Meta,
  contexts: ContextManager,
) {
  // Bind the new branch to the plugin running this callback, not the model caller.
  const view = { ...draft } as ContextDraft
  Object.defineProperty(view, "system", {
    value: (content: string) => insertSystem(view.messages, content),
  })
  Object.defineProperty(view, "fork", {
    value: (overrides: ContextOverrides = {}) => {
      const { model, conversation, tools, skills, options } = view
      // The branch hydrates its own selection once, including when forked after injection.
      const messages = draft[reconcile]
        ? view.messages.filter(
            (m) =>
              !(
                m.role === "system" &&
                skills.some((id) => m.content.startsWith("[Skill " + id + "]\n"))
              ),
          )
        : view.messages
      return contexts.restore(
        withOverrides(
          {
            version: 1,
            model,
            conversation,
            messages,
            tools,
            skills,
            options,
            middleware: false,
            agent: draft[checkpoint],
          },
          overrides,
        ),
      )
    },
  })
  const update = await fn(view, meta)
  Object.assign(draft, view)
  meta.signal.throwIfAborted()
  if (Array.isArray(update)) draft.messages = structuredClone(update)
  else if (update !== undefined) {
    check(update && typeof update === "object", "上下文变更无效")
    if (update.model !== undefined) draft.model = update.model
    if (update.messages !== undefined) draft.messages = structuredClone(update.messages)
    if (update.options !== undefined) {
      check(object(update.options), "模型选项无效")
      draft.options = {
        ...draft.options,
        ...(copyOptions(update.options) as Record<string, unknown>),
      }
    }
    draft.skills = edit(draft.skills, update.skills)
    draft.tools = edit(draft.tools, update.tools)
  }
  validate(draft)
  await draft[reconcile]?.(draft)
}

// Keep callbacks and opaque provider handles intact while isolating nested parameter bags.
function copyOptions(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(copyOptions)
  if (object(value) && Object.getPrototypeOf(value) === Object.prototype)
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, copyOptions(v)]))
  return value
}

function inject(messages: Message[], skills: Message[]) {
  const i = messages.findIndex((m) => m.role !== "system")
  messages.splice(i < 0 ? messages.length : i, 0, ...skills)
}

type Prepare = (
  round: number,
  results: CallResult[],
  signal: AbortSignal,
  agent?: AgentCheckpoint,
) => Promise<ModelRequest>
export const nextRound = Symbol("nextRound")
export type PreparedRequest = ModelRequest & { [nextRound]?: Prepare }

const prepared = Symbol("preparedStep")
export function preparedStep(req: StepRequest) {
  return { ...req, [prepared]: true }
}

export function toolAlias(id: string, index: number) {
  return ("t" + index + "_" + id.replace(/[^a-zA-Z0-9_-]/g, "_")).slice(0, 64)
}

export function contextPipeline(bus: Bus, tools: () => Registered<Tool>[]) {
  const host = bus.scope("$context", new AbortController().signal)
  host.handle("model.prepare", (draft) => draft)
  host.handle("context.prepare", async (draft: Hydrated) => {
    await draft[reconcile]?.(draft)
    return draft.messages
  })

  async function hydrate(draft: RoundDraft, signal: AbortSignal) {
    let size = 0
    async function read(id: string): Promise<Message> {
      const body = await host.request("skill.read", { id }, signal)
      check(typeof body === "string" && (size += body.length) <= 128000, "技能内容过长")
      return { role: "system", content: "[Skill " + id + "]\n" + body }
    }
    const inserted = new Map<string, Message>()
    async function sync(current: RoundDraft) {
      validate(current)
      // Respect deliberate message filtering. Only add newly selected Skills.
      for (const [id, item] of inserted) {
        if (current.skills.includes(id)) continue
        current.messages = current.messages.filter(
          (m) =>
            m !== item && !(m.role === "system" && m.content.startsWith("[Skill " + id + "]\n")),
        )
        inserted.delete(id)
      }
      const added: Message[] = []
      for (const id of current.skills)
        if (!inserted.has(id)) {
          const message = await read(id)
          inserted.set(id, message)
          added.push(message)
        }
      if (added.length) inject(current.messages, added)
      const { model, options, skills, tools } = current
      Object.assign(draft, { model, options, skills, tools })
    }
    await sync(draft)
    const input: Hydrated = { ...draft, [reconcile]: sync }
    draft.messages = await host.request("context.prepare", input, signal)
    validate(draft)
  }

  function pipeline(input: ModelRequest, origin: string): Prepare {
    // Snapshot the caller's data before yielding. Never reuse another round's injected messages.
    const req = { ...input }
    let messages = structuredClone(req.messages)
    const skills = ids(req.skills ?? [])
    const selected = ids(req.tools ?? [])
    const options = copyOptions(req.options ?? {})
    return async (round, results, active, agent) => {
      if (messages.some((m) => m?.source))
        messages = await modelMessages(messages, host.request, active)
      const draft = await host.request(
        "model.prepare",
        {
          origin,
          round,
          results: structuredClone(results),
          conversation: req.conversation,
          model: req.model,
          messages: structuredClone(messages),
          skills: [...skills],
          tools: [...selected],
          options: copyOptions(options) as Record<string, unknown>,
          [checkpoint]: agent,
        } as Hydrated,
        active,
      )
      validate(draft)
      await hydrate(draft, active)
      return {
        ...req,
        model: draft.model,
        options: draft.options,
        skills: draft.skills,
        tools: draft.tools,
        messages: await modelMessages(draft.messages, host.request, active),
      }
    }
  }

  host.use(
    "model.generate",
    protocolStage<"model.generate">(async (req, next, { signal, origin }) => {
      const { [continuation]: control, ...base } = req as ControlledRequest
      const prepare = pipeline(base, origin)
      const resume = control?.resume
      const first: PreparedRequest = await prepare(
        (resume?.history.length ?? 0) + 1,
        resume?.history.at(-1)?.results ?? [],
        signal,
        resume,
      )
      if (first.tools?.length || resume) {
        first[nextRound] = prepare
        if (control) Object.assign(first, { [continuation]: control })
      }
      return next(first)
    }),
    -10000,
  )

  // Third-party agents may call model.step directly, with their own tool definitions.
  host.use(
    "model.step",
    protocolStage<"model.step">(async (step, next, { signal, origin }) => {
      const { [prepared]: ready, ...req } = step as StepRequest & { [prepared]?: boolean }
      if (ready) return next(req)
      const supplied = new Map(req.definitions.map((def) => [def.id, def]))
      const prepare = pipeline({ ...req, tools: req.tools ?? [...supplied.keys()] }, origin)
      const last = req.history?.at(-1)
      const round = last ? req.history!.length + 1 : req.previous ? 2 : 1
      const results = req.previous?.results ?? last?.results ?? []
      const catalog = tools()
      const resume = results.length
        ? {
            history: req.history?.length ? req.history : [{ model: req.model, text: "", results }],
            maxCalls: 32,
            state: req.previous?.state,
            pins: req.definitions.flatMap(({ id, name }) => {
              const entry = catalog.find((t) => t.id === id)
              return entry ? [{ id, name, revision: entry.revision }] : []
            }),
          }
        : undefined
      const current = await prepare(round, results, signal, resume)
      const names = new Set(req.definitions.map((def) => def.name))
      let index = 0
      const definitions = (current.tools ?? []).map((id) => {
        const original = supplied.get(id)
        if (original) return original
        const tool = catalog.find((tool) => tool.id === id)
        check(tool, "指定工具不可用：" + id)
        let name = toolAlias(id, index++)
        while (names.has(name)) name = toolAlias(id, index++)
        names.add(name)
        return { ...tool, name }
      })
      const previous =
        req.previous || last
          ? {
              results,
              state: (last?.model ?? req.model) === current.model ? req.previous?.state : undefined,
            }
          : undefined
      return next({ ...req, ...current, definitions, previous })
    }),
    10000,
  )
}
