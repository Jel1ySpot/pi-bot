import type { StepRequest, ToolCall, ToolResult } from "./sdk"
import { consumer } from "./consumer"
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
        async (request, next, { signal }) => {
          if (!request.tools?.length) return next()
          const { tools } = await ctx.client.capabilities()
          const definitions = request.tools.map((id, i) => {
            const tool = tools.find((t) => t.id === id)
            check(tool, "指定工具不可用：" + id)
            return {
              ...tool,
              name: ("t" + i + "_" + id.replace(/[^a-zA-Z0-9_-]/g, "_")).slice(0, 64),
            }
          })
          let previous: StepRequest["previous"]
          const called = new Set<string>()
          let output = 0
          for (;;) {
            signal.throwIfAborted()
            const result = await ctx.request(
              "model.step",
              { ...request, definitions, previous },
              signal,
            )
            if (!result.calls.length) return result.text
            check(called.size + result.calls.length <= maxCalls, "已达到本次工具调用上限")
            const batch = result.calls.map((call) => {
              const tool = definitions.find((t) => t.name === call.name)
              check(tool, "模型请求了未选择的工具")
              check(call.id && !called.has(call.id), "无效或重复的工具调用")
              called.add(call.id)
              return { tool, call }
            })
            const results: (ToolResult & { call: ToolCall })[] = []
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
              results.push({ call, text: reply.text, isError: reply.isError })
            }
            previous = { state: result.state, results }
          }
        },
        -20000,
      )
    },
  },
}
