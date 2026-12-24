import { useEffect, useState } from "react"
import { Pause, Play, RefreshCw } from "lucide-react"
import { logLevels, type Client, type HostLogs, type LogLevel } from "../src/sdk"

function timestamp(time: number) {
  const date = new Date(time)
  return date.toTimeString().slice(0, 8) + "." + String(date.getMilliseconds()).padStart(3, "0")
}

export function Logs({ client, plugin }: { client: Client; plugin: string }) {
  const [data, setData] = useState<HostLogs>()
  const [failure, fail] = useState("")
  const [level, selectLevel] = useState<LogLevel | "">("")
  const [source, selectSource] = useState("")
  const [limit, setLimit] = useState(100)
  const [paused, pause] = useState(false)
  const [revision, refresh] = useState(0)
  const [loading, load] = useState(false)

  useEffect(() => {
    let closed = false
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      load(true)
      try {
        const result = await client.call<HostLogs>(plugin, "logs", { limit })
        if (closed) return
        fail(result.failure ?? "")
        setData(result)
      } catch {
        if (!closed) {
          setData(undefined)
          fail("无法读取运行日志，请刷新重试。")
        }
      } finally {
        if (!closed) {
          load(false)
          if (!paused) timer = setTimeout(poll, 3000)
        }
      }
    }
    void poll()
    return () => {
      closed = true
      clearTimeout(timer)
    }
  }, [client, plugin, paused, limit, revision])

  const entries = data?.entries ?? []
  const sources = [...new Set(entries.map((entry) => entry.source))]
  if (source && !sources.includes(source)) sources.push(source)
  const scoped = source ? entries.filter((entry) => entry.source === source) : entries
  const rows = level ? scoped.filter((entry) => entry.level === level) : scoped
  const settings = data?.settings
  return (
    <div className="runtimeLogs">
      <div className="line">
        <h1>运行日志</h1>
        <div className="grow" />
        <small>{paused ? "已暂停" : "每 3 秒刷新"}</small>
        <button onClick={() => pause(!paused)}>
          {paused ? <Play /> : <Pause />}
          {paused ? "继续" : "暂停"}
        </button>
        <button title="立即刷新" disabled={loading} onClick={() => refresh(revision + 1)}>
          <RefreshCw />
        </button>
      </div>
      <p>
        pi-bot.log
        {settings &&
          " · 最低等级 " +
            settings.level.toUpperCase() +
            " · 上限 " +
            settings.maxFileMB +
            " MiB · " +
            (settings.keepBackups ? "备份保留 " + settings.days + " 天" : "不保留备份")}
      </p>
      <div className="filters">
        <div className="segments" role="group" aria-label="日志等级">
          {(["", ...logLevels] as const).map((value) => (
            <button key={value} aria-pressed={level === value} onClick={() => selectLevel(value)}>
              {value && <i data-level={value} />}
              {value.toUpperCase() || "全部"}
              <small>
                {value ? scoped.filter((entry) => entry.level === value).length : scoped.length}
              </small>
            </button>
          ))}
        </div>
        <select
          aria-label="日志来源"
          value={source}
          onChange={(event) => selectSource(event.target.value)}
        >
          <option value="">全部来源</option>
          {sources.sort().map((id) => (
            <option key={id} value={id}>
              {id === "$runtime" ? "宿主" : id}
            </option>
          ))}
        </select>
        <select
          aria-label="最近条数"
          value={limit}
          onChange={(event) => setLimit(Number(event.target.value))}
        >
          {[50, 100, 200, 500, 1000].map((n) => (
            <option key={n} value={n}>
              最近 {n} 条
            </option>
          ))}
        </select>
      </div>
      {failure && <p role="alert">{failure}</p>}
      <div className="logTable">
        <div className="logColumns" aria-hidden="true">
          <span>时间</span>
          <span>等级</span>
          <span>来源</span>
          <span>消息</span>
        </div>
        {rows.map(({ time, level, source, message }, index) => (
          <div className="logColumns" key={index}>
            <time title={new Date(time).toLocaleString()}>{timestamp(time)}</time>
            <b data-level={level}>{level.toUpperCase()}</b>
            <span>{source === "$runtime" ? "宿主" : source}</span>
            <span>{message}</span>
          </div>
        ))}
        {!rows.length && (
          <div className="logEmpty">
            {!data && !failure
              ? "正在读取日志…"
              : failure
                ? "日志暂不可用"
                : !entries.length
                  ? "主文件暂无日志"
                  : "最近 " + entries.length + " 条中没有匹配的日志"}
          </div>
        )}
      </div>
    </div>
  )
}
