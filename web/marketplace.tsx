import { useEffect, useState, useRef } from "react"
import {
  ArrowUpCircle,
  Download,
  ExternalLink,
  Package,
  RefreshCw,
  Search,
  Check,
} from "lucide-react"
import type { Marketplace, MarketEntry, PluginInfo } from "../src/sdk"
import { client, iconUrl } from "./api"
import { PluginIcon } from "./plugin-icon"
import { marketFilter, sameSource } from "../src/market-query"

const labels = ["全部", "未安装", "可更新", "已安装"] as const
type Filter = (typeof labels)[number]

export function Market({
  plugins,
  busy,
  review,
  manage,
}: {
  plugins: PluginInfo[]
  busy: boolean
  review: (entry: MarketEntry, installed?: PluginInfo) => void
  manage: (id: string) => void
}) {
  const [catalog, setCatalog] = useState<Marketplace>()
  const [filter, select] = useState<Filter>("全部")
  const [query, search] = useState("")
  const [loading, load] = useState(true)
  const [error, report] = useState("")
  const sequence = useRef(0)
  const installed = JSON.stringify(
    plugins.map((p) => [p.manifest.id, p.source, p.manifest.version, p.settingsRevision]),
  )
  async function reload(refresh = false) {
    const n = ++sequence.current
    load(true)
    report("")
    try {
      const next = await client.plugins.marketplace({ refresh })
      if (n === sequence.current) setCatalog(next)
    } catch (e) {
      if (n === sequence.current) report((e as Error).message)
    } finally {
      if (n === sequence.current) load(false)
    }
  }
  useEffect(() => {
    void reload()
    return () => {
      sequence.current++
    }
  }, [installed])
  const results = (catalog?.entries ?? []).filter(marketFilter(query))
  function matches(m: MarketEntry, f: Filter) {
    return (
      f === "全部" ||
      (f === "已安装"
        ? !!m.installedVersion
        : f === "未安装"
          ? !m.installedVersion
          : m.status === "update")
    )
  }
  const rows = results.filter((m) => matches(m, filter))
  return (
    <div className="market" aria-busy={loading}>
      <div className="filters">
        <div className="segments">
          {labels.map((f) => (
            <button key={f} aria-pressed={filter === f} onClick={() => select(f)}>
              {f}
              <small>{results.filter((m) => matches(m, f)).length}</small>
            </button>
          ))}
        </div>
        <label className="search">
          <Search />
          <input
            type="search"
            aria-label="搜索插件市场"
            maxLength={120}
            placeholder="名称、标签、ID 或作者"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        <button className="marketRefresh" disabled={busy || loading} onClick={() => reload(true)}>
          <RefreshCw />
          {loading ? "检查中…" : "检查更新"}
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {catalog && catalog.index !== "github" && (
        <div className="marketHint" role="status">
          暂时无法获取远程索引，正在使用
          {catalog.index === "cached" ? "上次成功加载的" : "随应用提供的"}
          索引。版本以各仓库的清单为准。
        </div>
      )}
      {loading && !catalog && (
        <div className="empty" role="status">
          正在获取市场索引并检查插件版本…
        </div>
      )}
      {catalog && (
        <div className="registry">
          {rows.map((m) => {
            const current = plugins.find((p) => p.manifest.id === m.id)
            const [, author, repo] = new URL(m.source).pathname.split("/")
            const update = m.status === "update"
            const actionable = update || m.status === "available"
            return (
              <article key={m.id} className="marketRow">
                <span className="badge">
                  <PluginIcon
                    src={
                      current?.source && sameSource(current.source, m.source)
                        ? iconUrl(current.manifest)
                        : undefined
                    }
                  >
                    <Package />
                  </PluginIcon>
                </span>
                <div className="marketInfo">
                  <div className="marketName">
                    <strong>{m.name}</strong>
                    <code>{m.id}</code>
                    <a
                      href={"https://github.com/" + author + "/" + repo}
                      target="_blank"
                      rel="noreferrer"
                      title="查看源代码"
                    >
                      {author}
                      <ExternalLink size={12} />
                    </a>
                  </div>
                  <div className="marketDesc">{m.description}</div>
                  <div className="marketTags">
                    {m.tags.map((tag) => (
                      <button key={tag} onClick={() => search(tag)}>
                        {tag}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="marketState">
                  {m.latest && (
                    <span>
                      {update && m.installedVersion !== m.latest.version
                        ? "v" + m.installedVersion + " → "
                        : ""}
                      v{m.latest.version}
                    </span>
                  )}
                  {update && m.installedVersion === m.latest?.version && (
                    <small>同版本清单已变更</small>
                  )}
                  {m.status === "installed" && (
                    <small>
                      <Check size={13} />
                      已是最新
                    </small>
                  )}
                  {m.status === "newer" && <small>本地版本更高</small>}
                  {m.status === "conflict" && <small>同名插件来源不同</small>}
                  {m.error && <small role="alert">{m.error}</small>}
                </div>
                <div className="marketAction">
                  {actionable ? (
                    <button
                      className="primary"
                      disabled={loading || busy}
                      onClick={() => review(m, current)}
                    >
                      {update ? <ArrowUpCircle /> : <Download />}
                      {update ? "更新" : "安装"}
                    </button>
                  ) : current ? (
                    <button onClick={() => manage(m.id)}>管理</button>
                  ) : (
                    <button disabled={busy || loading} onClick={() => reload(true)}>
                      重试
                    </button>
                  )}
                </div>
              </article>
            )
          })}
          {!rows.length && (
            <div className="empty">
              没有匹配的市场插件
              <button
                onClick={() => {
                  select("全部")
                  search("")
                }}
              >
                重置筛选
              </button>
            </div>
          )}
        </div>
      )}
      {catalog && (
        <div className="marketFoot">
          <span>共 {rows.length} 个插件</span>
          <span>上次检查 {new Date(catalog.checkedAt).toLocaleTimeString()}</span>
        </div>
      )}
    </div>
  )
}
