import { defineSettings, type Context, type ModelRequest, type Selection } from "./sdk"

const defaults = defineSettings({
  skills: {
    label: "默认 Skill",
    description: "只注入勾选的技能正文，留空不加载。",
    type: "array",
    items: { label: "Skill ID", required: true },
    max: 64,
    discover: { action: "skills", depends: [] },
  },
  tools: {
    label: "允许调用的工具（含 MCP）",
    description: "所选工具可由模型自动调用，结果会发送给模型。留空关闭工具。",
    type: "array",
    items: { label: "工具 ID", required: true },
    max: 64,
    discover: { action: "tools", depends: [] },
  },
})
export function consumer(ctx: Context) {
  const policy = ctx.settings.register(defaults)
  for (const kind of ["skills", "tools"] as const) {
    ctx.action(kind, async () => ({
      ids: (await ctx.client.capabilities())[kind].map((item) => item.id),
      live: true,
    }))
  }
  return (request: ModelRequest, signal: AbortSignal) => {
    const selected: Selection = {
      skills: request.skills ?? policy.skills,
      tools: request.tools ?? policy.tools,
    }
    return ctx.request("model.generate", { ...request, ...selected }, signal)
  }
}
