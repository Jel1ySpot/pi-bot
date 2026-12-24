import type { Database } from "./sqlite"
import type { ScheduledJob, Scheduler, TimerCallback, JobHandler, Logger } from "./sdk"
import { check, identifier } from "./packages"

function timestamp(value: Date | number) {
  const ms = Number(value)
  check(Number.isSafeInteger(ms) && ms >= 0 && ms <= 8640000000000000, "无效的任务时间")
  return ms
}
export class PluginScheduler implements Scheduler {
  private handlers = new Map<string, JobHandler>()
  private timers = new Map<string, ReturnType<typeof setTimeout>>()
  private callbacks = new Map<string, { at: number; fn: TimerCallback }>()
  private active = false
  constructor(
    private db: Database,
    private owner: string,
    private signal: AbortSignal,
    private log: Logger,
  ) {
    signal.addEventListener(
      "abort",
      () => {
        for (const handle of this.timers.values()) clearTimeout(handle)
        this.timers.clear()
        this.handlers.clear()
        this.callbacks.clear()
      },
      { once: true },
    )
  }
  start() {
    if (this.active || this.signal.aborted) return
    this.active = true
    for (const [id, t] of this.callbacks) this.arm(id, t.at)
    for (const job of this.list()) if (this.handlers.has(job.name)) this.arm(job.id, job.at)
  }
  private arm(id: string, at: number) {
    if (!this.active || this.signal.aborted || this.timers.has(id)) return
    this.timers.set(
      id,
      setTimeout(
        () => {
          this.timers.delete(id)
          if (this.signal.aborted) return
          if (Date.now() < at) return this.arm(id, at)
          void this.fire(id).catch(() => {
            if (!this.signal.aborted) this.log.error("定时任务执行失败 · " + id)
          })
        },
        Math.min(60_000, Math.max(0, at - Date.now())),
      ),
    )
  }
  private async fire(id: string) {
    const callback = this.callbacks.get(id)
    if (callback) {
      this.callbacks.delete(id)
      return callback.fn(this.signal)
    }
    // Claim before invoking so a process restart cannot duplicate an external side effect.
    const row = this.db
      .query<{ name: string; payload: string }, [string, string]>(
        "DELETE FROM scheduled WHERE owner=? AND id=? RETURNING name,payload",
      )
      .get(this.owner, id)
    if (row) await this.handlers.get(row.name)!(JSON.parse(row.payload), this.signal)
  }
  at(when: Date | number, fn: TimerCallback) {
    this.signal.throwIfAborted()
    const id = crypto.randomUUID()
    const at = timestamp(when)
    this.callbacks.set(id, { at, fn })
    this.arm(id, at)
    return () => this.cancel(id)
  }
  after(delayMs: number, fn: TimerCallback) {
    check(Number.isSafeInteger(delayMs) && delayMs >= 0, "延时必须是非负整数毫秒")
    return this.at(Date.now() + delayMs, fn)
  }
  register(name: string, handler: JobHandler) {
    this.signal.throwIfAborted()
    check(identifier.test(name) && !this.handlers.has(name), "任务名称无效或重复")
    this.handlers.set(name, handler)
    if (this.active) for (const job of this.list()) if (job.name === name) this.arm(job.id, job.at)
  }
  schedule(name: string, when: Date | number, payload: unknown = null) {
    this.signal.throwIfAborted()
    check(this.handlers.has(name), "请先注册任务")
    const at = timestamp(when),
      id = crypto.randomUUID()
    const data = JSON.stringify(payload)
    check(data && data.length <= 65536, "任务参数无效或过长")
    this.db.run("INSERT INTO scheduled(owner,id,name,at,payload) VALUES(?,?,?,?,?)", [
      this.owner,
      id,
      name,
      at,
      data,
    ])
    this.arm(id, at)
    return id
  }
  list(): ScheduledJob[] {
    this.signal.throwIfAborted()
    return this.db
      .query<ScheduledJob, [string]>("SELECT id,name,at FROM scheduled WHERE owner=? ORDER BY at")
      .all(this.owner)
  }
  cancel(id: string) {
    this.signal.throwIfAborted()
    clearTimeout(this.timers.get(id))
    this.timers.delete(id)
    return (
      this.callbacks.delete(id) ||
      this.db.run("DELETE FROM scheduled WHERE owner=? AND id=?", [this.owner, id]).changes > 0
    )
  }
}
