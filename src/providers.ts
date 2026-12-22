import type { Builtin } from "./runtime"
import { check, identifier } from "./packages"
import { object } from "./settings"
import { presets, providerSettings, prepare, queryModels, type Profile } from "./provider-engine"
export { formats, presets, providerSettings, compatibleStep } from "./provider-engine"

export const modelService: Builtin = {
  previousId: "omp",
  enabled: true,
  manifest: {
    api: 1,
    id: "model-service",
    modelProvider: "multi",
    settings: providerSettings,
    version: "1.0.0",
    name: "模型服务",
    description: "管理多个模型提供方、自定义地址与 API 格式。",
    files: {},
  },
  plugin: {
    setup(c) {
      const { providers } = c.values as { providers: Profile[] }
      c.action("discover", async (body, signal) => {
        check(
          object(body) &&
            typeof body.preset === "string" &&
            Object.hasOwn(presets, body.preset) &&
            typeof body.base === "string" &&
            typeof body.api === "string",
          "无效提供方",
        )
        let key = typeof body.key === "string" ? body.key : ""
        if (object(body.key)) {
          const marker = body.key.$keep
          const snapshot = c.plugins.list().find((p) => p.manifest.id === c.id)?.values.providers
          const index = Array.isArray(snapshot)
            ? snapshot.findIndex((p) => object(p) && object(p.key) && p.key.$keep === marker)
            : -1
          const saved = providers[index]
          check(
            saved &&
              saved.provider === body.provider &&
              saved.preset === body.preset &&
              saved.api === body.api &&
              saved.base === body.base,
            "地址或提供方已改变，请重新输入密钥",
          )
          key = saved.key
        }
        return queryModels(
          { preset: body.preset, base: body.base, api: body.api, key },
          signal,
          c.fetch,
        )
      })
      for (const p of providers) {
        if (!p.enabled) continue
        const l = p.limits
        check(
          [l.attempts, l.maxTokens, l.contextWindow, l.topK].every(Number.isInteger) &&
            l.maxTokens <= l.contextWindow,
          "Token 上限、尝试次数和 Top K 需为整数，输出上限不能超过上下文",
        )
        check(identifier.test(p.provider), "提供方 ID 必须以小写字母开头")
        const step = prepare(p, c)
        c.provider(
          p.provider,
          [...new Set(p.models)],
          async (req, meta) => (await step({ ...req, definitions: [] }, meta)).text,
          step,
        )
      }
    },
  },
}
