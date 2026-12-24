import { Preferences } from "./settings"
import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { createRoot } from "react-dom/client"
import Markdown from "react-markdown"
import gfm from "remark-gfm"
import {
  Plus,
  PanelLeft,
  Search,
  MessageSquare,
  Boxes,
  Puzzle,
  ArrowUp,
  Square,
  Moon,
  Sun,
  ChevronDown,
  Check,
  Copy,
  RefreshCw,
  PenLine,
  Trash2,
  CodeXml,
  Lightbulb,
  Languages,
  FileText,
  ArrowUpRight,
  ArrowDown,
  SquarePen,
  AudioLines,
  Settings,
  LogOut,
  LayoutDashboard,
  MessagesSquare,
  Inbox,
  ScrollText,
  ChevronRight,
  type LucideIcon,
} from "lucide-react"
import { Dashboard, clock } from "./dashboard"
import { client, type State, extensionList, session } from "./api"
import { Mount } from "./extensions"
import { PluginIcon } from "./plugin-icon"
import { Admin } from "./admin"
import { h, type Segment, type Turn, type Thread } from "../src/sdk"
import { Piece, Tools } from "./segments"
import { wavRecording } from "./recording"

function Bot({ large = false }: { large?: boolean }) {
  return (
    <svg
      className={large ? "heroBot" : "bot"}
      viewBox={large ? "-19 -3 70 37" : "0 0 32 31"}
      aria-hidden="true"
      shapeRendering="crispEdges"
    >
      {large && (
        <>
          <ellipse cx="16" cy="32" rx="11" ry="1" fill="#4972ff" opacity=".14" />
          <path
            fill="#769cff"
            d="M-8 6h1v3h3v1h-3v3h-1v-3h-3V9h3zM39 20h2v2h2v2h-2v2h-2v-2h-2v-2h2zM-1 22h2v2h-2zM47 10h1v1h-1z"
          />
          <path fill="#ffb443" d="M36 1h2v3h3v2h-3v3h-2V6h-3V4h3zM-14 19h2v2h-2z" />
        </>
      )}
      <path fill="#284ecc" d="M15 3h2v6h-2zM0 13h32v8H0zM8 23h5v5H8zM19 23h5v5h-5z" />
      <path fill="#4976ff" d="M14 0h4v4h-4zM7 6h18v2h3v3h2v11h-2v2h-3v2H7v-2H4v-2H2V11h2V8h3z" />
      <path fill="#7b9eff" d="M7 6h18v2H7zM4 8h3v2H4z" />
      <path fill="#173780" d="M8 11h16v2h2v8h-2v1H8v-1H6v-8h2z" />
      <path fill="white" d="M10 14h3v5h-3zM19 14h3v5h-3z" />
    </svg>
  )
}
const prompts = [
  { icon: Lightbulb, name: "头脑风暴", text: "帮我想 5 个有创意的点子，主题是" },
  { icon: FileText, name: "总结内容", text: "用三条要点总结以下内容，保留关键数据和结论。\n\n" },
  {
    icon: CodeXml,
    name: "编写代码",
    text: "请用 TypeScript 帮我实现以下功能，并给出测试示例。\n\n",
  },
  {
    icon: Languages,
    name: "翻译文本",
    text: "将以下文字翻译成自然流畅的英文，保留原文的语气。\n\n",
  },
]
function CopyText({ text }: { text: string }) {
  const [copied, set] = useState(false)
  return (
    <button
      title="复制"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text)
          set(true)
          setTimeout(() => set(false), 1500)
        } catch {
          prompt("复制内容", text)
        }
      }}
    >
      {copied ? <Check /> : <Copy />}
    </button>
  )
}
function App() {
  const [state, set] = useState<State>({ plugins: [], threads: [], models: [] })
  const [tab, go] = useState("home")
  const [connection, setConnection] = useState<{ time: number; latency: number } | null>()
  const [refreshing, setRefreshing] = useState(false)
  const [thread, select] = useState("")
  const [turns, show] = useState<Turn[]>([])
  const [draft, write] = useState("")
  const [parts, setParts] = useState<Segment[]>([])
  const [reading, setReading] = useState(false)
  const [query, search] = useState("")
  const [pending, busy] = useState(false)
  const [loading, load] = useState(false)
  const [error, report] = useState("")
  const [model, pick] = useState(localStorage.model ?? "")
  const [night, dark] = useState(localStorage.theme === "dark")
  const [sidebar, toggle] = useState(innerWidth > 760)
  useEffect(() => {
    const narrow = matchMedia("(max-width: 760px)")
    const collapse = () => toggle(!narrow.matches)
    narrow.addEventListener("change", collapse)
    return () => narrow.removeEventListener("change", collapse)
  }, [])
  const [drop, menu] = useState(false)
  const [away, setAway] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null),
    upload = useRef<HTMLInputElement>(null),
    log = useRef<HTMLDivElement>(null)
  const current = useRef("")
  const pinned = useRef(true)
  const revision = useRef(0)
  const extensions = extensionList(state.plugins)
  const pages = extensions.filter((e) => e.slot === "page")
  const active = pages.find((e) => e.key === tab)
  const prefs = state.preferences
  const display = state.plugins.find((p) => p.manifest.id === "webui" && p.running)?.values
  const selected =
    [model, prefs?.defaultModel].find((m) => m && state.models.includes(m)) ?? state.models[0] ?? ""
  const fresh = !thread && !turns.length
  function choose(m: string) {
    pick(m)
    localStorage.model = m
    menu(false)
  }
  function showError(e: unknown) {
    report((e as Error).message || "连接失败")
  }
  async function refresh() {
    const version = ++revision.current
    const start = performance.now()
    try {
      const data = await client.state()
      if (version !== revision.current) return
      set(data)
      setConnection({ time: Date.now(), latency: Math.round(performance.now() - start) })
    } catch (e) {
      if (version !== revision.current) return
      setConnection(null)
      throw e
    }
  }
  async function sync() {
    try {
      await refresh()
    } catch {
      // Connection status is shown separately from chat and plugin errors.
    }
  }
  useEffect(() => {
    void sync()
    const watch = new AbortController()
    async function listen() {
      while (!watch.signal.aborted) {
        try {
          await client.watchPlugins(sync, watch.signal)
        } catch {
          /* reconnect after a restart */
        }
        if (!watch.signal.aborted) await new Promise((resolve) => setTimeout(resolve, 3000))
      }
    }
    void listen()
    const visible = () => {
      if (!document.hidden) void sync()
    }
    const timer = setInterval(visible, 5000)
    document.addEventListener("visibilitychange", visible)
    return () => {
      watch.abort()
      clearInterval(timer)
      document.removeEventListener("visibilitychange", visible)
    }
  }, [])
  useEffect(() => {
    if (tab.includes("/") && !active) go("home")
  }, [active, tab])
  useEffect(() => {
    document.documentElement.dataset.theme = localStorage.theme = night ? "dark" : "light"
  }, [night])
  useEffect(() => {
    if (!drop) return
    const hide = () => menu(false)
    window.addEventListener("click", hide)
    return () => window.removeEventListener("click", hide)
  }, [drop])
  useLayoutEffect(() => {
    const el = input.current
    if (el) {
      el.style.height = "auto"
      el.style.height = Math.min(200, el.scrollHeight) + "px"
    }
  }, [draft, tab])
  useLayoutEffect(() => {
    const el = log.current
    if (el && pinned.current) el.scrollTop = el.scrollHeight
  }, [turns, tab])
  const updated = state.threads.find((t) => t.id === thread)?.updated
  useEffect(() => {
    if (!thread || pending || loading) return
    if (updated === undefined) {
      current.current = ""
      select("")
      show([])
      return
    }
    let canceled = false
    client.chat
      .history(thread)
      .then((history) => {
        if (!canceled && current.current === thread) show(history)
      })
      .catch(showError)
    return () => {
      canceled = true
    }
  }, [thread, updated, pending, loading])
  function navigate(next: string) {
    go(next)
    menu(false)
    report("")
    if (innerWidth <= 760) toggle(false)
  }
  async function change(id = "") {
    if (pending || reading) return
    navigate("chat")
    current.current = id
    select(id)
    show([])
    write("")
    setParts([])
    load(!!id)
    pinned.current = true
    setAway(false)
    try {
      if (id) {
        const history = await client.chat.history(id)
        if (current.current === id) show(history)
      }
    } catch (e) {
      showError(e)
    } finally {
      if (current.current === id) load(false)
      requestAnimationFrame(() => input.current?.focus())
    }
  }
  async function edit(t: Thread, remove = false) {
    const data = { id: t.id, title: remove ? undefined : prompt("重命名会话", t.title) }
    if (remove ? !confirm("确定删除此会话和全部消息？") : !data.title?.trim()) return
    try {
      if (remove) await client.chat.delete(t.id)
      else await client.chat.rename(t.id, data.title!)
      if (remove && thread === t.id) await change()
      await refresh()
    } catch (e) {
      showError(e)
    }
  }
  function insert(text: string) {
    write((d) => d + text)
    requestAnimationFrame(() => input.current?.focus())
  }
  async function send(retry = false) {
    if (pending || reading || loading || !selected || (!retry && !draft.trim() && !parts.length))
      return
    const id = thread || crypto.randomUUID()
    const text = draft.trim()
    const placeholder: Turn = {
      role: "assistant",
      model: selected,
      content: "",
      id: crypto.randomUUID(),
      status: "pending",
      created: Date.now(),
    }
    busy(true)
    report("")
    menu(false)
    pinned.current = true
    let started = false
    try {
      const rich =
        !retry && parts.length ? h.message([...parts, ...(text ? [h.text(text)] : [])]) : undefined
      const prefix: Turn[] = retry
        ? turns.slice(0, -1)
        : [
            ...turns,
            {
              ...placeholder,
              id: crypto.randomUUID(),
              role: "user",
              content: rich?.text ?? text,
              segments: rich?.segments,
              status: "complete",
            },
          ]
      let answer = ""
      const options = {
        conversation: id,
        model: selected,
        started() {
          started = true
          current.current = id
          select(id)
          if (!retry) {
            write("")
            setParts([])
          }
          show([...prefix, placeholder])
        },
        delta(chunk: string) {
          answer += chunk
          show([...prefix, { ...placeholder, content: answer }])
        },
      }
      const { turn } = await (retry
        ? client.chat.retry(id, options)
        : client.chat.send(rich ?? text, options))
      show([...prefix, turn])
    } catch (e) {
      showError(e)
      if (started)
        await client.chat
          .history(id)
          .then(show)
          .catch(() => {})
    } finally {
      await refresh().catch(showError)
      busy(false)
      input.current?.focus()
    }
  }
  const filter = state.threads.filter((t) => t.title.toLowerCase().includes(query.toLowerCase()))
  function link(key: string, title: string, Icon: LucideIcon, icon?: string) {
    return (
      <button
        key={key}
        className={tab === key ? "selected" : ""}
        aria-current={tab === key ? "page" : undefined}
        onClick={() => navigate(key)}
      >
        <PluginIcon src={icon}>
          <Icon />
        </PluginIcon>
        <span>{title}</span>
        {key === "chat" && pending && <small>生成中</small>}
      </button>
    )
  }
  const slots = (slot: string, message?: Turn) =>
    extensions
      .filter((e) => e.slot === slot)
      .map((ext) => (
        <Mount key={ext.key} ext={ext} insert={insert} message={message} conversation={thread} />
      ))
  return (
    <div className={"shell " + (sidebar ? "expanded" : "")}>
      {sidebar && <div className="scrim" onClick={() => toggle(false)} />}
      <aside>
        <div className="brand">
          <Bot />
          Pi Bot
          <button title="收起侧栏" onClick={() => toggle(false)}>
            <PanelLeft />
          </button>
        </div>
        <nav aria-label="主导航">
          <div className="destinations">
            <h4>工作台</h4>
            {link("home", "监控总览", LayoutDashboard)}
            {link("chat", "AI 对话", MessagesSquare)}
            {pages.map((p) =>
              link(
                p.key,
                p.title,
                p.key === "bot-inbox/messages"
                  ? Inbox
                  : p.key === "webui/logs"
                    ? ScrollText
                    : Puzzle,
                p.icon,
              ),
            )}
            <h4>管理</h4>
            {link("models", "模型管理", Boxes)}
            {link("plugins", "插件管理", Puzzle)}
            {link("settings", "设置", Settings)}
          </div>
          {tab === "chat" && (
            <div className="history">
              <button
                className="primary new"
                disabled={pending || reading}
                onClick={() => change()}
              >
                <Plus />
                新建对话
              </button>
              <label className="search">
                <Search />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => search(e.target.value)}
                  placeholder="搜索对话"
                />
              </label>
              <h4>最近对话</h4>
              {filter.map((t) => (
                <div className={"thread " + (thread === t.id ? "selected" : "")} key={t.id}>
                  <button disabled={pending} title={t.title} onClick={() => change(t.id)}>
                    <MessageSquare />
                    <span>{t.title}</span>
                  </button>
                  <button title="重命名" disabled={pending} onClick={() => edit(t)}>
                    <PenLine />
                  </button>
                  <button title="删除" disabled={pending} onClick={() => edit(t, true)}>
                    <Trash2 />
                  </button>
                </div>
              ))}
              {!filter.length && <small>{query ? "没有匹配的对话" : "暂无对话记录"}</small>}
            </div>
          )}
        </nav>
        <footer>
          <button
            onClick={() =>
              session("logout")
                .then(() => location.reload())
                .catch(showError)
            }
          >
            <LogOut />
            退出登录
          </button>
        </footer>
      </aside>
      <main>
        <header>
          {!sidebar && (
            <button title="展开侧栏" onClick={() => toggle(true)}>
              <PanelLeft />
            </button>
          )}
          {tab === "home" ? (
            <>
              <h1>监控总览</h1>
              <span
                className={
                  "connection health " +
                  (connection ? "running" : connection === null ? "failed" : "")
                }
              >
                {connection ? "服务在线" : connection === null ? "连接中断" : "连接中"}
              </span>
              <div className="grow" />
              {connection && (
                <small className="syncTime">更新于 {clock(connection.time)} · 每 5 秒刷新</small>
              )}
              <button
                title="立即刷新"
                disabled={refreshing}
                onClick={async () => {
                  setRefreshing(true)
                  await sync()
                  setRefreshing(false)
                }}
              >
                <RefreshCw />
              </button>
            </>
          ) : tab === "chat" ? (
            <div className="picker" onClick={(e) => e.stopPropagation()}>
              <button className="trigger" onClick={() => menu(!drop)}>
                <AudioLines />
                <span>{selected || "选择模型"}</span>
                <ChevronDown />
              </button>
              {drop && (
                <div className="pop">
                  {state.models.map((m) => (
                    <button key={m} onClick={() => choose(m)}>
                      {m}
                      {m === selected && <Check />}
                    </button>
                  ))}
                  <button onClick={() => navigate("models")}>
                    <Boxes />
                    管理模型
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="breadcrumb">
              <button onClick={() => navigate("home")}>
                <LayoutDashboard />
                监控总览
              </button>
              <ChevronRight />
              <span>
                {active?.title ??
                  (tab === "settings" ? "设置" : tab === "models" ? "模型管理" : "插件管理")}
              </span>
            </div>
          )}
          {tab !== "home" && <div className="grow" />}
          {tab === "chat" && slots("chat.header")}
          {tab === "chat" && !fresh && (
            <button title="新建对话" disabled={pending} onClick={() => change()}>
              <SquarePen />
            </button>
          )}
          <button title="切换主题" onClick={() => dark(!night)}>
            {night ? <Sun /> : <Moon />}
          </button>
        </header>
        {connection === null && (
          <button className="error" onClick={sync}>
            连接中断，当前数据可能已过期。点击重试
          </button>
        )}
        {error && (
          <button className="error" onClick={() => report("")}>
            {error} ×
          </button>
        )}
        {tab === "home" ? (
          <Dashboard
            state={state}
            latency={connection?.latency}
            navigate={navigate}
            model={selected}
          />
        ) : tab === "settings" ? (
          <div className="scroll">
            <Preferences state={state} refresh={refresh} />
          </div>
        ) : tab === "models" || tab === "plugins" ? (
          <div className="scroll">
            <Admin
              key={tab}
              models={tab === "models"}
              state={state}
              refresh={refresh}
              model={selected}
              choose={choose}
            />
          </div>
        ) : active ? (
          <div className="scroll">
            <section className="admin">
              <Mount ext={active} insert={insert} conversation={thread} />
            </section>
          </div>
        ) : (
          <section className={fresh ? "chat fresh" : "chat"}>
            {fresh ? (
              <div className="welcome">
                <Bot large />
                <h1>今天想聊点什么？</h1>
              </div>
            ) : (
              <div
                className="log"
                ref={log}
                onScroll={(e) => {
                  const el = e.currentTarget
                  pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
                  setAway(!pinned.current)
                }}
              >
                <div className="column">
                  {loading && <p>正在加载…</p>}
                  {turns.map((m, index) => (
                    <article key={m.id} className={m.role}>
                      {m.role === "assistant" && (
                        <strong>
                          <Bot />
                          {m.model}
                        </strong>
                      )}
                      <div className="body">
                        {m.role === "user" && m.segments?.length ? (
                          <div className="plain">
                            {m.segments.map((part, i) => (
                              <Piece key={i} part={part} />
                            ))}
                          </div>
                        ) : m.role === "user" || m.status === "pending" ? (
                          <div className="plain">{m.content || "生成中…"}</div>
                        ) : (
                          <Markdown
                            remarkPlugins={[gfm]}
                            components={{
                              img: ({ src, alt }) =>
                                typeof src === "string" &&
                                src.startsWith("/") &&
                                !src.startsWith("//") &&
                                new URL(src, location.href).origin === location.origin ? (
                                  <img src={src} alt={alt} />
                                ) : (
                                  <span>{alt}</span>
                                ),
                              a: (props) => <a {...props} rel="noreferrer" target="_blank" />,
                            }}
                          >
                            {m.content}
                          </Markdown>
                        )}
                      </div>
                      {m.status === "stopped" && <small>已停止生成</small>}
                      {m.status === "error" && <small role="alert">生成失败</small>}
                      {m.status !== "pending" && (
                        <div className="actions">
                          <CopyText text={m.content} />
                          {m.role === "assistant" && index === turns.length - 1 && (
                            <button title="重新生成" disabled={pending} onClick={() => send(true)}>
                              <RefreshCw />
                            </button>
                          )}
                          {slots("chat.message", m)}
                        </div>
                      )}
                    </article>
                  ))}
                </div>
              </div>
            )}
            <div className="column compose">
              {!fresh && away && (
                <button
                  className="down"
                  title="回到底部"
                  onClick={() => {
                    log.current!.scrollTop = log.current!.scrollHeight
                  }}
                >
                  <ArrowDown />
                </button>
              )}
              <div className="box">
                <Tools
                  encodeRecording={wavRecording}
                  status={{ contacts: false, segments: ["image", "audio", "video", "file"] }}
                  draft={{ text: draft, parts }}
                  edit={(value) => {
                    write(value.text)
                    setParts(value.parts)
                  }}
                  editor={input}
                  disabled={pending || reading || loading}
                  working={setReading}
                  fail={report}
                />
                <textarea
                  ref={input}
                  disabled={reading}
                  rows={2}
                  value={draft}
                  maxLength={64000}
                  onChange={(e) => write(e.target.value)}
                  onKeyDown={(e) => {
                    if (
                      e.key === "Enter" &&
                      !e.shiftKey &&
                      (display?.shortcut !== "Ctrl + Enter" || e.ctrlKey || e.metaKey) &&
                      !e.nativeEvent.isComposing &&
                      e.keyCode !== 229
                    ) {
                      e.preventDefault()
                      send()
                    }
                  }}
                  placeholder="给 Pi Bot 发送消息…"
                  aria-label="消息"
                />
                <div className="line">
                  <input
                    ref={upload}
                    hidden
                    type="file"
                    accept=".txt,.md,.csv,.json,.ts,.js,.py,.log"
                    onChange={async (e) => {
                      const f = e.target.files?.[0]
                      e.target.value = ""
                      if (!f) return
                      if (f.size > 64000) return report("文本文件过大")
                      const text = "\n[" + f.name + "]\n" + (await f.text()) + "\n"
                      if (text.length + draft.length > 64000 || text.includes("\0"))
                        return report("请选择较小的纯文本文件")
                      insert(text)
                    }}
                  />
                  <button
                    disabled={reading}
                    title="插入文本文件"
                    onClick={() => upload.current?.click()}
                  >
                    <FileText />
                  </button>
                  {slots("chat.composer")}
                  <div className="grow" />
                  {draft.length > 60000 && <small>{draft.length}/64000</small>}
                  {pending ? (
                    <button
                      className="send"
                      title="停止生成"
                      onClick={() => client.chat.stop(thread).catch(showError)}
                    >
                      <Square fill="currentColor" />
                    </button>
                  ) : (
                    <button
                      className="send"
                      title="发送"
                      disabled={(!draft.trim() && !parts.length) || !selected || loading || reading}
                      onClick={() => send()}
                    >
                      <ArrowUp />
                    </button>
                  )}
                </div>
              </div>
              {fresh && display?.prompts !== false && (
                <div className="prompts">
                  {prompts.map(({ name, icon: Icon, text }) => (
                    <button key={name} onClick={() => insert(text)}>
                      <Icon />
                      {name}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </section>
        )}
        {tab === "chat" && (
          <div className="hint">
            {selected === "local/echo" || !selected ? (
              <>
                {selected ? "本地回声模式，仅用于测试" : "暂无可用模型"}
                <button onClick={() => navigate("models")}>
                  配置模型
                  <ArrowUpRight />
                </button>
              </>
            ) : (
              (display?.shortcut ?? "Enter") + " 发送 · Shift + Enter 换行"
            )}
          </div>
        )}
      </main>
    </div>
  )
}
function Workbench() {
  const [signedIn, setSignedIn] = useState<boolean>()
  const [error, report] = useState("")
  const [pending, busy] = useState(false)
  useEffect(() => {
    session("session")
      .then(setSignedIn)
      .catch(() => {
        setSignedIn(false)
        report("无法连接到 Pi Bot，请检查服务后重试")
      })
  }, [])
  if (signedIn === undefined) return null
  if (signedIn) return <App />
  return (
    <div className="login">
      <form
        onSubmit={async (event) => {
          event.preventDefault()
          const input = event.currentTarget.elements.namedItem("key") as HTMLInputElement
          const key = input.value.trim()
          input.value = ""
          busy(true)
          report("")
          try {
            if (/^[\x21-\x7e]{1,512}$/.test(key) && (await session("login", key))) setSignedIn(true)
            else report("访问密钥无效，请重新输入")
          } catch {
            report("无法连接到 Pi Bot，请稍后重试")
          } finally {
            busy(false)
          }
        }}
      >
        <Bot large />
        <h1>登录 Pi Bot</h1>
        <label htmlFor="access-key">访问密钥</label>
        <input
          id="access-key"
          name="key"
          type="password"
          autoComplete="current-password"
          required
          autoFocus
          maxLength={512}
        />
        <p>
          默认密钥保存在数据目录的 <code>access.key</code> 中。若已设置 <code>PI_BOT_KEY</code>
          ，请使用该值。
        </p>
        {error && <p role="alert">{error}</p>}
        <button className="primary" disabled={pending}>
          {pending ? "正在登录…" : "登录"}
        </button>
      </form>
    </div>
  )
}
createRoot(document.getElementById("root")!).render(<Workbench />)
