import { setTimeout as sleep } from "node:timers/promises"
import { agent } from "./agent"
import { chatPayload, chatResponseFormat } from "./model-content"
import { hasMedia } from "./segments"
import { inbox } from "./inbox"
import { consumer } from "./consumer"
import { skills } from "./skills"
import { mcp } from "./mcp"
import type { Builtin } from "./runtime"
import { modelService, compatibleStep } from "./providers"
import type { Handler } from "./sdk"
import { check } from "./packages"

export async function completions(res: Response, delta?: (text: string) => void) {
  check(res.ok && res.body, "模型服务返回 HTTP " + res.status)
  if (res.headers.get("content-type")?.includes("application/json")) {
    const data: any = await res.json()
    const text = data.choices?.[0]?.message?.content
    check(typeof text === "string" && text.length, "模型服务没有返回文本")
    return text
  }
  let pending = "",
    result = "",
    finished = false
  const decoder = new TextDecoder()
  for await (const bytes of res.body) {
    pending += decoder.decode(bytes, { stream: true })
    check(pending.length < 4_000_000, "模型响应过大")
    const lines = pending.split("\n")
    pending = lines.pop()!
    for (const line of lines) {
      if (!line.startsWith("data:")) continue
      const raw = line.slice(5).trim()
      if (!raw) continue
      if (raw === "[DONE]") {
        finished = true
        break
      }
      const data = JSON.parse(raw)
      check(!data.error, "模型服务报告错误")
      const choice = data.choices?.[0]
      if (choice?.finish_reason) finished = true
      const text = choice?.delta?.content
      if (typeof text === "string") {
        result += text
        delta?.(text)
      }
    }
    if (finished) break
  }
  check(finished && result, "模型输出为空或连接中断")
  return result
}
const echo: Handler<"model.generate"> = async ({ messages, delta }, { signal }) => {
  check(!messages.some((m) => m.segments?.some(hasMedia)), "本地回声仅支持文字，请切换到多模态模型")
  const result =
    "**本地回声** · 收到你的消息\n\n" +
    (messages.at(-1)?.content ?? "") +
    "\n\n---\n这是离线测试模型。打开「模型」配置服务，即可开始 AI 对话。"
  for (const part of result.match(/.{1,4}/gsu) ?? []) {
    signal.throwIfAborted()
    await sleep(30)
    delta?.(part)
  }
  return result
}
const info = { api: 1 as const, version: "1.0.0", files: {} }
export const builtins: Builtin[] = [
  inbox,
  {
    manifest: {
      ...info,
      id: "chat",
      name: "Chat",
      description: "把聊天历史交给选中的模型，流式返回回复。",
    },
    enabled: true,
    plugin: {
      setup(c) {
        const run = consumer(c)
        c.handle("chat.send", (req, { signal }) => run(req, signal))
      },
    },
  },
  {
    manifest: {
      ...info,
      id: "local",
      modelProvider: "single",
      name: "Local Echo",
      description: "无需密钥即可测试消息、流式输出和插件。不会调用 AI。",
    },
    enabled: true,
    plugin: {
      setup(c) {
        c.provider("local", ["echo"], echo)
      },
    },
  },
  {
    manifest: {
      ...info,
      id: "openai",
      modelProvider: "single",
      name: "OpenAI 兼容服务",
      description: "连接支持 Chat Completions 的云端服务或本地模型。",
      settings: {
        provider: { label: "提供方 ID", default: "openai", required: true },
        base: { label: "接口地址（含 /v1）", default: "https://api.openai.com/v1", required: true },
        key: { label: "API Key（本地服务可留空）", secret: true, bind: ["base"] },
        models: { label: "模型名称（用英文逗号分隔）", required: true },
      },
    },
    enabled: false,
    plugin: {
      setup(c) {
        const { provider, base, key, models } = c.config
        const url = new URL(base!.replace(/\/+$/, "") + "/chat/completions")
        check(
          !url.username &&
            !url.password &&
            !url.search &&
            !url.hash &&
            (url.protocol === "https:" ||
              (url.protocol === "http:" &&
                ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname))),
          "仅允许 HTTPS 或本机 HTTP 接口",
        )
        c.provider(
          provider!,
          models!.split(",").map((m) => m.trim()),
          async ({ model, messages, options, delta }, { signal }) => {
            const res = await c.fetch(url, {
              method: "POST",
              signal,
              redirect: "error",
              headers: {
                "Content-Type": "application/json",
                ...(key ? { Authorization: "Bearer " + key } : {}),
              },
              body: JSON.stringify({
                ...options,
                response_format: chatResponseFormat(options?.response_format),
                model: model.slice(provider!.length + 1),
                messages: chatPayload(messages),
                stream: true,
              }),
            })
            return completions(res, delta)
          },
          compatibleStep(base!, key ?? "", c),
        )
      },
    },
  },
  modelService,
  agent,
  skills,
  mcp,
]
