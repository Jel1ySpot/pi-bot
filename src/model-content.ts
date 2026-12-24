import { describe, hasMedia, type MediaSegment, type Message, type Segment } from "./sdk"
import { check } from "./packages"
import { object } from "./settings"

/** Only the Chat Completions protocol accepts this top-level field. */
export function chatResponseFormat(value: unknown) {
  if (value === undefined) return
  check(
    object(value) && typeof value.type === "string" && value.type.trim(),
    "无效的 response_format",
  )
  return value
}

type Format = "chat" | "responses" | "anthropic" | "gemini"
const formats = new Map<string, Format>([
  ["openai-completions", "chat"],
  ["openai-responses", "responses"],
  ["azure-openai-responses", "responses"],
  ["anthropic-messages", "anthropic"],
  ["google-generative-ai", "gemini"],
  ["google-vertex", "gemini"],
])
const mimeTypes: Record<string, string> = {
  pdf: "application/pdf",
  txt: "text/plain",
  md: "text/markdown",
  json: "application/json",
  csv: "text/csv",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  mp4: "video/mp4",
  webm: "video/webm",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
}
function resource(part: MediaSegment) {
  const src = part.src
  check(src, "附件未解析")
  const inline = src.startsWith("data:")
  const ext =
    ((part.type !== "sticker" && part.name) || (!inline ? new URL(src).pathname : ""))
      .split(".")
      .pop()
      ?.toLowerCase() ?? ""
  const declared = inline ? src.slice(5, src.indexOf(";")).toLowerCase() : ""
  const mime =
    declared && declared !== "application/octet-stream"
      ? declared
      : Object.hasOwn(mimeTypes, ext)
        ? mimeTypes[ext]!
        : declared
  return {
    src,
    inline,
    mime,
    data: inline ? src.slice(src.indexOf(",") + 1) : "",
    filename: part.name || (mime === "application/pdf" ? "document.pdf" : "attachment"),
  }
}
function textFile(p: ReturnType<typeof resource>) {
  if (
    !p.inline ||
    !(p.mime.startsWith("text/") || ["application/json", "application/xml"].includes(p.mime))
  )
    return
  check(Buffer.byteLength(p.data, "base64") <= 256 * 1024, "纯文本附件超过 256 KiB，请拆分后发送")
  try {
    const body = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(p.data, "base64"))
    if (!body.includes("\0")) return "[" + p.filename + "]\n" + body
  } catch {}
  throw Error("文本附件需要使用 UTF-8 编码")
}
function block(format: Format, part: Segment): Record<string, unknown> {
  const text = (value: string) =>
    format === "gemini"
      ? { text: value }
      : { type: format === "responses" ? "input_text" : "text", text: value }
  if (!hasMedia(part)) return text(describe(part))
  const p = resource(part)
  const { src, data, mime, inline, filename } = p
  if (format === "gemini") {
    check(mime, "Gemini 需要媒体类型，请提供文件名或内嵌数据")
    return inline
      ? { inlineData: { mimeType: mime, data } }
      : { fileData: { mimeType: mime, fileUri: src } }
  }
  if (part.type === "image" || part.type === "sticker") {
    if (format === "chat") return { type: "image_url", image_url: { url: src } }
    if (format === "responses") return { type: "input_image", image_url: src, detail: "auto" }
    return {
      type: "image",
      source: inline ? { type: "base64", media_type: mime, data } : { type: "url", url: src },
    }
  }
  if (part.type === "audio" && format === "chat") {
    check(inline, "Chat Completions 语音需要内嵌 MP3 或 WAV，当前只有远程链接")
    const codec = (
      {
        "audio/mp3": "mp3",
        "audio/mpeg": "mp3",
        "audio/wav": "wav",
        "audio/x-wav": "wav",
        "audio/wave": "wav",
      } as Record<string, string>
    )[mime]
    check(codec, "Chat Completions 语音仅支持 MP3 或 WAV，请转换格式")
    return { type: "input_audio", input_audio: { data, format: codec } }
  }
  if (part.type === "file") {
    const bytes = "data:" + (mime || "application/octet-stream") + ";base64," + data
    if (format === "responses")
      return inline
        ? { type: "input_file", filename, file_data: bytes }
        : { type: "input_file", file_url: src }
    if (mime === "application/pdf") {
      if (format === "anthropic")
        return {
          type: "document",
          source: inline ? { type: "base64", media_type: mime, data } : { type: "url", url: src },
        }
      check(inline, "Chat Completions 需要内嵌 PDF 文件")
      return { type: "file", file: { filename, file_data: bytes } }
    }
    const content = textFile(p)
    if (content !== undefined) return text(content)
  }
  throw Error("所选接口不支持该输入：" + part.type + " " + mime)
}
export function chatPayload(messages: Message[]) {
  return messages.flatMap(({ role, content, segments, toolRounds }) => [
    ...(toolRounds ?? []).flatMap((round) => [
      {
        role: "assistant",
        content: round.text,
        tool_calls: round.results.map(({ call }) => ({
          type: "function",
          id: call.id,
          function: { name: call.name, arguments: JSON.stringify(call.arguments) },
        })),
      },
      ...round.results.map((r) => ({ role: "tool", tool_call_id: r.call.id, content: r.text })),
    ]),
    { role, content: segments?.some(hasMedia) ? segments.map((p) => block("chat", p)) : content },
  ])
}

/** Keep SDK routing, tool-call history and streaming. Only replace the matching original user content. */
export function wireContent(api: string, messages: Message[]) {
  const format = formats.get(api)
  if (!format) return
  const users = messages.filter((m) => m.role === "user")
  const parts = users.map((m) =>
    m.segments?.some(hasMedia) ? m.segments.map((p) => block(format, p)) : null,
  )
  if (!parts.some(Boolean)) return
  return (payload: unknown) => {
    const list = (payload as Record<string, unknown>)[
      format === "gemini" ? "contents" : format === "responses" ? "input" : "messages"
    ]
    check(Array.isArray(list), "无法映射多模态请求")
    const rows = list.filter((r) => r?.role === "user")
    const key = format === "gemini" ? "parts" : "content"
    for (const [i, content] of parts.entries()) {
      if (!content) continue
      const row = rows[i]
      const prev = row?.[key]
      if (prev === content) continue
      const summary = Array.isArray(prev) ? prev.map((p) => p.text ?? "").join("") : prev
      check(
        typeof summary === "string" && summary.trim() === users[i]!.content.trim(),
        "模型接口改变了用户消息顺序，无法匹配附件",
      )
      row[key] = content
    }
    return payload
  }
}
export function nativeContent(message: Message, inputs: readonly string[]) {
  if (!message.segments?.some(hasMedia)) return message.content
  return message.segments.map((p) => {
    if (!hasMedia(p)) return { type: "text" as const, text: describe(p) }
    const r = resource(p)
    if (p.type === "file") {
      const text = textFile(r)
      if (text !== undefined) return { type: "text" as const, text }
    }
    check(
      (p.type === "image" || p.type === "sticker") && inputs.includes("image") && r.inline,
      "模型接口不支持此附件或需要内嵌数据：" + p.type,
    )
    return { type: "image" as const, data: r.data, mimeType: r.mime }
  })
}
