import { useEffect, useState } from "react"
import { RefreshCw, Download } from "lucide-react"
import type { HostUpdate } from "../src/sdk"
import { client } from "./api"

export function Update({ dirty }: { dirty: boolean }) {
  const [status, set] = useState<HostUpdate>()
  const [pending, busy] = useState(false)
  const [notice, report] = useState("")
  const release = status?.release
  const running = status?.phase === "downloading" || status?.phase === "restarting"

  useEffect(() => {
    if (status && !running) return
    let stopped = false
    let timer: ReturnType<typeof setTimeout>
    let failures = 0
    async function poll() {
      try {
        const result = await client.call<HostUpdate>("webui", "update-status")
        if (stopped) return
        set(result)
        failures = 0
        report("")
        if (result.phase !== "downloading" && result.phase !== "restarting") return
      } catch {
        if (stopped) return
        if (!running || ++failures >= 60) {
          report("暂时无法获取更新状态，请检查主程序日志并刷新页面。")
          return
        }
        report("等待主程序重新连接…")
      }
      timer = setTimeout(poll, 1000)
    }
    void poll()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [running, !!status])

  async function request(install: boolean) {
    if (
      install &&
      (!release ||
        !confirm(
          "确定更新到 Pi Bot v" +
            release.version +
            "？\n\n请先备份数据。重启将保留数据目录，中断正在进行的任务和对话，所有浏览器都需要重新登录。",
        ))
    )
      return
    busy(true)
    report("")
    try {
      const result = await client.call<HostUpdate>(
        "webui",
        install ? "install-update" : "check-update",
        install ? { version: release!.version, digest: release!.digest } : undefined,
      )
      set(result)
      if (!result.release) report("已是最新版本")
    } catch (err) {
      report((err as Error).message)
    } finally {
      busy(false)
    }
  }

  return (
    <section className="host-update">
      <div className="line">
        <strong>Pi Bot 主程序 {status && "v" + status.current}</strong>
        <button type="button" disabled={pending || running} onClick={() => request(false)}>
          <RefreshCw />
          {pending ? "处理中…" : "检查更新"}
        </button>
      </div>
      {release && !running && (
        <>
          <div className="line">
            <a
              href={"https://github.com/Jel1ySpot/pi-bot/releases/tag/" + release.tag}
              target="_blank"
              rel="noreferrer"
            >
              v{release.version} 发布说明 · {(release.size / 1048576).toFixed(1)} MiB
            </a>
            <button
              className="primary"
              type="button"
              disabled={pending || dirty}
              onClick={() => request(true)}
            >
              <Download />
              更新并重启
            </button>
          </div>
          <small>SHA-256 · {release.digest}</small>
          {dirty && <p>请先保存应用设置。</p>}
        </>
      )}
      <p role="status">
        {notice || (running ? "正在下载并校验，完成后会自动重启。请稍后重新登录。" : status?.error)}
      </p>
    </section>
  )
}
