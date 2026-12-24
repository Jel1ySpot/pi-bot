/** Transport-neutral, JSON-serializable message content in display order. */
export type MediaKind = "image" | "audio" | "video" | "file"
type MediaFields = {
  /** HTTPS or base64 data URL. A platform-only resource can instead carry a ref. */
  src?: string
  ref?: string
  name?: string
  size?: number
  options?: Record<string, string>
}
export type StickerSegment = MediaFields & { type: "sticker"; id?: string }
export type MediaSegment = (MediaFields & { type: MediaKind }) | StickerSegment
export type CustomSegment = {
  type: "custom"
  kind: string
  name?: string
  data: Record<string, string>
  expandable?: boolean
}
export type SegmentForm = {
  kind: string
  name: string
  fields?: Record<
    string,
    {
      label: string
      options?: string[]
      multiline?: boolean
      required?: boolean
      placeholder?: string
    }
  >
}
export type ExpandedMessage = { author: string; text: string; segments?: Segment[] }
export type Face = { id: string; name?: string; emoji?: string }
export type Sticker = { id: string; name?: string }
export type Member = { id: string; name?: string }
export type Segment =
  | CustomSegment
  | { type: "text"; text: string }
  | ({ type: "at" } & Member)
  | ({ type: "face" } & Face)
  | MediaSegment
export type RichMessage = { text: string; segments: Segment[] }
export const mediaLimit = 8 * 1024 * 1024
export const isMedia = (s: Segment): s is MediaSegment =>
  s.type === "image" ||
  s.type === "audio" ||
  s.type === "video" ||
  s.type === "file" ||
  s.type === "sticker"
/** ID-only stickers have a text fallback and require no media resolution. */
export const hasMedia = (s: Segment): s is MediaSegment & ({ src: string } | { ref: string }) =>
  isMedia(s) && (!!s.src || !!s.ref)
export function describe(s: Segment): string {
  switch (s.type) {
    case "custom":
      return (
        "[" + (s.name || s.kind) + (s.data.title ? " · " + s.data.title.slice(0, 60) : "") + "]"
      )
    case "text":
      return s.text
    case "at":
      return "@" + (s.id === "all" ? "全体成员" : s.name || s.id)
    case "face":
      return "[" + (s.name || "表情 " + s.id) + "]"
    case "sticker":
      return s.name || s.id ? "[贴纸 " + (s.name || s.id) + "]" : "[贴纸]"
    case "file":
      return "[文件" + (s.name ? " " + s.name : "") + "]"
    case "audio":
      return "[语音]"
    case "image":
      return "[图片]"
    case "video":
      return "[视频]"
  }
}
function str(value: unknown, limit: number, required = false): string | undefined {
  if (value === undefined && !required) return
  if (typeof value !== "string" || !value || value.length > limit || /[\0-\x1f\x7f]/.test(value))
    throw Error("消息段属性无效")
  return value
}
export function mediaSource(src: unknown, kind: MediaSegment["type"]): string {
  if (kind === "sticker") kind = "image"
  if (typeof src !== "string") throw Error("缺少媒体数据")
  if (src.startsWith("https://") && src.length <= 8192) {
    const url = new URL(src)
    if (!url.username && !url.password && url.hostname) return url.href
  }
  if (src.startsWith("data:") && src.length <= Math.ceil(mediaLimit / 3) * 4 + 128) {
    const comma = src.indexOf(",")
    const mime = src
      .slice(5, comma)
      .match(/^([a-z]+\/[a-z0-9.+_-]+);base64$/i)?.[1]
      ?.toLowerCase()
    const body = src.slice(comma + 1)
    if (
      mime &&
      (kind === "file" || mime.startsWith(kind + "/")) &&
      mime !== "image/svg+xml" &&
      body.length % 4 === 0 &&
      /^[A-Za-z0-9+/]+={0,2}$/.test(body)
    )
      return src
  }
  throw Error("媒体必须使用 HTTPS 或有效的 Base64 Data URL")
}
function attributes(data: unknown) {
  if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).length > 32)
    throw Error("消息段属性无效")
  const result: Record<string, string> = {}
  for (const [k, v] of Object.entries(data)) {
    if (
      !/^[a-z][\w.-]{0,63}$/i.test(k) ||
      Object.hasOwn(Object.prototype, k) ||
      typeof v !== "string" ||
      v.includes("\0")
    )
      throw Error("消息段属性无效")
    result[k] = v
  }
  return result
}
function checked(values: unknown): Segment[] {
  if (!Array.isArray(values) || !values.length || values.length > 128)
    throw Error("消息需要 1 至 128 个消息段")
  let bytes = 0,
    metadata = 0,
    count = 0
  return values.map((s): Segment => {
    if (!s || typeof s !== "object") throw Error("消息段无效")
    const type = s.type
    if (type === "text") {
      if (typeof s.text !== "string" || !s.text || s.text.length > 16000 || s.text.includes("\0"))
        throw Error("文本段无效")
      return { type, text: s.text }
    }
    const name = str(s.name, 255)
    const attrs = (data: unknown) => {
      const clean = attributes(data)
      metadata += JSON.stringify(clean).length
      if (metadata > 65536) throw Error("扩展消息段数据过大")
      return clean
    }
    if (type === "custom") {
      const kind = str(s.kind, 100, true)!
      if (!/^[a-z][\w-]*:[\w.-]+$/i.test(kind)) throw Error("扩展消息段需要命名空间")
      return { type, kind, name, data: attrs(s.data), expandable: s.expandable === true }
    }
    if (type === "at" || type === "face") {
      const id = str(s.id, 128, true)!
      if (!id.trim()) throw Error("无效的消息段 ID")
      return type === "face" ? { type, id, name, emoji: str(s.emoji, 32) } : { type, id, name }
    }
    if (!isMedia(s)) throw Error("未知的消息段类型")
    const id = s.type === "sticker" ? str(s.id, 128) : undefined
    if (id && !id.trim()) throw Error("无效的消息段 ID")
    const ref = str(s.ref, 2048)
    const src = s.src === undefined ? undefined : mediaSource(s.src, s.type)
    if (s.type === "sticker" && id && !src && !ref) return { type: "sticker", id, name }
    if (!src && !ref) throw Error("缺少媒体来源")
    let size = s.size
    if (src?.startsWith("data:")) {
      size =
        ((src.length - src.indexOf(",") - 1) * 3) / 4 -
        (src.endsWith("==") ? 2 : src.endsWith("=") ? 1 : 0)
      bytes += size
    }
    if (size !== undefined && (!Number.isSafeInteger(size) || size < 0))
      throw Error("无效的文件大小")
    if (++count > 12 || bytes > mediaLimit)
      throw Error("每条消息最多 12 个附件，内嵌数据合计不超过 8 MiB")
    const media = { src, ref, name, size, options: s.options ? attrs(s.options) : undefined }
    return s.type === "sticker" ? { type: s.type, id, ...media } : { type: s.type, ...media }
  })
}
export function message(values: readonly Segment[]): RichMessage {
  const segments = checked(values)
  const text = segments.map(describe).join("")
  if (!text.trim() || text.length > 16000) throw Error("消息为空或过长")
  return { segments, text }
}
export const h = {
  custom: (kind: string, data: Record<string, string> = {}, name?: string): CustomSegment => ({
    type: "custom",
    kind,
    data,
    name,
  }),
  text: (text: string): Segment => ({ type: "text", text }),
  at: (id: string, name?: string): Segment => ({ type: "at", id, name }),
  face: (id: string, name?: string, emoji?: string): Segment => ({ type: "face", id, name, emoji }),
  sticker: (id: string | undefined, name?: string, src?: string): StickerSegment => {
    if (src === undefined && id && /^(?:https:\/\/|data:)/.test(id))
      return { type: "sticker", name, src: id }
    return src === undefined ? { type: "sticker", id, name } : { type: "sticker", id, name, src }
  },
  image: (src: string, name?: string): MediaSegment => ({ type: "image", src, name }),
  audio: (src: string, name?: string): MediaSegment => ({ type: "audio", src, name }),
  video: (src: string, name?: string): MediaSegment => ({ type: "video", src, name }),
  file: (src: string, name: string): MediaSegment => ({ type: "file", src, name }),
  message,
}
