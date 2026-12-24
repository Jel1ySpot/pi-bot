import {
  hasMedia,
  isMedia,
  mediaLimit,
  message as richMessage,
  type Context,
  type Message,
} from "./sdk"
import { check } from "./packages"
import { usage } from "./checkpoint"

/** Never put the adapter event, channel, resource IDs or platform-specific flags in model input. */
export async function resolveMessage(
  m: Message,
  request: Context["request"],
  signal: AbortSignal,
): Promise<Message> {
  signal.throwIfAborted()
  if (!m.segments) return { role: m.role, content: m.content }
  check(m.role === "user", "只有用户消息支持多模态输入")
  const parts = richMessage(m.segments).segments
  let total = 0
  for (const part of parts) {
    if (!hasMedia(part)) continue
    if (part.ref && m.source && !part.src?.startsWith("data:")) {
      const { bot, channel, thread } = m.source
      check(typeof bot === "string" && typeof channel === "string", "无效的附件来源")
      part.src = await request("bot.media", { bot, channel, thread, part }, signal)
      signal.throwIfAborted()
    }
    check(part.src, "附件缺少数据，请直接传入收到的消息，以便适配器解析资源引用")
    if (part.src.startsWith("data:")) {
      total += Buffer.byteLength(part.src.slice(part.src.indexOf(",") + 1), "base64")
      check(total <= mediaLimit, "每条消息的内嵌数据合计不超过 8 MiB")
    }
    delete part.ref
    delete part.options
  }
  const { text, segments } = richMessage(parts)
  return { role: "user", content: text, segments }
}

/** Apply the same validation after middleware and before handing the request to providers or tools. */
export async function modelMessages(
  messages: Message[],
  request: Context["request"],
  signal: AbortSignal,
) {
  let bytes = 0
  const result: Message[] = []
  for (const m of messages) {
    const resolved = await resolveMessage(m, request, signal)
    if (m.toolRounds) {
      check(m.role !== "system" && Array.isArray(m.toolRounds), "工具记录格式无效")
      usage(m.toolRounds)
      resolved.toolRounds = structuredClone(m.toolRounds)
    }
    for (const p of resolved.segments ?? []) if (isMedia(p)) bytes += p.src?.length ?? 0
    check(bytes <= 32 * 1024 * 1024, "上下文中的附件过多，请缩短历史或开启新会话")
    result.push(resolved)
  }
  return result
}
