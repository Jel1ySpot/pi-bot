import { useEffect, useState } from "react"
import {
  Activity,
  ArrowUpRight,
  Boxes,
  Bot,
  ChevronRight,
  Clock3,
  Cpu,
  HardDrive,
  MemoryStick,
  MessagesSquare,
  type LucideIcon,
} from "lucide-react"
import { client, type State } from "./api"
import type { HostMonitor, PluginInfo } from "../src/sdk"

type Samples = HostMonitor["samples"]
const number = (value?: number | null) => (value == null ? "—" : value.toFixed(1))
export const clock = (ms: number) => new Date(ms).toTimeString().slice(0, 8)
function uptime(seconds: number) {
  const days = Math.floor(seconds / 86400)
  return (days ? days + " 天 " : "") + new Date(seconds * 1000).toISOString().slice(11, 19)
}

function Metric({
  icon: Icon,
  title,
  value,
  unit,
  detail,
}: {
  icon: LucideIcon
  title: string
  value: string
  unit?: string
  detail: string
}) {
  return (
    <div className="metric panel">
      <div className="metricTitle">
        <span className="metricIcon">
          <Icon />
        </span>
        {title}
      </div>
      <div className="measurement">
        {value} {unit && value !== "—" && <span>{unit}</span>}
      </div>
      <small>{detail}</small>
    </div>
  )
}

const series = ["cpu", "memory"] as const
function Trend({ samples }: { samples: Samples }) {
  const [minutes, range] = useState(5)
  const [position, hover] = useState<number>()
  const end = samples.at(-1)!.time
  const data = samples.filter((p) => end - p.time <= minutes * 60000)
  const start = data[0]!.time
  const peak = Math.max(...data.map((p) => Math.max(p.cpu ?? 0, p.memory)))
  const ceiling = Math.max(20, Math.ceil(peak / 20) * 20)
  const y = (percent: number) => (100 * percent) / ceiling
  const x = (time: number) => (end === start ? 100 : (100 * (time - start)) / (end - start))
  const point =
    position == null
      ? undefined
      : data.reduce((a, b) =>
          Math.abs(x(a.time) - position) < Math.abs(x(b.time) - position) ? a : b,
        )
  return (
    <section className="panel trend">
      <div className="panelTitle">
        <h2>资源趋势</h2>
        <div className="ranges" aria-label="趋势时间范围">
          {[1, 5, 15].map((m) => (
            <button key={m} aria-pressed={m === minutes} onClick={() => range(m)}>
              {m} 分钟
            </button>
          ))}
        </div>
      </div>
      <div className="keys">
        <span className="cpu">CPU 使用率</span>
        <span className="memory">内存使用率</span>
      </div>
      <div
        className="plot"
        onPointerLeave={() => hover(undefined)}
        onPointerMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect()
          hover((100 * (e.clientX - rect.left)) / rect.width)
        }}
      >
        {[100, 75, 50, 25, 0].map((n) => (
          <div className="gridLine" key={n} style={{ bottom: n + "%" }}>
            <span>{(n * ceiling) / 100}%</span>
          </div>
        ))}
        {data.length < 2 ? (
          <div className="collecting">
            <Activity />
            正在采集趋势数据…
          </div>
        ) : (
          <svg
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            role="img"
            aria-label="主机 CPU 和内存使用率趋势"
          >
            {series.map((key) => {
              let line = "",
                area = "",
                first = 0
              data.forEach((p, i) => {
                const value = p[key]
                if (value == null) return
                const left = x(p.time)
                const move = data[i - 1]?.[key] == null
                if (move) first = left
                const command = (move ? "M" : "L") + left + " " + (100 - y(value))
                line += command
                area += command
                if (data[i + 1]?.[key] == null) area += "V100H" + first + "Z"
              })
              return (
                <g className={key} key={key}>
                  <defs>
                    <linearGradient id={key} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0" stopColor="currentColor" stopOpacity=".18" />
                      <stop offset="1" stopColor="currentColor" stopOpacity=".015" />
                    </linearGradient>
                  </defs>
                  <path d={area} fill={"url(#" + key + ")"} />
                  <path
                    d={line}
                    stroke="currentColor"
                    fill="none"
                    strokeWidth="2.3"
                    strokeLinejoin="round"
                    vectorEffect="non-scaling-stroke"
                  />
                </g>
              )
            })}
          </svg>
        )}
        {data.length > 1 &&
          series.map((key) => {
            const value = (point ?? data.at(-1)!)[key]
            return (
              value != null && (
                <i
                  key={key}
                  className={key}
                  style={{ bottom: y(value) + "%", left: x(point?.time ?? end) + "%" }}
                />
              )
            )
          })}
        {point && data.length > 1 && (
          <div className="crosshair" style={{ left: x(point.time) + "%" }}>
            <div style={x(point.time) > 50 ? { right: 8 } : { left: 8 }}>
              <strong>{clock(point.time)}</strong>
              <div>
                CPU　{number(point.cpu)}
                {point.cpu != null && "%"}
              </div>
              <div>内存　{number(point.memory)}%</div>
            </div>
          </div>
        )}
        <div className="ticks">
          {data.length > 1 &&
            [0, 1, 2, 3, 4].map((i) => (
              <span key={i}>{clock(start + ((end - start) * i) / 4)}</span>
            ))}
        </div>
      </div>
    </section>
  )
}

function Plugins({ plugins, open }: { plugins: PluginInfo[]; open: () => void }) {
  const total = plugins.length
  const failed = plugins.filter((p) => p.error).length
  const running = plugins.filter((p) => p.running && !p.error).length
  const split = (100 * running) / (total || 1),
    stop = 100 - (100 * failed) / (total || 1)
  return (
    <section className="panel pluginStats">
      <div className="panelTitle">
        <h2>插件状态</h2>
        <button onClick={open}>
          管理插件
          <ArrowUpRight />
        </button>
      </div>
      <div className="distribution">
        <div
          className="ring"
          style={{
            background: `conic-gradient(var(--blue) ${split}%, var(--inactive) 0 ${stop}%, var(--unhealthy) 0)`,
          }}
        >
          <div>
            <strong>{total}</strong>
            <small>插件总数</small>
          </div>
        </div>
        <div className="legend">
          <div>
            运行中<strong>{running}</strong>
          </div>
          <div>
            未运行<strong>{total - running - failed}</strong>
          </div>
          <div>
            异常<strong>{failed}</strong>
          </div>
        </div>
      </div>
    </section>
  )
}

export function Dashboard({
  state,
  model,
  latency,
  navigate,
}: {
  state: State
  model: string
  latency?: number
  navigate: (tab: string) => void
}) {
  const [monitor, set] = useState<HostMonitor>()
  const [failed, fail] = useState(false)
  const webui = state.plugins.find((p) => p.manifest.id === "webui" && !p.source && !p.development)
  useEffect(() => {
    if (!webui?.running) return
    let cancelled = false
    client
      .call<HostMonitor>("webui", "monitor")
      .then((data) => {
        if (!cancelled) {
          set(data)
          fail(false)
        }
      })
      .catch(() => {
        if (!cancelled) fail(true)
      })
    return () => {
      cancelled = true
    }
  }, [webui])
  const ready = state.preferences !== undefined
  const host = webui?.running && !failed ? monitor : undefined
  const current = host?.samples.at(-1)
  const bots = state.plugins.flatMap((p) => p.bots)
  const inbox = state.plugins.some(
    (p) => p.manifest.id === "bot-inbox" && p.extensions.some((e) => e.id === "messages"),
  )
  return (
    <div className="scroll dashboard">
      <div className="overview">
        {ready && (!webui?.running || failed) && (
          <div className="monitorNote">
            {webui?.running
              ? "暂时无法获取主机指标，将在下次刷新时重试。"
              : "启用 WebUI 插件后可查看主机指标。"}
            <button onClick={() => navigate("plugins")}>
              插件管理
              <ChevronRight />
            </button>
          </div>
        )}
        <div className="metrics">
          <Metric
            icon={Cpu}
            title="CPU 使用率"
            value={number(current?.cpu)}
            unit="%"
            detail={host ? host.cores + " 个逻辑核心" : "主机 CPU"}
          />
          <Metric
            icon={MemoryStick}
            title="内存使用率"
            value={number(current?.memory)}
            unit="%"
            detail={
              host && current
                ? number((host.total * current.memory) / 100 / 2 ** 30) +
                  " / " +
                  number(host.total / 2 ** 30) +
                  " GiB"
                : "主机内存"
            }
          />
          <Metric
            icon={HardDrive}
            title="进程内存"
            value={host ? number(host.rss / 2 ** 20) : "—"}
            unit="MiB"
            detail={host ? "堆已用 " + number(host.heap / 2 ** 20) + " MiB" : "常驻内存 (RSS)"}
          />
          <Metric
            icon={Clock3}
            title="运行时长"
            value={host ? uptime(host.uptime) : "—"}
            detail={host ? "Pi Bot v" + host.version : "Pi Bot"}
          />
        </div>
        <div className="dashboardGrid">
          {host ? (
            <Trend samples={host.samples} />
          ) : (
            <section className="panel">
              <h2>资源趋势</h2>
              <div className="empty">
                {!ready || (webui?.running && !failed) ? "正在加载…" : "主机指标不可用"}
              </div>
            </section>
          )}
          {ready ? (
            <Plugins plugins={state.plugins} open={() => navigate("plugins")} />
          ) : (
            <section className="panel">
              <h2>插件状态</h2>
            </section>
          )}
          <section className="panel services">
            <h2>工作台概况</h2>
            <button onClick={() => navigate("models")}>
              <Boxes />
              可用模型<strong>{ready ? state.models.length : "—"}</strong>
              <small>{model || "暂无模型"}</small>
              <ChevronRight />
            </button>
            <button onClick={() => navigate("chat")}>
              <MessagesSquare />
              历史会话<strong>{ready ? state.threads.length : "—"}</strong>
              <small>进入对话</small>
              <ChevronRight />
            </button>
            <button onClick={() => navigate(inbox ? "bot-inbox/messages" : "plugins")}>
              <Bot />
              注册机器人<strong>{ready ? bots.length : "—"}</strong>
              <small>{inbox ? "消息中心" : "管理插件"}</small>
              <ChevronRight />
            </button>
          </section>
          <section className="panel environment">
            <h2>系统信息</h2>
            <dl>
              <div>
                <dt>运行环境</dt>
                <dd>{host?.runtime ?? "—"}</dd>
              </div>
              <div>
                <dt>系统架构</dt>
                <dd>{host?.platform ?? "—"}</dd>
              </div>
              <div title="浏览器请求工作台状态的往返耗时">
                <dt>接口延迟</dt>
                <dd>{latency == null ? "—" : latency + " ms"}</dd>
              </div>
            </dl>
          </section>
        </div>
      </div>
    </div>
  )
}
