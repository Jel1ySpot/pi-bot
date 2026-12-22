import type { CallResult, StepRequest, StepResult, Handler } from "./sdk"
import {
  getBundledModels,
  getBundledProviders,
  PROVIDER_DESCRIPTORS,
  STANDARD_EFFORTS,
  type Model,
} from "@oh-my-pi/pi-catalog"
import { buildModel } from "@oh-my-pi/pi-catalog/build"
import { getDefaultModelDiscoveryBaseUrl } from "@oh-my-pi/pi-catalog/provider-models/cache-provider-id"
import {
  isBuiltinApi,
  streamSimple,
  type Context as ProviderContext,
  type KnownApi,
} from "@oh-my-pi/pi-ai"
import { defineSettings, type InferSettings, type Message, type Values } from "./sdk"
import type { Builtin } from "./runtime"
import { check, identifier } from "./packages"
import { object } from "./settings"
import { discover, validateEndpoint } from "./discovery"
import { wireContent, nativeContent } from "./model-content"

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
export const providerSettings = defineSettings({
  providers: {
    type: "array",
    label: "模型提供方",
    max: 64,
    items: {
      type: "object",
      label: "提供方",
      properties: {
        preset: { type: "select", label: "提供方预设", options: Object.keys(presets), presets },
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
          discover: { action: "discover", depends: ["preset", "provider", "base", "api", "key"] },
          items: { label: "模型名称", required: true },
        },
        enabled: { type: "boolean", label: "启用", default: true },
        advanced: { type: "boolean", label: "高级参数" },
        limits: {
          type: "object",
          label: "生成参数",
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
            timeout: { type: "number", label: "超时（秒）", min: 1, max: 180, default: 120 },
            attempts: { type: "number", label: "HTTP 最大尝试次数", min: 1, max: 5, default: 2 },
            reasoning: {
              type: "select",
              label: "推理强度",
              options: ["auto", ...STANDARD_EFFORTS],
            },
            sampling: { type: "boolean", label: "自定义采样" },
            temperature: {
              type: "number",
              label: "Temperature",
              min: 0,
              max: 2,
              default: 0.7,
              when: { key: "sampling", equals: true },
            },
            topP: {
              type: "number",
              label: "Top P",
              min: 0,
              max: 1,
              default: 1,
              when: { key: "sampling", equals: true },
            },
            topK: {
              type: "number",
              label: "Top K（0 为默认）",
              min: 0,
              max: 10000,
              default: 0,
              when: { key: "sampling", equals: true },
            },
            frequencyPenalty: {
              type: "number",
              label: "频率惩罚",
              min: -2,
              max: 2,
              default: 0,
              when: { key: "sampling", equals: true },
            },
            presencePenalty: {
              type: "number",
              label: "存在惩罚",
              min: -2,
              max: 2,
              default: 0,
              when: { key: "sampling", equals: true },
            },
            stopSequences: {
              type: "array",
              label: "停止序列",
              max: 4,
              items: { label: "停止序列", required: true },
            },
          },
        },
      },
    },
  },
})
type Profile = InferSettings<typeof providerSettings>["providers"][number]
function resolveModel(p: Profile, id: string): Model {
  const known = chatModels(p.preset).find((m) => m.id === id)
  const fallback = chatModels(p.preset)[0]
  const api = p.api === "auto" ? (known?.api ?? fallback?.api) : p.api
  check(api && isBuiltinApi(api), "请指定 API 格式")
  const baseUrl = p.base.trim().replace(/\/+$/, "") || known?.baseUrl || fallback?.baseUrl || ""
  if (p.base) validateEndpoint(baseUrl)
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
  const { contextWindow, maxTokens } = p.limits
  if (known && known.api === api)
    return { ...known, baseUrl, ...(p.advanced ? { contextWindow, maxTokens } : {}) }
  return buildModel({
    id,
    name: id,
    api,
    provider: p.preset === "custom" ? "pi-bot-custom" : p.preset,
    baseUrl,
    input: ["text", "image", "audio"],
    reasoning: false,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow,
    maxTokens,
  })
}
function appendResults(messages: ProviderContext["messages"], results: CallResult[]) {
  for (const { call, text, isError } of results)
    messages.push({
      role: "toolResult",
      toolCallId: call.id,
      toolName: call.name,
      content: [{ type: "text", text }],
      isError: !!isError,
      timestamp: Date.now(),
    })
}
function context(messages: Message[], model: Model, mapped: boolean) {
  const history: ProviderContext = { systemPrompt: [], messages: [] }
  const positions = [0]
  for (const message of messages) {
    for (const round of message.toolRounds ?? []) {
      history.messages.push(assistant(model, round.text, round.results))
      appendResults(history.messages, round.results)
    }
    const { role, content } = message
    const timestamp = Date.now()
    if (role === "system") history.systemPrompt!.push(content)
    else if (role === "user")
      history.messages.push({
        role,
        content: mapped ? content : nativeContent(message, model.input),
        timestamp,
      })
    else history.messages.push(assistant(model, content))
    if (role !== "system") positions.push(history.messages.length)
  }
  return { history, positions }
}
function assistant(
  model: Model,
  content: string,
  results: CallResult[] = [],
): Extract<ProviderContext["messages"][number], { role: "assistant" }> {
  return {
    role: "assistant",
    timestamp: Date.now(),
    api: model.api,
    model: model.id,
    provider: model.provider,
    stopReason: results.length ? "toolUse" : "stop",
    content: [
      ...(content ? [{ type: "text" as const, text: content }] : []),
      ...results.map(({ call }) => ({ type: "toolCall" as const, ...call })),
    ],
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  }
}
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
      const { providers } = c.values as InferSettings<typeof providerSettings>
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
        return discover(body.preset, body.base, body.api, key, chatModels(body.preset), signal)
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
        const models = new Map(p.models.map((id) => [id, resolveModel(p, id)]))
        const step: Handler<"model.step"> = async (req, { signal }) => {
          const model = models.get(req.model.slice(p.provider.length + 1))!
          const sampling = p.advanced && l.sampling
          return nativeStep(model, req, {
            ...(p.advanced
              ? {
                  maxTokens: l.maxTokens,
                  maxHttpAttempts: l.attempts,
                  reasoning: STANDARD_EFFORTS.find((e) => e === l.reasoning),
                  stopSequences: l.stopSequences.length ? l.stopSequences : undefined,
                }
              : {}),
            ...(sampling
              ? {
                  temperature: l.temperature,
                  topP: l.topP,
                  topK: l.topK || undefined,
                  frequencyPenalty: l.frequencyPenalty || undefined,
                  presencePenalty: l.presencePenalty || undefined,
                }
              : {}),
            ...req.options,
            signal: p.advanced
              ? AbortSignal.any([signal, AbortSignal.timeout(Math.ceil(l.timeout * 1000))])
              : signal,
            apiKey: p.key || (p.base ? "no-key" : undefined),
          })
        }
        c.provider(
          p.provider,
          [...models.keys()],
          async (req, meta) => (await step({ ...req, definitions: [] }, meta)).text,
          step,
        )
      }
    },
  },
}
export async function nativeStep(
  model: Model,
  req: StepRequest,
  options: Parameters<typeof streamSimple>[2],
): Promise<StepResult> {
  for (const msg of req.messages)
    for (const part of msg.segments ?? []) {
      if (part.type === "image" || part.type === "audio")
        check(
          model.input.includes(part.type),
          model.id + " 未声明支持" + (part.type === "image" ? "图片" : "音频") + "输入",
        )
    }
  const wire = wireContent(model.api, req.messages)
  const { history, positions } = context(req.messages, model, !!wire)
  const tail: ProviderContext["messages"] = []
  // Only the tool exchanges survive a new draft. Rebuild them portably on a model switch.
  const state = req.previous?.state as { tail?: ProviderContext["messages"] } | undefined
  if (req.previous && state?.tail) {
    tail.push(...state.tail)
    appendResults(tail, req.previous.results)
  } else if (req.previous) {
    check(req.history?.length, "缺少可移植的工具调用历史")
    for (const round of req.history) {
      tail.push(assistant(model, round.text, round.results))
      appendResults(tail, round.results)
    }
  }
  // A branch can append a follow-up after the last tool result. Keep each call/result batch together.
  let cursor = 0
  for (const round of req.history ?? []) {
    const count = 1 + round.results.length
    const offset = positions[round.after ?? -1] ?? positions.at(-1)!
    history.messages.splice(offset + cursor, 0, ...tail.slice(cursor, cursor + count))
    cursor += count
  }
  history.messages.push(...tail.slice(cursor))
  if (req.definitions.length) {
    history.tools = req.definitions.map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
    })) as ProviderContext["tools"]
  }
  let mapped = !wire
  const stream = streamSimple(
    model,
    history,
    wire
      ? {
          ...options,
          onPayload: (payload, model, signal) => {
            const body = wire(payload)
            mapped = true
            return options?.onPayload?.(body, model, signal) ?? body
          },
        }
      : options,
  )
  let result = ""
  for await (const event of stream) {
    if (event.type === "error")
      throw Error(
        "模型请求失败 · " +
          model.api +
          (event.error.errorStatus ? " HTTP " + event.error.errorStatus : "，请检查服务地址与凭据"),
      )
    if (event.type === "text_delta" || event.type === "done")
      check(mapped, "模型接口没有接收多模态内容，请切换 API 格式")
    if (event.type === "text_delta") {
      req.delta?.(event.delta)
      result += event.delta
    }
    if (event.type === "done") {
      const text = event.message.content
        .filter((x) => x.type === "text")
        .map((x) => x.text)
        .join("")
      const calls = event.message.content.filter((x) => x.type === "toolCall")
      if (calls.length) tail.push(event.message)
      return { text: text || result, calls, state: { tail } }
    }
  }
  throw Error("模型连接提前结束")
}

export function compatibleStep(base: string, key: string): Handler<"model.step"> {
  return (req, { signal }) => {
    const id = req.model.slice(req.model.indexOf("/") + 1)
    const model = buildModel({
      id,
      name: id,
      api: "openai-completions",
      provider: "pi-bot-custom",
      baseUrl: base.replace(/\/+$/, ""),
      input: ["text", "image", "audio"],
      reasoning: false,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128000,
      maxTokens: 8192,
    })
    return nativeStep(model, req, { ...req.options, apiKey: key || "no-key", signal })
  }
}
