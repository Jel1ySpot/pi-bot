import { useState, useEffect, useRef, useCallback, useLayoutEffect } from "react"
import {
  ArrowLeft,
  MessageCircle,
  Users,
  Search,
  Plus,
  RefreshCw,
  Reply,
  SendHorizontal,
  Trash2,
  X,
  MessagesSquare,
  Unplug,
} from "lucide-react"
import { h, type Address, type BotContact, type Client, type BotStatus } from "../src/sdk"
import { Tools, Content, type Draft } from "./segments"
import type { Overview, Room, Line } from "../src/inbox"
type Topic = Address & { title?: string; kind?: BotContact["kind"] }
type Entry = Topic & Partial<Omit<Room, keyof Address>>
const key = (a: Address) => JSON.stringify([a.bot, a.channel, a.thread || ""])
const label = (a: Topic) => (a.title || a.channel) + (a.thread ? " · " + a.thread : "")
const time = (value: number) =>
  new Date(value).toLocaleString(
    "zh-CN",
    new Date(value).toDateString() === new Date().toDateString()
      ? { hour: "2-digit", minute: "2-digit" }
      : { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" },
  )
type Call = <T>(name: string, body?: unknown) => Promise<T>

export function Inbox({ client, plugin }: { client: Client; plugin: string }) {
  const call = useCallback<Call>((name, body) => client.call(plugin, name, body), [client, plugin])
  const [state, set] = useState<Overview>({ bots: [], rooms: [], version: "" })
  const [failure, fail] = useState("")
  const [chosen, choose] = useState("")
  const [active, open] = useState<Topic>()
  const [query, filter] = useState("")
  const [form, show] = useState(false)
  const [reload, bump] = useState(0)
  const [contacts, update] = useState<BotContact[]>([])
  const [warning, warn] = useState("")
  const [loading, load] = useState(false)
  const drafts = useRef(new Map<string, Draft>())
  useEffect(() => {
    let closed = false,
      timer: ReturnType<typeof setTimeout>,
      version = ""
    async function poll() {
      try {
        if (!document.hidden) {
          const data = await call<Overview>("overview", { version })
          if (closed) return
          version = data.version
          set((old) => ({ ...data, rooms: data.rooms ?? old.rooms }))
          fail("")
        }
      } catch (e) {
        if (!closed) fail(String(e))
      } finally {
        if (!closed) timer = setTimeout(poll, 1400)
      }
    }
    void poll()
    return () => {
      closed = true
      clearTimeout(timer)
    }
  }, [call, reload])
  const bots = new Set([...state.bots.map((b) => b.bot), ...(state.rooms ?? []).map((r) => r.bot)])
  const bot = bots.has(chosen) ? chosen : ([...bots][0] ?? "")
  const info = state.bots.find((b) => b.bot === bot)
  const available = !!info && info.online !== false
  const directory = available && info.contacts
  useEffect(() => {
    let closed = false
    update([])
    warn("")
    load(!!directory)
    if (directory)
      call<BotContact[]>("contacts", { bot })
        .then((rows) => {
          if (!closed) update(rows)
        })
        .catch((e) => {
          if (!closed) warn(String(e))
        })
        .finally(() => {
          if (!closed) load(false)
        })
    return () => {
      closed = true
    }
  }, [call, bot, directory, reload])
  const rooms = new Map<string, Entry>()
  for (const room of state.rooms ?? []) if (room.bot === bot) rooms.set(key(room), room)
  for (const c of contacts) {
    const id = key({ bot, ...c })
    rooms.set(id, {
      ...rooms.get(id),
      bot,
      channel: c.channel,
      thread: c.thread,
      title: c.name,
      kind: c.kind,
    })
  }
  const list = [...rooms.values()].filter((r) =>
    (label(r) + " " + r.channel + " " + (r.preview ?? ""))
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  )
  const current = active?.bot === bot ? (rooms.get(key(active)) ?? active) : undefined
  function select(room?: Topic) {
    open(
      room && {
        bot: room.bot,
        channel: room.channel,
        thread: room.thread,
        title: room.title,
        kind: room.kind,
      },
    )
    show(false)
  }
  return (
    <div className={"inbox" + (current ? " entered" : "")}>
      <div className="ibTop">
        <h1>消息中心</h1>
        {bot && (
          <>
            <select
              aria-label="选择适配器"
              value={bot}
              onChange={(e) => {
                choose(e.target.value)
                select()
                filter("")
              }}
            >
              {[...bots].map((id) => (
                <option key={id}>{id}</option>
              ))}
            </select>
            <span className={available ? "ibOnline" : "ibOffline"}>
              {available ? (info.online ? "在线" : "已启用") : "离线"}
            </span>
            <small title={info?.detail}>
              {[info?.name, !available ? info?.detail || "适配器已停用" : ""]
                .filter(Boolean)
                .join(" · ")}
            </small>
          </>
        )}
        <button title="刷新联系人" disabled={loading} onClick={() => bump((n) => n + 1)}>
          <RefreshCw />
        </button>
      </div>
      {failure && <div role="alert">{failure}</div>}
      {!bot ? (
        <div className="ibEmpty">
          <Unplug />
          <strong>{state.version ? "尚未连接适配器" : "正在加载…"}</strong>
          {state.version && (
            <small>在插件管理中安装并启用 Bot 适配器，收到的消息会显示在这里。</small>
          )}
        </div>
      ) : (
        <div className="ibLayout">
          <div className="ibDirectory">
            <div className="ibFind">
              <Search size={16} />
              <input
                value={query}
                placeholder="搜索会话或联系人"
                onChange={(e) => filter(e.target.value)}
              />
              <button title="新建会话" disabled={!available} onClick={() => show(!form)}>
                {form ? <X /> : <Plus />}
              </button>
            </div>
            {form && (
              <form
                className="ibNew"
                onSubmit={(e) => {
                  e.preventDefault()
                  const data = new FormData(e.currentTarget),
                    channel = String(data.get("channel")).trim(),
                    thread = String(data.get("thread")).trim() || undefined
                  if (channel) select({ bot, channel, thread })
                }}
              >
                <input autoFocus maxLength={200} name="channel" required placeholder="频道 ID" />
                <input name="thread" maxLength={200} placeholder="话题 ID（可选）" />
                <button className="primary">打开会话</button>
              </form>
            )}
            {warning && <small role="alert">联系人读取失败 · {warning}</small>}
            <div className="ibRows">
              {list.slice(0, 300).map((r) => (
                <button
                  key={key(r)}
                  className={current && key(current) === key(r) ? "selected" : ""}
                  onClick={() => select(r)}
                >
                  <span className="ibAvatar">
                    {r.kind === "group" ? <Users /> : label(r).slice(0, 1).toUpperCase()}
                  </span>
                  <span>
                    <strong>{label(r)}</strong>
                    <small>{r.preview || r.channel}</small>
                  </span>
                  <span>
                    {r.time && <small>{time(r.time)}</small>}
                    {!!r.unread && <b>{r.unread}</b>}
                  </span>
                </button>
              ))}
              {list.length > 300 && <small>共 {list.length} 个联系人，请搜索以缩小范围。</small>}
              {!list.length && (
                <small>
                  {loading
                    ? "正在获取联系人…"
                    : query
                      ? "没有匹配的会话"
                      : "暂无消息，点击 + 输入频道 ID 发起会话。"}
                </small>
              )}
            </div>
          </div>
          {current ? (
            <Conversation
              key={key(current)}
              call={call}
              room={current}
              online={available}
              status={info}
              close={() => select()}
              drafts={drafts.current}
            />
          ) : (
            <div className="ibEmpty">
              <MessagesSquare />
              <strong>选择会话</strong>
              <small>消息将由 {bot} 直接发送</small>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function Conversation({
  room,
  call,
  online,
  status,
  close,
  drafts,
}: {
  room: Entry
  call: Call
  online: boolean
  close: () => void
  status?: BotStatus
  drafts: Map<string, Draft>
}) {
  const { bot, channel, thread, last } = room
  const address = { bot, channel, thread: thread || undefined }
  const id = key(room)
  const [draft, change] = useState<Draft>(drafts.get(id) ?? { text: "", parts: [] })
  const { text, parts } = draft
  const [working, work] = useState(false)
  const [rows, lines] = useState<Line[]>([])
  const [error, fail] = useState("")
  const [quote, reply] = useState<Line>()
  const [busy, lock] = useState(false)
  const [older, more] = useState(false)
  const [nonce, refresh] = useState(0)
  const log = useRef<HTMLDivElement>(null),
    stick = useRef(true),
    editor = useRef<HTMLTextAreaElement>(null)
  const prior = useRef(0)
  const anchor = useRef<number | undefined>(undefined)
  function edit(value: Draft) {
    change(value)
    if (value.text || value.parts.length) drafts.set(id, value)
    else drafts.delete(id)
  }
  useEffect(() => {
    let gone = false
    call<Line[]>("messages", { ...address, read: true })
      .then((next) => {
        if (gone) return
        lines((old) => {
          const first = next[0]?.seq
          if (!first || next.length < 100 || !old.some((row) => row.seq === first)) return next
          return [...old.filter((row) => row.seq < first), ...next]
        })
        if (next.length < 100 || !prior.current) more(next.length === 100)
        prior.current = next.at(-1)?.seq ?? 0
      })
      .catch((e) => {
        if (!gone) fail(String(e))
      })
    return () => {
      gone = true
    }
  }, [call, last, nonce])
  useLayoutEffect(() => {
    if (!log.current) return
    if (anchor.current !== undefined) {
      log.current.scrollTop = log.current.scrollHeight - anchor.current
      anchor.current = undefined
    } else if (stick.current) log.current.scrollTop = log.current.scrollHeight
  }, [rows])
  async function send() {
    if (busy || working || !online || (!text.trim() && !parts.length)) return
    lock(true)
    fail("")
    try {
      const body = parts.length ? h.message([...parts, ...(text ? [h.text(text)] : [])]) : { text }
      await call("send", { ...address, ...body, quote: quote?.id })
      if (drafts.get(id) === draft) edit({ text: "", parts: [] })
      reply(undefined)
      stick.current = true
      refresh((n) => n + 1)
    } catch (e) {
      fail(String(e))
    } finally {
      lock(false)
      requestAnimationFrame(() => editor.current?.focus())
    }
  }
  return (
    <div className="ibRoom">
      <div className="ibTitle">
        <button title="返回会话" onClick={close}>
          <ArrowLeft />
        </button>
        <div>
          <strong>{label(room)}</strong>
          <small>
            {bot} · {channel}
          </small>
        </div>
        <button
          title="清空本地记录"
          disabled={busy || !rows.length}
          onClick={async () => {
            if (!confirm("仅清空本地会话记录？平台上的消息将保留。")) return
            try {
              await call("clear", address)
              reply(undefined)
              refresh((n) => n + 1)
            } catch (e) {
              fail(String(e))
            }
          }}
        >
          <Trash2 />
        </button>
      </div>
      <div
        className="ibLog"
        ref={log}
        onScroll={(e) => {
          const n = e.currentTarget
          stick.current = n.scrollHeight - n.scrollTop - n.clientHeight < 75
        }}
      >
        {older && (
          <button
            disabled={busy}
            onClick={async () => {
              lock(true)
              try {
                const next = await call<Line[]>("messages", { ...address, before: rows[0]?.seq })
                stick.current = false
                if (log.current) anchor.current = log.current.scrollHeight - log.current.scrollTop
                lines((old) => [...next, ...old])
                more(next.length === 100)
              } catch (e) {
                fail(String(e))
              } finally {
                lock(false)
              }
            }}
          >
            加载更早的消息
          </button>
        )}
        {!rows.length && (
          <div className="ibEmpty">
            <MessageCircle />
            <small>还没有本地消息</small>
          </div>
        )}
        {rows.map((r) => (
          <div key={r.seq} className={"ibMessage" + (r.sent ? " self" : "")}>
            <small>
              {r.author} · {time(r.time)}
            </small>
            <div>
              <div className="ibBubble">
                {r.quote && (
                  <div className="ibQuote">
                    {rows.find((m) => m.id === r.quote)?.text ?? "引用 #" + r.quote}
                  </div>
                )}
                <Content row={r} call={call} address={address} />
              </div>
              {r.id && (
                <button
                  title="引用回复"
                  onClick={() => {
                    reply(r)
                    editor.current?.focus()
                  }}
                >
                  <Reply />
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
      <div className="ibCompose">
        {error && <div role="alert">{error}</div>}
        {quote && (
          <div className="line">
            <div className="ibQuote">
              {quote.author} · {quote.text}
            </div>
            <button title="取消引用" onClick={() => reply(undefined)}>
              <X />
            </button>
          </div>
        )}
        <Tools
          status={status}
          loadMembers={() => call("members", address)}
          draft={draft}
          edit={edit}
          disabled={busy || working}
          working={work}
          fail={fail}
          editor={editor}
        />
        <textarea
          ref={editor}
          disabled={busy || working}
          maxLength={16000}
          value={text}
          onChange={(e) => edit({ text: e.target.value, parts })}
          placeholder={online ? "输入消息…" : "适配器离线，暂时无法发送"}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void send()
            }
          }}
        />
        <div className="line">
          <small>Enter 发送 · Shift + Enter 换行</small>
          <button
            className="primary"
            onClick={send}
            disabled={(!text.trim() && !parts.length) || busy || working || !online}
          >
            <SendHorizontal />
            {busy ? "发送中" : "发送"}
          </button>
        </div>
      </div>
    </div>
  )
}
