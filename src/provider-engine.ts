import type { CallResult, StepRequest, StepResult, Handler, Context } from "./sdk"
import type {
  Context as ProviderContext,
  KnownApi,
  Model as ChatModel,
  SimpleStreamOptions,
  StreamFunction,
} from "@earendil-works/pi-ai"
import { getBuiltinProviders, getBuiltinModels } from "@earendil-works/pi-ai/providers/all"
import { THINKING_LEVELS as STANDARD_EFFORTS } from "@earendil-works/pi-ai/providers/model-schema"
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript"
import { ollama } from "./ollama"
import additional from "./model-presets.json"
import { defineSettings, type InferSettings, type Message, type Values } from "./sdk"
import { check } from "./packages"
import { loopback } from "./proxy"
import { object } from "./settings"
import { discover, validateEndpoint } from "./discovery"
import { wireContent, nativeContent, chatResponseFormat } from "./model-content"

const engines = {
  "openai-completions": () => import("@earendil-works/pi-ai/api/openai-completions"),
  "openai-responses": () => import("@earendil-works/pi-ai/api/openai-responses"),
  "anthropic-messages": () => import("@earendil-works/pi-ai/api/anthropic-messages"),
  "google-generative-ai": () => import("@earendil-works/pi-ai/api/google-generative-ai"),
  "openai-codex-responses": () => import("@earendil-works/pi-ai/api/openai-codex-responses"),
  "azure-openai-responses": () => import("@earendil-works/pi-ai/api/azure-openai-responses"),
  "bedrock-converse-stream": () => import("@earendil-works/pi-ai/api/bedrock-converse-stream"),
  "google-vertex": () => import("@earendil-works/pi-ai/api/google-vertex"),
  "google-interactions": () => import("@earendil-works/pi-ai/api/google-interactions"),
  "mistral-conversations": () => import("@earendil-works/pi-ai/api/mistral-conversations"),
  "pi-messages": () => import("@earendil-works/pi-ai/api/pi-messages"),
} satisfies Record<KnownApi, unknown>
type Model = ChatModel<KnownApi | "ollama-chat">
export type Options = SimpleStreamOptions & {
  topP?: number
  topK?: number
  frequencyPenalty?: number
  presencePenalty?: number
  stopSequences?: string[]
}
export const formats = [...Object.keys(engines), "openrouter", "ollama-chat"]
const defaults: Record<string, string> = {
  ollama: "http://127.0.0.1:11434",
  "lm-studio": "http://127.0.0.1:1234/v1",
  siliconflow: "https://api.siliconflow.com/v1",
  "siliconflow-cn": "https://api.siliconflow.cn/v1",
  "singularityapi-dev": "https://api.singularityapi.dev/v1",
  "singularityapi-tech": "https://api.singularityapi.tech/v1",
}
const catalog = new Map<string, Model[]>(
  getBuiltinProviders().map((id) => [id, getBuiltinModels(id)]),
)
// Keep compatible endpoints from the previous catalog. The first route also covers
// newly discovered models. Other routes apply only to the listed model IDs.
for (const [provider, routes] of Object.entries(additional)) {
  if (catalog.has(provider)) continue
  catalog.set(
    provider,
    routes.flatMap(({ api, baseUrl, models }) => {
      check(Object.hasOwn(engines, api) || api === "ollama-chat", "无效预设协议")
      validateEndpoint(baseUrl)
      return models.map((id): Model => ({
        id,
        name: id,
        provider,
        api: api as Model["api"],
        baseUrl,
        input: ["text", "image"],
        reasoning: false,
        contextWindow: 128000,
        maxTokens: 8192,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      }))
    }),
  )
}
function chatModels(id: string) {
  return catalog.get(id) ?? []
}
export const presets: Record<string, Values> = {
  custom: { provider: "", api: "openai-completions", base: "", models: [""], key: "" },
}
for (const id of [...new Set([...catalog.keys(), ...Object.keys(defaults)])].sort()) {
  const first = chatModels(id)[0]
  presets[id] = {
    provider: id,
    api: first ? "auto" : id === "ollama" ? "ollama-chat" : "openai-completions",
    models: [first?.id ?? ""],
    base: defaults[id] ?? "",
    key: "",
  }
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
export type Profile = InferSettings<typeof providerSettings>["providers"][number]
function resolveModel(p: Profile, id: string): Model {
  const known = chatModels(p.preset).find((m) => m.id === id)
  const fallback = chatModels(p.preset)[0]
  const format = p.api === "auto" ? (known?.api ?? fallback?.api) : p.api
  const api = format === "openrouter" ? "openai-completions" : format
  check(api && (api === "ollama-chat" || Object.hasOwn(engines, api)), "请指定支持的 API 格式")
  const baseUrl = p.base.trim().replace(/\/+$/, "") || known?.baseUrl || fallback?.baseUrl || ""
  if (p.base) validateEndpoint(baseUrl)
  if (
    !known &&
    !["azure-openai-responses", "bedrock-converse-stream", "google-vertex"].includes(api)
  )
    check(baseUrl, "请填写 Base URL")
  const { contextWindow, maxTokens } = p.limits
  if (known && known.api === api)
    return { ...known, baseUrl, ...(p.advanced ? { contextWindow, maxTokens } : {}) }
  return {
    id,
    name: id,
    api: api as Model["api"],
    provider: p.preset === "custom" ? "pi-bot-custom" : p.preset,
    baseUrl,
    input: ["text", "image"],
    reasoning: false,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow,
    maxTokens,
  }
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
  const history: ProviderContext = { systemPrompt: "", messages: [] }
  const positions = [0]
  for (const message of messages) {
    for (const round of message.toolRounds ?? []) {
      history.messages.push(assistant(model, round.text, round.results))
      appendResults(history.messages, round.results)
    }
    const { role, content } = message
    const timestamp = Date.now()
    if (role === "system")
      history.systemPrompt = [history.systemPrompt, content].filter(Boolean).join("\n\n")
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
      ...results.map(({ call }) => ({
        type: "toolCall" as const,
        ...call,
        arguments: call.arguments as import("@earendil-works/pi-ai").ToolCall["arguments"],
      })),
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

export type Query = { preset: string; base: string; api: string; key: string }
export function queryModels(
  { preset, base, api, key }: Query,
  signal: AbortSignal,
  request = fetch,
) {
  return discover(preset, base, api, key, chatModels(preset), signal, request)
}
function transport(model: Model, ctx: Context): Options {
  const url = ctx.proxyUrl
  if (!url) return {}
  // The Codex adapter otherwise tries a direct WebSocket before HTTP.
  if (model.api === "openai-codex-responses") return { fetch: ctx.fetch, transport: "sse" }
  if (model.api !== "bedrock-converse-stream") return { fetch: ctx.fetch }

  // Bedrock uses its own HTTP handler and reads proxy variables from per-call options.
  check(model.baseUrl && process.versions.node, "Bedrock 代理需要明确的服务地址和 Node 兼容接口")
  if (loopback(new URL(model.baseUrl).hostname)) {
    const proxy = ctx.settings.get("$app").values.proxy
    if (object(proxy) && proxy.bypassLocal) return { env: { NO_PROXY: "*" } }
  }
  check(url.startsWith("http:"), "Amazon Bedrock 仅支持 HTTP 代理")
  // An empty string would make pi-ai inherit NO_PROXY from the process.
  return { env: { HTTP_PROXY: url, HTTPS_PROXY: url, NO_PROXY: " " } }
}

export function prepare(p: Profile, ctx: Context): Handler<"model.step"> {
  const l = p.limits
  const models = new Map(p.models.map((id) => [id, resolveModel(p, id)]))
  const step: Handler<"model.step"> = async (req, { signal }) => {
    const model = models.get(req.model.slice(p.provider.length + 1))!
    const sampling = p.advanced && l.sampling
    return nativeStep(model, req, {
      ...(p.advanced
        ? {
            maxTokens: l.maxTokens,
            maxRetries: l.attempts - 1,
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
      ...transport(model, ctx),
      signal: p.advanced
        ? AbortSignal.any([signal, AbortSignal.timeout(Math.ceil(l.timeout * 1000))])
        : signal,
      apiKey:
        p.key ||
        (p.base ? "no-key" : process.env[p.preset.toUpperCase().replaceAll("-", "_") + "_API_KEY"]),
    })
  }

  return step
}
export async function nativeStep(
  model: Model,
  req: StepRequest,
  options: Options,
): Promise<StepResult> {
  for (const msg of req.messages)
    for (const part of msg.segments ?? []) {
      if (part.type === "image" || (part.type === "sticker" && part.src))
        check(model.input.includes("image"), model.id + " 未声明支持图片输入")
    }
  const format =
    model.api === "openai-completions"
      ? chatResponseFormat(req.options?.response_format)
      : undefined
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
  if (model.api === "ollama-chat") return ollama(model, history, req, options)
  const { streamSimple } = await engines[model.api]()
  const samplingParams = {
    top_p: options.topP,
    top_k: options.topK,
    frequency_penalty: options.frequencyPenalty,
    presence_penalty: options.presencePenalty,
    stop: options.stopSequences,
    ...options.samplingParams,
  }
  options = {
    ...options,
    samplingParams: Object.fromEntries(
      Object.entries(samplingParams).filter(([, v]) => v !== undefined),
    ),
  }
  let mapped = !wire
  const stream = (streamSimple as StreamFunction<KnownApi, SimpleStreamOptions>)(
    model as ChatModel<KnownApi>,
    normalizeContext(history),
    wire || format
      ? {
          ...options,
          onPayload: (payload, model) => {
            const body = wire ? wire(payload) : payload
            if (format) {
              check(object(body), "无法设置 response_format")
              body.response_format = format
            }
            mapped = true
            return options?.onPayload?.(body, model) ?? body
          },
        }
      : options,
  )
  let result = ""
  for await (const event of stream) {
    if (event.type === "error")
      throw Error("模型请求失败 · " + model.api + "，请检查服务地址与凭据")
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

export function compatibleStep(
  base: string,
  key: string,
  ctx?: Pick<Context, "fetch">,
): Handler<"model.step"> {
  return (req, { signal }) => {
    const id = req.model.slice(req.model.indexOf("/") + 1)
    const model: Model = {
      id,
      name: id,
      api: "openai-completions",
      provider: "pi-bot-custom",
      baseUrl: base.replace(/\/+$/, ""),
      input: ["text", "image"],
      reasoning: false,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128000,
      maxTokens: 8192,
    }
    return nativeStep(model, req, {
      ...req.options,
      fetch: ctx?.fetch,
      apiKey: key || "no-key",
      signal,
    })
  }
}
