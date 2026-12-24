import { useState, useEffect, useRef } from "react"
import {
  ImagePlus,
  Paperclip,
  Video,
  AtSign,
  Smile,
  Sticker,
  AudioLines,
  Mic,
  Square,
  Shapes,
  X,
  Download,
  FileText,
  Play,
} from "lucide-react"
import {
  h,
  isMedia,
  describe,
  mediaLimit,
  mediaSource,
  type BotStatus,
  type Address,
  type Member,
  type Face,
  type MediaSegment,
  type MediaKind,
  type Segment,
  type ExpandedMessage,
} from "../src/sdk"
import type { Line } from "../src/inbox"
type Call = <T>(name: string, body?: unknown) => Promise<T>
type Part = Segment & { inline?: boolean }
export type Draft = { text: string; parts: Segment[] }
// Minimal Linux installations may render every emoji as the same missing-glyph box.
const hasEmoji = (() => {
  const canvas = document.createElement("canvas")
  canvas.width = canvas.height = 32
  const context = canvas.getContext("2d")
  if (!context) return false
  context.font = '22px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif'
  const draw = (value: string) => {
    context.clearRect(0, 0, 32, 32)
    context.fillText(value, 1, 24)
    return canvas.toDataURL()
  }
  return draw("😮") !== draw("😍")
})()
function Attachment({
  part,
  load,
}: {
  part: MediaSegment & { inline?: boolean }
  load?: () => Promise<string>
}) {
  const [source, set] = useState(part.src?.startsWith("data:") ? part.src : "")
  const [error, fail] = useState("")
  const [busy, lock] = useState(false)
  const root = useRef<HTMLSpanElement>(null)
  const name = part.name || describe(part)
  async function request() {
    if (busy) return
    lock(true)
    fail("")
    try {
      const src = load ? await load() : part.src
      set(mediaSource(src, part.type))
    } catch (e) {
      fail(String(e))
    } finally {
      lock(false)
    }
  }
  useEffect(() => {
    if (!part.inline || !root.current || part.type === "file" || part.options?.flash === "1") return
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((item) => item.isIntersecting)) {
        observer.disconnect()
        void request()
      }
    })
    observer.observe(root.current)
    return () => observer.disconnect()
  }, [])
  const broken = () => fail("无法预览，可尝试下载原文件")
  const file = source.startsWith("data:")
    ? "data:application/octet-stream;base64," + source.slice(source.indexOf(",") + 1)
    : source
  return (
    <span className="ibMedia" ref={root}>
      {!source && (
        <button
          disabled={busy}
          title={part.inline ? "加载本地附件" : "点击后从平台加载媒体"}
          onClick={request}
        >
          {part.type === "file" ? <FileText /> : <Play />}
          {busy ? "加载中…" : part.options?.flash === "1" ? "查看闪照" : name}
          {part.size ? <small>{Math.ceil(part.size / 1024)} KB</small> : null}
        </button>
      )}
      {source && !error && (part.type === "image" || part.type === "sticker") && (
        <a href={file} download={name} target="_blank" rel="noreferrer">
          <img
            className={part.type === "sticker" ? "ibSticker" : undefined}
            src={source}
            alt={name}
            referrerPolicy="no-referrer"
            onError={broken}
          />
        </a>
      )}
      {source && !error && part.type === "audio" && (
        <audio controls preload="metadata" src={source} onError={broken} />
      )}
      {source && !error && part.type === "video" && (
        <video controls preload="metadata" src={source} onError={broken} />
      )}
      {source && (part.type === "file" || error) && (
        <a href={file} download={name} target="_blank" rel="noreferrer">
          <Download size={15} /> {name}
        </a>
      )}
      {error && <small>{error}</small>}
    </span>
  )
}
function Extra({
  part,
  expand,
}: {
  part: Extract<Part, { type: "custom" }>
  expand?: () => Promise<ExpandedMessage[]>
}) {
  const [items, show] = useState<ExpandedMessage[]>()
  const [error, fail] = useState("")
  const values = Object.entries(part.data)
  if (!values.length) return <strong>{describe(part)}</strong>
  return (
    <details
      className="ibCard"
      onToggle={(e) => {
        if (e.currentTarget.open && part.expandable && expand && !items)
          expand()
            .then(show)
            .catch((e) => fail(String(e)))
      }}
    >
      <summary>{describe(part)}</summary>
      {part.expandable && expand
        ? error ||
          items?.map((row, i) => (
            <div key={i}>
              <small>{row.author}</small>
              <div>{row.segments?.map((p, j) => <Piece key={j} part={p} />) ?? row.text}</div>
            </div>
          )) ||
          "加载中…"
        : values.map(([k, v]) => (
            <div key={k}>
              <small>{k} </small>
              {/^(url|audio|image)$/.test(k) && /^https?:\/\//.test(v) ? (
                <a href={v} target="_blank" rel="noreferrer">
                  {v}
                </a>
              ) : (
                v
              )}
            </div>
          ))}
    </details>
  )
}
export function Piece({
  part,
  load,
  expand,
}: {
  part: Part
  load?: () => Promise<string>
  expand?: () => Promise<ExpandedMessage[]>
}) {
  if (part.type === "sticker" && !part.inline && !part.src && !part.ref)
    return (
      <span className="ibFace" title={part.id}>
        {describe(part)}
      </span>
    )
  if (isMedia(part)) return <Attachment part={part} load={load} />
  if (part.type === "custom") return <Extra part={part} expand={expand} />
  if (part.type === "at")
    return (
      <span className="ibMention" title={part.id}>
        {describe(part)}
      </span>
    )
  if (part.type === "face")
    return (
      <span className="ibFace" title={describe(part)}>
        {(hasEmoji && part.emoji) || describe(part)}
      </span>
    )
  return <>{part.text}</>
}
export function Content({ row, call, address }: { row: Line; call: Call; address: Address }) {
  return (
    <>
      {row.segments?.map((part, position) => {
        const payload = { ...address, seq: row.seq, position }
        return (
          <Piece
            part={part}
            key={position}
            load={() => call("media", payload)}
            expand={() => call("expand", payload)}
          />
        )
      }) ?? row.text}
    </>
  )
}
const pickers = [
  ["image", "图片", ImagePlus],
  ["audio", "语音", AudioLines],
  ["video", "视频", Video],
  ["file", "文件", Paperclip],
] as const
function read(file: File, type: MediaKind): Promise<MediaSegment> {
  if (!file.size || file.size > mediaLimit) throw Error("附件不能为空或超过 8 MiB")
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(Error("无法读取文件"))
    reader.onload = () => {
      const mime = (file.type || "application/octet-stream").split(";")[0]
      const base64 = String(reader.result).split(",")[1]
      resolve({ type, name: file.name, src: "data:" + mime + ";base64," + base64, size: file.size })
    }
    reader.readAsDataURL(file)
  })
}
export function Tools({
  status,
  loadMembers,
  encodeRecording,
  draft,
  edit,
  disabled,
  fail,
  editor,
  working,
}: {
  status?: BotStatus
  loadMembers?: () => Promise<Member[]>
  encodeRecording?: (recording: File) => Promise<File>
  draft: Draft
  edit: (draft: Draft) => void
  disabled: boolean
  fail: (value: string) => void
  editor: React.RefObject<HTMLTextAreaElement | null>
  working: (active: boolean) => void
}) {
  const [menu, open] = useState("")
  const [members, list] = useState<Member[]>([])
  const [query, search] = useState("")
  const [formId, select] = useState("")
  const [recording, record] = useState(false)
  const recorder = useRef<MediaRecorder | null>(null)
  const alive = useRef(true)
  const supports = (type: Segment["type"]) => status?.segments?.includes(type)
  const choices: Face[] | undefined = menu === "sticker" ? status?.stickers : status?.faces
  const forms = status?.forms ?? []
  const schema = forms.find((f) => f.kind === formId) ?? forms[0]
  const { parts, text } = draft
  function append(...items: Segment[]) {
    try {
      const next = h.message([...parts, ...(text ? [h.text(text)] : []), ...items]).segments
      if (next.length > 1 && next.some((p) => status?.standalone?.includes(p.type)))
        throw Error("该附件需要单独发送，请先清空其他内容")
      edit({ text: "", parts: next })
      open("")
      fail("")
      requestAnimationFrame(() => editor.current?.focus())
    } catch (e) {
      fail(String(e))
    }
  }
  async function upload(file: File, type: MediaSegment["type"], recorded = false) {
    working(true)
    try {
      if (recorded && encodeRecording) file = await encodeRecording(file)
      const part = await read(file, type === "sticker" ? "image" : type)
      if (alive.current)
        append(
          type === "sticker" ? h.sticker(query.trim() || undefined, file.name, part.src) : part,
        )
    } catch (e) {
      if (alive.current) fail(String(e))
    } finally {
      if (alive.current) working(false)
    }
  }
  useEffect(() => {
    const input = editor.current
    function paste(e: ClipboardEvent) {
      const file = e.clipboardData?.files[0]
      if (!disabled && file?.type.startsWith("image/") && supports("image")) {
        e.preventDefault()
        void upload(file, "image")
      }
    }
    input?.addEventListener("paste", paste)
    return () => input?.removeEventListener("paste", paste)
  })
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      recorder.current?.stream.getTracks().forEach((t) => t.stop())
      working(false)
    }
  }, [])
  async function mic() {
    if (recorder.current) {
      if (recorder.current.state === "recording") recorder.current.stop()
      return
    }
    working(true)
    let stream: MediaStream | undefined
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      if (!alive.current) {
        stream.getTracks().forEach((t) => t.stop())
        return
      }
      const device = new MediaRecorder(stream)
      recorder.current = device
      const chunks: Blob[] = []
      device.ondataavailable = (e) => chunks.push(e.data)
      const timer = setTimeout(() => {
        if (device.state === "recording") device.stop()
      }, 60000)
      device.onstop = () => {
        clearTimeout(timer)
        device.stream.getTracks().forEach((t) => t.stop())
        recorder.current = null
        if (!alive.current) return
        record(false)
        const mime = device.mimeType.split(";")[0] || "audio/webm"
        void upload(new File(chunks, "语音." + mime.split("/")[1], { type: mime }), "audio", true)
      }
      device.start()
      record(true)
    } catch (e) {
      stream?.getTracks().forEach((t) => t.stop())
      recorder.current = null
      working(false)
      fail("录音失败，请检查麦克风权限或直接上传音频")
    }
  }
  function toggle(key: string) {
    open(menu === key ? "" : key)
    search("")
    if (key === "at" && menu !== key && status?.members && loadMembers)
      loadMembers()
        .then(list)
        .catch(() => fail("无法获取成员，可直接输入 ID"))
  }
  const button = (key: string, label: string, icon: React.ReactNode) => (
    <button
      title={label}
      aria-pressed={menu === key}
      disabled={disabled}
      onClick={() => toggle(key)}
    >
      {icon}
    </button>
  )
  if (!status?.segments?.length && !parts.length) return null
  return (
    <>
      <div className="ibRichTools">
        {supports("face") && button("face", "表情", <Smile />)}
        {supports("sticker") && button("sticker", "贴纸", <Sticker />)}
        {supports("at") && button("at", "提及成员", <AtSign />)}
        {pickers.map(
          ([type, title, Icon]) =>
            supports(type) && (
              <label key={type} title={title}>
                <Icon />
                <input
                  aria-label={"上传" + title}
                  disabled={disabled}
                  type="file"
                  accept={type === "file" ? undefined : type + "/*"}
                  onChange={(e) => {
                    const file = e.target.files?.[0]
                    e.target.value = ""
                    if (file) void upload(file, type)
                  }}
                />
              </label>
            ),
        )}
        {supports("audio") && typeof MediaRecorder !== "undefined" && (
          <button
            title={recording ? "结束录音" : "录制语音"}
            disabled={disabled && !recording}
            onClick={mic}
          >
            {recording ? (
              <>
                <Square />
                结束录音
              </>
            ) : (
              <Mic />
            )}
          </button>
        )}
        {!!forms.length && button("custom", "更多消息", <Shapes />)}
        {menu && (
          <div className="ibPopup">
            <button className="ibDismiss" title="关闭面板" onClick={() => open("")}>
              <X />
            </button>
            {(menu === "face" || menu === "sticker") && (
              <>
                {menu === "sticker" && (
                  <label className="ibStickerUpload">
                    <ImagePlus /> 上传贴纸图片
                    <input
                      type="file"
                      accept="image/*"
                      disabled={disabled}
                      onChange={(e) => {
                        const file = e.target.files?.[0]
                        e.target.value = ""
                        if (file) void upload(file, "sticker")
                      }}
                    />
                  </label>
                )}
                <div className="ibFaces">
                  {choices?.map((f) => (
                    <button
                      key={f.id}
                      title={f.name || f.id}
                      onClick={() => append(h[menu](f.id, f.name, f.emoji))}
                    >
                      {hasEmoji && f.emoji}
                      <small>{f.name ?? f.id}</small>
                    </button>
                  ))}
                </div>
                <form
                  onSubmit={(e) => {
                    e.preventDefault()
                    append(h[menu](query.trim()))
                  }}
                >
                  <input
                    placeholder={menu === "sticker" ? "贴纸 ID" : "表情 ID"}
                    required
                    value={query}
                    onChange={(e) => search(e.target.value)}
                  />
                  <button>添加</button>
                </form>
              </>
            )}
            {menu === "at" && (
              <>
                <form
                  onSubmit={(e) => {
                    e.preventDefault()
                    append(h.at(query.trim()))
                  }}
                >
                  <input
                    placeholder="搜索成员或输入 ID"
                    value={query}
                    required
                    onChange={(e) => search(e.target.value)}
                  />
                  <button>添加</button>
                </form>
                <div className="ibMembers">
                  {[{ id: "all", name: "全体成员" }, ...members]
                    .filter((m) => (m.name + " " + m.id).includes(query))
                    .slice(0, 100)
                    .map((m) => (
                      <button key={m.id} onClick={() => append(h.at(m.id, m.name))}>
                        @{m.name || m.id}
                        <small>{m.id}</small>
                      </button>
                    ))}
                </div>
              </>
            )}
            {menu === "custom" && schema && (
              <form
                key={schema.kind}
                className="ibFields"
                onSubmit={(e) => {
                  e.preventDefault()
                  const data = Object.fromEntries(new FormData(e.currentTarget)) as Record<
                    string,
                    string
                  >
                  append(h.custom(schema.kind, data, schema.name))
                }}
              >
                <select
                  aria-label="消息类型"
                  value={schema.kind}
                  onChange={(e) => select(e.target.value)}
                >
                  {forms.map((f) => (
                    <option value={f.kind} key={f.kind}>
                      {f.name}
                    </option>
                  ))}
                </select>
                {Object.entries(schema.fields ?? {}).map(([key, f]) => (
                  <label key={key}>
                    {f.label}
                    {f.options ? (
                      <select name={key}>
                        {f.options.map((v) => (
                          <option key={v}>{v}</option>
                        ))}
                      </select>
                    ) : f.multiline ? (
                      <textarea name={key} required={f.required} placeholder={f.placeholder} />
                    ) : (
                      <input name={key} required={f.required} placeholder={f.placeholder} />
                    )}
                  </label>
                ))}
                <button className="primary">添加消息段</button>
              </form>
            )}
          </div>
        )}
      </div>
      {!!parts.length && (
        <div className="ibParts">
          {parts.map((part, i) => (
            <div key={i}>
              {part.type === "image" ||
              (part.type === "sticker" && part.src?.startsWith("data:")) ? (
                <img src={part.src} alt={part.name} />
              ) : part.type === "audio" ? (
                <audio controls src={part.src} />
              ) : (
                <span title={describe(part)}>
                  {isMedia(part)
                    ? part.name || describe(part)
                    : part.type === "face" && hasEmoji && part.emoji
                      ? part.emoji
                      : describe(part)}
                </span>
              )}
              {isMedia(part) &&
                Object.entries(status?.mediaOptions?.[part.type] ?? {}).map(([attr, label]) => (
                  <label key={attr}>
                    <input
                      type="checkbox"
                      disabled={disabled}
                      checked={part.options?.[attr] === "1"}
                      onChange={(e) =>
                        edit({
                          text,
                          parts: parts.map((p, j) =>
                            j === i
                              ? {
                                  ...part,
                                  options: {
                                    ...part.options,
                                    [attr]: e.target.checked ? "1" : "0",
                                  },
                                }
                              : p,
                          ),
                        })
                      }
                    />
                    {label}
                  </label>
                ))}
              <button
                disabled={disabled}
                title="移除消息段"
                onClick={() => edit({ text, parts: parts.filter((_, j) => j !== i) })}
              >
                <X />
              </button>
            </div>
          ))}
        </div>
      )}
    </>
  )
}
