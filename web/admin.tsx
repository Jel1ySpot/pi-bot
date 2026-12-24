import { Fields } from "./fields"
import { Market } from "./marketplace"
import { sameSource } from "../src/market-query"
import { Development } from "./development"
import { pluginEntry, type Values } from "../src/sdk"
import { SettingsForm } from "./extensions"
import { extensionList, iconUrl } from "./api"
import { PluginIcon } from "./plugin-icon"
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
  Search,
  ChevronRight,
  Package,
  Cloud,
  KeyRound,
  CodeXml,
  Store,
} from "lucide-react"
import type { Manifest, MarketEntry, PluginInfo } from "../src/sdk"
import { client, type State } from "./api"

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
  const [dialog, setDialog] = useState<"install" | "settings" | "delete" | "development">()
  const [target, setTarget] = useState<PluginInfo>()
  const [url, setUrl] = useState("")
  const [preview, setPreview] = useState<{
    manifest: Pick<Manifest, "name" | "id" | "version" | "description">
    digest: string
  }>()
  const [market, setMarket] = useState(false)
  const [listing, setListing] = useState<MarketEntry>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [edits, setEdits] = useState<Values>({})
  function open(mode: typeof dialog, p?: PluginInfo) {
    setListing(undefined)
    setError("")
    setNotice("")
    setEdits(p?.values ?? {})
    setTarget(p)
    setUrl(p?.source ?? "")
    setPreview(undefined)
    setDialog(mode)
  }
  function review(entry: MarketEntry, installed?: PluginInfo) {
    if (
      !entry.latest ||
      (entry.status === "update"
        ? !installed ||
          !sameSource(installed.source, entry.source) ||
          installed.manifest.version !== entry.installedVersion
        : !!installed)
    ) {
      setError("安装状态已变化，请重新检查更新")
      return
    }
    open("install", installed)
    setListing(entry)
    setUrl(entry.source)
    setPreview({
      manifest: { ...entry, version: entry.latest.version },
      digest: entry.latest.digest,
    })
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
  // A plugin can finish account setup and reload while its settings dialog is open.
  useEffect(() => {
    if (dialog !== "settings" || !target || busy || edits !== target.values) return
    const current = state.plugins.find((p) => p.manifest.id === id)
    if (
      current &&
      (current.settingsRevision !== target.settingsRevision || current.revision !== target.revision)
    ) {
      setTarget(current)
      setEdits(current.values)
    }
  }, [state.plugins, dialog, target, id, busy, edits])
  const [query, setQuery] = useState("")
  const [filter, setFilter] = useState("全部")
  const [source, setSource] = useState("")
  const [expanded, expand] = useState("")
  const label = (p: PluginInfo) =>
    p.error
      ? "异常"
      : p.development && !p.development.updatedAt
        ? "待同步"
        : p.running
          ? "运行中"
          : "已停用"
  const available = state.plugins.filter((p) =>
    models
      ? p.providers.length || p.manifest.modelProvider
      : (!source || (p.development ? "dev" : p.source ? "github" : "builtin") === source) &&
        [p.manifest.id, p.manifest.name, p.manifest.description, ...p.providers, ...p.bots]
          .join(" ")
          .toLowerCase()
          .includes(query.trim().toLowerCase()),
  )
  const list = available.filter((p) => filter === "全部" || label(p) === filter)
  const status = (
    <>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </>
  )
  const compatible =
    state.plugins.find(
      (p) => p.manifest.modelProvider === "multi" && p.manifest.settings && !p.source,
    ) ?? available.find((p) => p.manifest.settings)
  return (
    <section className="admin">
      <div className="line">
        <h1>
          {models ? "模型管理" : "插件管理"}
          <small>{models ? state.models.length : state.plugins.length}</small>
        </h1>
        <button
          className="primary"
          disabled={busy || (models && !compatible)}
          onClick={() => (models ? open("settings", compatible) : open("install"))}
        >
          <Plus />
          {models ? "配置服务" : "安装插件"}
        </button>
      </div>
      {!models && (
        <div className="pluginViews">
          <button
            aria-pressed={!market}
            onClick={() => {
              setMarket(false)
              open(undefined)
            }}
          >
            <Plug />
            已安装
          </button>
          <button
            aria-pressed={market}
            onClick={() => {
              setMarket(true)
              open(undefined)
            }}
          >
            <Store />
            插件市场
          </button>
        </div>
      )}
      {!dialog && status}
      {market && !models && (
        <Market
          busy={busy}
          plugins={state.plugins}
          review={review}
          manage={(id) => {
            setQuery(id)
            setFilter("全部")
            setSource("")
            setMarket(false)
            expand(id)
          }}
        />
      )}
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
      {!models && !market && (
        <div className="filters">
          <div className="segments">
            {["全部", "运行中", "已停用", "待同步", "异常"].map((name) => {
              const count = available.filter((p) => name === "全部" || label(p) === name).length
              if ((name === "异常" || name === "待同步") && !count && filter !== name) return null
              return (
                <button key={name} aria-pressed={filter === name} onClick={() => setFilter(name)}>
                  {name}
                  <small>{count}</small>
                </button>
              )
            })}
          </div>
          <label className="search">
            <Search />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索名称、ID 或描述"
            />
          </label>
          <select aria-label="插件来源" value={source} onChange={(e) => setSource(e.target.value)}>
            <option value="">全部来源</option>
            <option value="builtin">内置</option>
            <option value="github">GitHub</option>
            <option value="dev">开发</option>
          </select>
        </div>
      )}
      {(models || !market) && (
        <div className="registry">
          <div className="registryHead">
            <span>插件</span>
            <span className="identifier">标识符</span>
            <span className="origin">来源</span>
            <span>状态</span>
            <span>操作</span>
            <span>启用</span>
          </div>
          {list.map((p) => {
            const m = p.manifest
            const entryHash = m.files[pluginEntry(m)]
            const Icon =
              m.id === "chat"
                ? MessageSquare
                : m.id === "local"
                  ? Radio
                  : p.providers.length || m.modelProvider
                    ? Boxes
                    : Plug
            const details = expanded === m.id
            const modelNames = state.models.filter((model) =>
              p.providers.includes(model.split("/")[0]!),
            )
            return (
              <article className="card" key={m.id}>
                <div className="registryRow">
                  <button
                    className="identity"
                    onClick={() => expand(details ? "" : m.id)}
                    aria-expanded={details}
                    title="查看插件详情"
                  >
                    <ChevronRight />
                    <span className="badge" data-kind={m.id}>
                      <PluginIcon src={iconUrl(m)}>
                        <Icon />
                      </PluginIcon>
                    </span>
                    <span className="grow">
                      <strong>{m.name}</strong>
                      <small>v{m.version}</small>
                      <span className="summary">{m.description}</span>
                    </span>
                  </button>
                  <code className="identifier" title={m.id}>
                    {m.id}
                  </code>
                  <span className="origin">
                    {p.development ? <CodeXml /> : p.source ? <Cloud /> : <Package />}
                    {p.development ? "开发" : p.source ? "GitHub" : "内置"}
                  </span>
                  <span className={"health " + (p.error ? "failed" : p.running ? "running" : "")}>
                    {label(p)}
                  </span>
                  <div className="tools">
                    {(m.settings || p.extensions.some((e) => e.slot === "settings")) && (
                      <button
                        disabled={busy}
                        title="设置"
                        aria-label="设置"
                        onClick={() => open("settings", p)}
                      >
                        <Settings2 />
                      </button>
                    )}
                    {p.enabled && (
                      <button
                        title="重载"
                        aria-label="重载"
                        disabled={busy}
                        onClick={() =>
                          run(() => client.plugins.reload(m.id), m.name + " 已重新加载")
                        }
                      >
                        <RefreshCw />
                      </button>
                    )}
                    {(p.source || p.development) && (
                      <>
                        {p.development ? (
                          <button
                            title="开发令牌"
                            aria-label="开发令牌"
                            disabled={busy}
                            onClick={() => open("development", p)}
                          >
                            <KeyRound />
                          </button>
                        ) : (
                          <button
                            title="更新"
                            aria-label="更新"
                            disabled={busy}
                            onClick={() => open("install", p)}
                          >
                            <ArrowUpCircle />
                          </button>
                        )}
                        <button
                          title="卸载"
                          aria-label="卸载"
                          disabled={busy}
                          onClick={() => open("delete", p)}
                        >
                          <Trash2 />
                        </button>
                      </>
                    )}
                  </div>
                  <button
                    role="switch"
                    aria-label={m.name}
                    aria-checked={p.enabled}
                    disabled={busy || !!(p.development && !p.development.updatedAt)}
                    onClick={() =>
                      run(
                        () => client.plugins[p.enabled ? "disable" : "enable"](m.id),
                        p.enabled ? "已停用 " + m.name : "已启用 " + m.name,
                      )
                    }
                  >
                    <span />
                  </button>
                </div>
                {p.error && <p role="alert">{p.error}</p>}
                {details && (
                  <dl>
                    <dt>插件 ID</dt>
                    <dd>
                      {m.id} · API v{m.api} · {p.development ? "开发" : (p.source ?? "内置")}
                    </dd>
                    {p.development && (
                      <>
                        <dt>开发同步</dt>
                        <dd>
                          {p.development.authorized ? "令牌有效" : "令牌已撤销"} ·{" "}
                          {p.development.updatedAt
                            ? "上次同步 " + new Date(p.development.updatedAt).toLocaleString()
                            : "等待首次同步"}
                        </dd>
                      </>
                    )}
                    <dt>说明</dt>
                    <dd>{m.description}</dd>
                    {!!modelNames.length && (
                      <>
                        <dt>模型</dt>
                        <dd>{modelNames.join("、")}</dd>
                      </>
                    )}
                    {!!p.bots.length && (
                      <>
                        <dt>机器人</dt>
                        <dd>{p.bots.join("、")}</dd>
                      </>
                    )}
                    {!!p.extensions.length && (
                      <>
                        <dt>扩展</dt>
                        <dd>{p.extensions.map((e) => e.title + " (" + e.slot + ")").join("、")}</dd>
                      </>
                    )}
                    {entryHash && (
                      <>
                        <dt>SHA-256</dt>
                        <dd>{entryHash}</dd>
                      </>
                    )}
                  </dl>
                )}
              </article>
            )
          })}
          {!list.length && (
            <div className="empty">
              没有匹配的插件
              <button
                onClick={() => {
                  setQuery("")
                  setSource("")
                  setFilter("全部")
                }}
              >
                重置筛选
              </button>
            </div>
          )}
        </div>
      )}
      {dialog && (
        <Dialog
          close={() => {
            if (!busy) open(undefined)
          }}
          title={
            dialog === "development"
              ? target
                ? "开发令牌 · " + target.manifest.name
                : "安装插件"
              : dialog === "install"
                ? target
                  ? "更新插件"
                  : "安装插件"
                : target!.manifest.name
          }
        >
          {!target && !listing && (
            <div className="segments installModes">
              <button
                type="button"
                aria-pressed={dialog === "install"}
                disabled={busy}
                onClick={() => open("install")}
              >
                <Cloud />
                GitHub 安装
              </button>
              <button
                type="button"
                aria-pressed={dialog === "development"}
                disabled={busy}
                onClick={() => open("development")}
              >
                <CodeXml />
                开发调试
              </button>
            </div>
          )}
          {dialog === "development" ? (
            <>
              <Development target={target} busy={busy} run={run} close={() => open(undefined)} />
              {status}
            </>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                if (dialog === "settings" && id)
                  run(
                    async () => {
                      await client.settings.update(id, edits, target?.settingsRevision)
                      if (models && !target?.enabled) await client.plugins.enable(id)
                    },
                    models ? "已保存并启用服务" : "设置已保存",
                  )
                if (dialog === "delete" && id) run(() => client.plugins.uninstall(id), "已卸载插件")
                if (dialog === "install") {
                  if (listing && target) {
                    const current = state.plugins.find((p) => p.manifest.id === listing.id)
                    if (
                      current?.settingsRevision !== target.settingsRevision ||
                      current.source !== target.source
                    ) {
                      setError("插件已变化，请关闭窗口并重新检查更新")
                      return
                    }
                  }
                  if (!preview)
                    run(async () => {
                      setPreview(await client.plugins.preview(url))
                    }, "")
                  else
                    run(
                      () =>
                        target
                          ? client.plugins.update(target.manifest.id, url, preview.digest)
                          : client.plugins.install(url, preview.digest),
                      target ? "插件已更新" : "安装成功，配置后可启用插件",
                    )
                }
              }}
            >
              {dialog === "settings" && target && (
                <SettingsForm
                  entries={extensionList([target])}
                  settings={{
                    get: (key) => edits[key] ?? target.values[key] ?? "",
                    set: (key, value) => setEdits((old) => ({ ...old, [key]: value })),
                  }}
                >
                  <Fields
                    plugin={target.manifest.id}
                    schema={target.manifest.settings ?? {}}
                    values={edits}
                    change={setEdits}
                  />
                </SettingsForm>
              )}
              {dialog === "delete" && <p>将停止插件并删除安装包及配置。插件存储的数据会保留。</p>}
              {dialog === "install" && (
                <>
                  <label>
                    GitHub Raw 清单地址
                    <input
                      type="url"
                      placeholder="https://raw.githubusercontent.com/…/manifest.json"
                      readOnly={!!listing}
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
                        {preview.manifest.name} · {target && "v" + target.manifest.version + " → "}v
                        {preview.manifest.version}
                      </strong>
                      <p>
                        {preview.manifest.id} · {preview.manifest.description}
                      </p>
                      <small>SHA-256 · {preview.digest}</small>
                      {listing && (
                        <p>
                          {target?.enabled
                            ? "更新后会立即重载运行中的插件。"
                            : target
                              ? "更新后插件保持停用。"
                              : "安装后默认停用，可在已安装列表中启用。"}
                        </p>
                      )}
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
          )}
        </Dialog>
      )}
    </section>
  )
}
