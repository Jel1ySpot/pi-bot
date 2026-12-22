import type { AgentCheckpoint, CallResult, StepRequest, ToolRound } from "./sdk"
import { continuation, usage, type ControlledRequest } from "./checkpoint"
import { nextRound, preparedStep, toolAlias, type PreparedRequest } from "./rounds"
import { consumer } from "./consumer"
import { protocolStage } from "./bus"
import { userMessage } from "./sdk"
import { check } from "./packages"
import type { Builtin } from "./runtime"
export const agent: Builtin = {
  enabled: true,
  manifest: {
    api: 1,
    id: "agent",
    name: "Agent",
    version: "1.0.0",
    description: "独立运行多轮工具调用，只向模型开放调用方选定的工具。",
    files: {},
  },
  plugin: {
    setup(ctx) {
      const run = consumer(ctx)
      ctx.handle("agent.run", (req, { signal }) => {
        if (!("input" in req)) return run(req, signal)
        const { input, ...options } = req
        return run(
          { ...options, messages: [...(options.messages ?? []), userMessage(input)] },
          signal,
        )
      })
      const { maxCalls } = ctx.settings.register(
        {
          maxCalls: {
            label: "每次生成最多调用工具次数",
            type: "number",
            min: 1,
            max: 32,
            default: 8,
          },
        },
        (s) => check(Number.isInteger(s.maxCalls), "次数必须是整数"),
      )
      ctx.use(
        "model.generate",
        protocolStage<"model.generate">(async (request, next, { signal }) => {
          const {
            [nextRound]: prepare,
            [continuation]: control,
            ...first
          } = request as PreparedRequest & ControlledRequest
          const resume = control?.resume
          if (!request.tools?.length && !resume) return next()
          const history: ToolRound[] = resume?.history ?? []
          const pinned = new Map<string, { name: string; revision: string }>()
          for (const { id, name, revision } of resume?.pins ?? [])
            pinned.set(id, { name, revision })
          const lastResults = history.at(-1)?.results
          let previous: StepRequest["previous"] = lastResults
            ? { state: resume?.state, results: lastResults }
            : undefined
          const consumed = usage(history)
          const { called } = consumed
          let output = consumed.output
          const limit = Math.min(maxCalls, resume?.maxCalls ?? maxCalls)
          let current = first
          for (;;) {
            signal.throwIfAborted()
            const last = history.at(-1)
            const { tools } = await ctx.client.capabilities()
            const definitions = (current.tools ?? []).map((id) => {
              const tool = tools.find((t) => t.id === id)
              check(tool, "指定工具不可用：" + id)
              const pin = pinned.get(id) ?? {
                name: toolAlias(id, pinned.size),
                revision: tool.revision,
              }
              check(pin.revision === tool.revision, "工具已重载，请重新选择：" + id)
              pinned.set(id, pin)
              return { ...tool, name: pin.name }
            })
            // Never hand another model a provider-private continuation.
            if (previous && current.model !== last?.model)
              previous = { ...previous, state: undefined }
            const result = await ctx.request(
              "model.step",
              preparedStep({
                ...current,
                definitions,
                previous,
                history: structuredClone(history),
              }),
              signal,
            )
            if (!result.calls.length) return result.text
            check(called.size + result.calls.length <= limit, "已达到本次工具调用上限")
            const batch = result.calls.map((call) => {
              const tool = definitions.find((t) => t.name === call.name)
              check(tool, "模型请求了未选择的工具")
              check(call.id && !called.has(call.id), "无效或重复的工具调用")
              called.add(call.id)
              return { tool, call }
            })
            const results: CallResult[] = []
            control?.executing?.(result.state, result.calls)
            for (const { tool, call } of batch) {
              const reply = await ctx.request(
                "tool.call",
                {
                  id: tool.id,
                  callId: call.id,
                  revision: tool.revision,
                  arguments: call.arguments,
                },
                signal,
              )
              check((output += reply.text.length) <= 256000, "累计工具结果过长")
              results.push({
                toolId: tool.id,
                call: { id: call.id, name: call.name, arguments: call.arguments },
                text: reply.text,
                isError: reply.isError,
              })
            }
            history.push({
              model: current.model,
              text: result.text,
              results,
              after: current.messages.filter((m) => m.role !== "system").length,
            })
            previous = { state: result.state, results }
            const completed: AgentCheckpoint = {
              history: [...history],
              state: result.state,
              maxCalls: limit,
              pins: [...pinned].map(([id, pin]) => ({ id, ...pin })),
            }
            await control?.record?.(completed, first)
            signal.throwIfAborted()
            current = prepare
              ? await prepare(history.length + 1, results, signal, completed)
              : first
          }
        }),
        -20000,
      )
    },
  },
}
