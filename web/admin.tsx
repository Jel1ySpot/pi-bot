import { useState, useRef, useEffect, type ReactNode } from "react"
import {
  Boxes,
  Plug,
  RefreshCw,
  Trash2,
  Settings2,
  Download,
  ArrowUpCircle,
  Check,
  X,
  Plus,
  MessageSquare,
  Radio,
  ShieldAlert,
} from "lucide-react"
import type { Manifest, PluginInfo } from "../src/sdk"
import { api, type State } from "./api"

function Dialog({
  title,
  children,
  close,
}: {
  title: string
  children: ReactNode
  close: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    ref.current?.showModal()
  }, [])
  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
    >
      <div className="line">
        <h2>{title}</h2>
        <button aria-label="关闭" onClick={close}>
          <X />
        </button>
      </div>
      {children}
    </dialog>
  )
}
export function Admin({
  state,
  refresh,
  models,
  model,
  choose,
}: {
  state: State
  refresh: () => Promise<void>
  models: boolean
  model: string
  choose: (id: string) => void
}) {
  const [dialog, setDialog] = useState<"install" | "settings" | "delete">()
  const [target, setTarget] = useState<PluginInfo>()
  const [url, setUrl] = useState("")
  const [preview, setPreview] = useState<{ manifest: Manifest; digest: string }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [edits, setEdits] = useState<Record<string, string>>({})
  function open(mode: typeof dialog, p?: PluginInfo) {
    setError("")
    setNotice("")
    setEdits({})
    setTarget(p)
    setUrl(p?.source ?? "")
    setPreview(undefined)
    setDialog(mode)
  }
  async function run(fn: () => Promise<unknown>, success: string) {
    if (busy) return
    setBusy(true)
    setError("")
    setNotice("")
    try {
      await fn()
      await refresh()
      if (success) {
        setDialog(undefined)
        setNotice(success)
      }
    } catch (e) {
      setError((e as Error).message)
      await refresh().catch(() => {})
    } finally {
      setBusy(false)
    }
  }
  const id = target?.manifest.id
  const active = state.plugins.filter((p) => p.running).length
  const status = (
    <>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </>
  )
  const compatible = state.plugins.find((p) => p.manifest.id === "openai")
  return (
    <section className="admin">
      <div className="line">
        <div>
          <h1>{models ? "模型" : "插件"}</h1>
          <p>
            {models
              ? "选择聊天使用的模型，或配置兼容服务。"
              : active + " 个运行中 · 共 " + state.plugins.length + " 个插件"}
          </p>
        </div>
        <button
          className="primary"
          disabled={busy}
          onClick={() => (models ? open("settings", compatible) : open("install"))}
        >
          <Plus />
          {models ? "配置服务" : "安装插件"}
        </button>
      </div>
      {!dialog && status}
      {models && (
        <>
          <h3>可用模型</h3>
          {state.models.length === 0 && <p>暂无可用模型，请启用模型插件。</p>}
          {state.models.map((m) => (
            <button
              key={m}
              className={"modelRow " + (model === m ? "chosen" : "")}
              onClick={() => choose(m)}
            >
              <Boxes />
              {m}
              {model === m && <Check />}
            </button>
          ))}
          <h3>提供方插件</h3>
        </>
      )}
      {state.plugins
        .filter((p) => !models || p.providers.length || ["openai", "local"].includes(p.manifest.id))
        .map((p) => {
          const m = p.manifest,
            Icon =
              m.id === "chat"
                ? MessageSquare
                : m.id === "local"
                  ? Radio
                  : p.providers.length || m.id === "openai"
                    ? Boxes
                    : Plug
          return (
            <article className="card" key={m.id}>
              <div className="line">
                <div className="badge">
                  <Icon />
                </div>
                <div className="grow">
                  <strong>{m.name}</strong>{" "}
                  <small>
                    v{m.version} · {p.source ? "外部" : "内置"}
                  </small>
                  <p>{m.description}</p>
                </div>
                <button
                  role="switch"
                  aria-label={m.name}
                  aria-checked={p.running}
                  disabled={busy}
                  onClick={() =>
                    run(
                      () => api(p.enabled ? "disable" : "enable", { id: m.id }),
                      p.enabled ? "已停用 " + m.name : "已启用 " + m.name,
                    )
                  }
                >
                  <span />
                </button>
              </div>
              {p.error && <p role="alert">{p.error}</p>}
              <div className="tools">
                <small>
                  {[
                    m.id,
                    ...p.bots.map((b) => "Bot · " + b),
                    ...p.providers.map((name) => "Provider · " + name),
                  ].join(" / ")}
                </small>
                {m.settings && (
                  <button onClick={() => open("settings", p)}>
                    <Settings2 />
                    设置
                  </button>
                )}
                {p.enabled && (
                  <button
                    disabled={busy}
                    onClick={() => run(() => api("reload", { id: m.id }), m.name + " 已重新加载")}
                  >
                    <RefreshCw />
                    重载
                  </button>
                )}
                {p.source && (
                  <>
                    <button onClick={() => open("install", p)}>
                      <ArrowUpCircle />
                      更新
                    </button>
                    <button onClick={() => open("delete", p)}>
                      <Trash2 />
                      卸载
                    </button>
                  </>
                )}
              </div>
            </article>
          )
        })}
      {dialog && (
        <Dialog
          close={() => {
            if (!busy) open(undefined)
          }}
          title={dialog === "install" ? (target ? "更新插件" : "安装插件") : target!.manifest.name}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (dialog === "settings")
                run(
                  async () => {
                    await api("configure", { id, values: edits })
                    if (models && !target?.enabled) await api("enable", { id })
                  },
                  models ? "已保存并启用服务" : "设置已保存",
                )
              if (dialog === "delete") run(() => api("uninstall", { id }), "已卸载插件")
              if (dialog === "install") {
                if (!preview)
                  run(async () => {
                    setPreview(await api("preview", { url }))
                  }, "")
                else
                  run(
                    () => api(target ? "update" : "install", { id, url, digest: preview.digest }),
                    target ? "插件已更新" : "安装成功，配置后可启用插件",
                  )
              }
            }}
          >
            {dialog === "settings" &&
              Object.entries(target!.manifest.settings ?? {}).map(([key, f]) => (
                <label key={key}>
                  {f.label}
                  <input
                    autoComplete="off"
                    required={f.required && !target?.configured.includes(key)}
                    type={f.secret ? "password" : "text"}
                    placeholder={
                      f.secret && target?.configured.includes(key) ? "已设置，留空不变" : ""
                    }
                    value={edits[key] ?? target?.values[key] ?? ""}
                    onChange={(e) => setEdits({ ...edits, [key]: e.target.value })}
                  />
                  {f.secret && target?.configured.includes(key) && (
                    <button type="button" onClick={() => setEdits({ ...edits, [key]: "" })}>
                      清除已存密钥
                    </button>
                  )}
                </label>
              ))}
            {dialog === "delete" && <p>将停止插件并删除安装包及配置。插件存储的数据会保留。</p>}
            {dialog === "install" && (
              <>
                <label>
                  GitHub Raw 清单地址
                  <input
                    type="url"
                    placeholder="https://raw.githubusercontent.com/…/manifest.json"
                    value={url}
                    onChange={(e) => {
                      setPreview(undefined)
                      setUrl(e.target.value)
                    }}
                    required
                  />
                </label>
                {preview && (
                  <div className="preview">
                    <strong>
                      {preview.manifest.name} · {preview.manifest.version}
                    </strong>
                    <p>
                      {preview.manifest.id} · {preview.manifest.description}
                    </p>
                    <small>SHA-256 · {preview.digest}</small>
                  </div>
                )}
                <p className="warning">
                  <ShieldAlert />
                  插件拥有服务器进程和网页的完整权限，可读取密钥及管理其他插件。仅安装、启用或更新已审查的代码。
                </p>
              </>
            )}
            {status}
            <button disabled={busy} className="primary">
              {busy
                ? "处理中…"
                : dialog === "delete"
                  ? "确认卸载"
                  : dialog === "settings"
                    ? models
                      ? "保存并启用"
                      : "保存设置"
                    : preview
                      ? target
                        ? "确认更新"
                        : "确认安装"
                      : "预览清单"}
              <Download />
            </button>
          </form>
        </Dialog>
      )}
    </section>
  )
}
