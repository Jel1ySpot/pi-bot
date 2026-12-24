import {
  appendFileSync,
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"
import { logLevels, type HostLogs, type LogEntry, type Logger, type LogLevel } from "./sdk"
import { object } from "./settings"

const main = "pi-bot.log"
const archive = /^pi-bot-(\d{4}-\d{2}-\d{2})\.(\d{3,})\.log$/

function dateKey(date: Date) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-")
}

function fileInfo(path: string) {
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.nlink > 1) throw Error("无效的日志文件")
  return stat
}

// Read backwards in chunks, stopping at the requested line or the maximum encoded size.
// Split on LF bytes before decoding so a chunk boundary never breaks a UTF-8 character.
function tail(path: string, limit: number): LogEntry[] {
  let end = fileInfo(path).size
  const floor = Math.max(0, end - (limit + 1) * 16384)
  const entries: LogEntry[] = []
  const fd = openSync(path, "r")
  let remainder = Buffer.alloc(0)
  try {
    while (end > floor && entries.length < limit) {
      const start = Math.max(floor, end - 65536)
      const chunk = Buffer.alloc(end - start)
      let offset = 0
      while (offset < chunk.length) {
        const count = readSync(fd, chunk, offset, chunk.length - offset, start + offset)
        if (!count) throw Error("读取日志失败")
        offset += count
      }
      end = start
      const data = Buffer.concat([chunk, remainder])
      let right = data.length
      for (let i = right - 1; i >= (start ? 0 : -1) && entries.length < limit; i--) {
        if (i !== -1 && data[i] !== 10) continue
        if (right > i + 1) {
          try {
            const { time, source, level, message } = JSON.parse(data.toString("utf8", i + 1, right))
            if (
              Number.isSafeInteger(time) &&
              typeof source === "string" &&
              logLevels.includes(level) &&
              typeof message === "string"
            )
              entries.push({ time, source, level, message })
          } catch {
            // Ignore a partial record after an interrupted write.
          }
        }
        right = i
      }
      remainder = data.subarray(0, Math.min(right, 16384))
    }
  } finally {
    closeSync(fd)
  }
  return entries
}

export class Logs {
  private day = ""
  private settings!: HostLogs["settings"]
  private protectedValues: string[] = []
  private failure?: string
  private retryAt = 0
  private timer?: ReturnType<typeof setTimeout>
  private closed = false
  private path: string
  constructor(
    private dir: string,
    private redact = (message: string) => message,
  ) {
    this.path = join(dir, main)
  }

  configure(settings: HostLogs["settings"], protectedValues: string[]) {
    this.settings = settings
    this.protectedValues = protectedValues.filter(Boolean)
    this.maintain()
  }

  private get limit() {
    return this.settings.maxFileMB * 1024 * 1024
  }

  private rotate(day: string) {
    if (this.settings.keepBackups) {
      let next = 1
      for (const file of readdirSync(this.dir)) {
        const match = file.match(archive)
        if (match?.[1] === day) next = Math.max(next, Number(match[2]) + 1)
      }
      if (!Number.isSafeInteger(next)) throw Error("日志分卷序号无效")
      const name = "pi-bot-" + day + "." + String(next).padStart(3, "0") + ".log"
      renameSync(this.path, join(this.dir, name))
    } else unlinkSync(this.path)
    this.createMain()
  }

  private createMain() {
    writeFileSync(this.path, "", { flag: "wx", mode: 0o600 })
  }

  private unavailable() {
    if (!this.failure) console.error("日志文件操作失败，请检查数据目录权限和磁盘空间")
    this.failure = "日志文件操作失败，请检查数据目录权限和磁盘空间。"
    this.retryAt = Date.now() + 30000
  }

  private maintain() {
    clearTimeout(this.timer)
    const now = new Date()
    this.day = dateKey(now)
    const midnight = new Date(now)
    midnight.setHours(24, 0, 0, 0)
    this.timer = setTimeout(() => this.maintain(), midnight.getTime() - now.getTime())
    this.timer.unref()
    const cutoff = new Date(now)
    cutoff.setDate(now.getDate() - this.settings.days)
    const earliest = dateKey(cutoff)
    try {
      mkdirSync(this.dir, { recursive: true, mode: 0o700 })
      if (!lstatSync(this.dir).isDirectory()) throw Error("无效的日志目录")
      if (readdirSync(this.dir).includes(main)) {
        const stat = fileInfo(this.path)
        const day = dateKey(new Date(stat.mtimeMs))
        if (stat.size && (day < this.day || stat.size > this.limit)) this.rotate(day)
      } else this.createMain()
      for (const name of readdirSync(this.dir)) {
        const day = name.match(archive)?.[1]
        if (day && day < earliest) unlinkSync(join(this.dir, name))
      }
      this.failure = undefined
    } catch {
      this.unavailable()
    }
  }

  close() {
    this.closed = true
    clearTimeout(this.timer)
  }

  logger(source: string, signal?: AbortSignal, secrets: string[] = []): Logger {
    const write = (level: LogLevel) => (message: string) => {
      if (
        this.closed ||
        signal?.aborted ||
        typeof message !== "string" ||
        logLevels.indexOf(level) < logLevels.indexOf(this.settings.level)
      )
        return
      message = message.length > 8192 ? "[日志过长，已省略]" : this.redact(message)
      if (
        secrets.some((s) => message.includes(s)) ||
        this.protectedValues.some((s) => message.includes(s))
      )
        message = "[含敏感配置，已隐藏]"
      message = message
        .replace(
          /(?:bearer|basic)\s+\S+|(?:https?|socks5?h?):\/\/[^\s/]*@[^\s]+|(?<![\w-])[\w-]{43}(?![\w-])/gi,
          "[已隐藏]",
        )
        .replace(
          /((?:password|token|secret|api[_-]?key|cookie|authorization)["']?\s*[:=]\s*).*/gi,
          "$1[已隐藏]",
        )
        .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "")
      if (message.length > 2048) message = message.slice(0, 2047) + "…"
      const time = Date.now()
      if (dateKey(new Date(time)) !== this.day || (this.failure && time >= this.retryAt))
        this.maintain()
      if (level === "warn" || level === "error") console[level]("[" + source + "]", message)
      if (this.failure) return
      try {
        const line = JSON.stringify({ time, level, source, message }) + "\n"
        const bytes = Buffer.byteLength(line)
        if (fileInfo(this.path).size + bytes > this.limit) this.rotate(this.day)
        appendFileSync(this.path, line, { mode: 0o600 })
      } catch {
        this.unavailable()
      }
    }
    return {
      debug: write("debug"),
      info: write("info"),
      warn: write("warn"),
      error: write("error"),
    }
  }

  read(body?: unknown): HostLogs {
    if (body != null && (!object(body) || Object.keys(body).some((k) => k !== "limit")))
      throw Error("无效的日志查询")
    const limit = body == null || body.limit === undefined ? 100 : body.limit
    if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1 || limit > 1000)
      throw Error("日志条数应为 1 至 1000 的整数")
    if (!this.closed && this.failure && Date.now() >= this.retryAt) this.maintain()
    let entries: LogEntry[] = []
    try {
      if (!this.failure) entries = tail(this.path, limit)
    } catch {
      this.unavailable()
    }
    return { entries, settings: { ...this.settings }, failure: this.failure }
  }
}
