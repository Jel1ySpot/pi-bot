import {
  getBundledModels,
  getBundledProviders,
  PROVIDER_DESCRIPTORS,
  type Model,
} from "@oh-my-pi/pi-catalog"
import { buildModel } from "@oh-my-pi/pi-catalog/build"
import { getDefaultModelDiscoveryBaseUrl } from "@oh-my-pi/pi-catalog/provider-models/cache-provider-id"
import {
  isBuiltinApi,
  streamSimple,
  type Context as OmpContext,
  type KnownApi,
} from "@oh-my-pi/pi-ai"
import { defineSettings, type InferSettings, type Message, type Values } from "./sdk"
import type { Builtin } from "./runtime"
import { check, identifier } from "./packages"

export const formats = [
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
  "google-generative-ai",
  "openrouter",
  "openai-codex-responses",
  "azure-openai-responses",
  "bedrock-converse-stream",
  "google-vertex",
  "google-interactions",
  "ollama-chat",
  "kiro-api",
  "cursor-agent",
  "gitlab-duo-agent",
  "devin-agent",
  "antigravity-acp",
  "apple-foundation-models",
] as const satisfies readonly KnownApi[]
const exhaustive: Exclude<KnownApi, (typeof formats)[number]> extends never ? true : never = true
const defaults: Record<string, string> = {
  "lm-studio": "http://127.0.0.1:1234/v1",
  siliconflow: "https://api.siliconflow.com/v1",
  "siliconflow-cn": "https://api.siliconflow.cn/v1",
  "singularityapi-dev": "https://api.singularityapi.dev/v1",
  "singularityapi-tech": "https://api.singularityapi.tech/v1",
}
const providers = new Set([
  ...getBundledProviders(),
  ...PROVIDER_DESCRIPTORS.map((p) => p.providerId),
  "kiro",
  "apple-foundation-models",
])
function chatModels(id: string) {
  return getBundledModels(id).filter((m) => isBuiltinApi(m.api))
}
export const presets: Record<string, Values> = {
  custom: { provider: "", api: "openai-completions", base: "", models: [""], key: "" },
}
for (const id of [...providers].sort()) {
  const models = chatModels(id)
  if (!models.length && getBundledModels(id).length) continue
  const main = PROVIDER_DESCRIPTORS.find((p) => p.providerId === id)?.defaultModel
  const api =
    id === "ollama"
      ? "ollama-chat"
      : id === "kiro"
        ? "kiro-api"
        : id === "apple-foundation-models"
          ? "apple-foundation-models"
          : "openai-completions"
  const base = models.length ? "" : (defaults[id] ?? getDefaultModelDiscoveryBaseUrl(id) ?? "")
  const model = models.find((m) => m.id === main)?.id ?? models[0]?.id ?? main ?? ""
  presets[id] = { provider: id, api: models.length ? "auto" : api, models: [model], base, key: "" }
}
export const ompSettings = defineSettings({
  providers: {
    type: "array",
    label: "模型提供方",
    max: 64,
    items: {
      type: "object",
      label: "提供方",
      properties: {
        preset: { type: "select", label: "OMP 预设", options: Object.keys(presets), presets },
        api: {
          type: "select",
          label: "API 格式",
          options: ["auto", ...formats],
          default: "openai-completions",
        },
        provider: { label: "提供方 ID", placeholder: "例如 office", required: true },
        base: { label: "Base URL", placeholder: "留空使用预设地址，兼容服务通常含 /v1" },
        key: {
          label: "API Key 或访问令牌",
          secret: true,
          bind: ["preset", "base", "api", "provider"],
          description: "修改服务地址或类型后请重新填写。",
        },
        models: {
          type: "array",
          label: "模型",
          min: 1,
          items: { label: "模型名称", required: true, suggestions: "models" },
        },
        enabled: { type: "boolean", label: "启用", default: true },
        advanced: { type: "boolean", label: "高级参数" },
        limits: {
          type: "object",
          label: "自定义模型参数",
          when: { key: "advanced", equals: true },
          properties: {
            contextWindow: {
              type: "number",
              label: "上下文长度",
              min: 1,
              max: 100000000,
              default: 128000,
            },
            maxTokens: { type: "number", label: "输出上限", min: 1, max: 10000000, default: 8192 },
          },
        },
      },
    },
  },
})
type Profile = InferSettings<typeof ompSettings>["providers"][number]
function resolveModel(p: Profile, id: string): Model {
  const known = chatModels(p.preset).find((m) => m.id === id)
  const fallback = chatModels(p.preset)[0]
  const api = p.api === "auto" ? (known?.api ?? fallback?.api) : p.api
  check(api && isBuiltinApi(api), "请指定 API 格式")
  const baseUrl = p.base.trim().replace(/\/+$/, "") || known?.baseUrl || fallback?.baseUrl || ""
  if (p.base) {
    const url = new URL(baseUrl)
    check(
      !url.username &&
        !url.password &&
        !url.search &&
        !url.hash &&
        (url.protocol === "https:" ||
          (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))),
      "仅支持 HTTPS 或本机 HTTP 服务",
    )
  }
  if (
    !known &&
    ![
      "apple-foundation-models",
      "azure-openai-responses",
      "kiro-api",
      "bedrock-converse-stream",
      "google-vertex",
    ].includes(api)
  )
    check(baseUrl, "请填写 Base URL")
  if (known && known.api === api) return { ...known, baseUrl, ...(p.advanced ? p.limits : {}) }
  return buildModel({
    id,
    name: id,
    api,
    provider: p.preset === "custom" ? "pi-bot-custom" : p.preset,
    baseUrl,
    input: ["text"],
    reasoning: false,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    ...p.limits,
  })
}
function context(messages: Message[], model: Model): OmpContext {
  const history: OmpContext = { systemPrompt: [], messages: [] }
  for (const { role, content } of messages) {
    const timestamp = Date.now()
    if (role === "system") history.systemPrompt!.push(content)
    else if (role === "user") history.messages.push({ role, content, timestamp })
    else
      history.messages.push({
        role,
        timestamp,
        api: model.api,
        model: model.id,
        provider: model.provider,
        stopReason: "stop",
        content: [{ type: "text", text: content }],
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      })
  }
  return history
}
export const omp: Builtin = {
  enabled: true,
  manifest: {
    api: 1,
    id: "omp",
    version: "1.0.0",
    name: "OMP 模型服务",
    description: "管理多个模型提供方、自定义地址与 API 格式。",
    files: {},
  },
  plugin: {
    setup(c) {
      const { providers } = c.settings.register(ompSettings)
      c.action("models", (preset) =>
        typeof preset === "string" && Object.hasOwn(presets, preset)
          ? chatModels(preset).map((m) => m.id)
          : [],
      )
      for (const p of providers) {
        if (!p.enabled) continue
        check(identifier.test(p.provider), "提供方 ID 必须以小写字母开头")
        const models = new Map(p.models.map((id) => [id, resolveModel(p, id)]))
        c.provider(p.provider, [...models.keys()], async (req, { signal }) => {
          const model = models.get(req.model.slice(p.provider.length + 1))!
          const stream = streamSimple(model, context(req.messages, model), {
            ...req.options,
            signal,
            apiKey: p.key || (p.base ? "no-key" : undefined),
          })
          let result = ""
          for await (const event of stream) {
            if (event.type === "error")
              throw Error(
                "模型请求失败 · " +
                  model.api +
                  (event.error.errorStatus
                    ? " HTTP " + event.error.errorStatus
                    : "，请检查服务地址与凭据"),
              )
            if (event.type === "text_delta") {
              req.delta?.(event.delta)
              result += event.delta
            }
            if (event.type === "done") {
              const text = event.message.content
                .filter((x) => x.type === "text")
                .map((x) => x.text)
                .join("")
              return text || result
            }
          }
          throw Error("模型连接提前结束")
        })
      }
    },
  },
}
