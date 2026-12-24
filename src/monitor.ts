import { cpus, freemem, totalmem } from "node:os"
import { version } from "../package.json"
import type { Context, HostMonitor } from "./sdk"

function cpuTimes() {
  const cores = cpus()
  let idle = 0,
    total = 0
  for (const { times } of cores) {
    idle += times.idle
    total += times.user + times.nice + times.sys + times.idle + times.irq
  }
  return { idle, total, cores: cores.length }
}

export function registerMonitor(ctx: Context) {
  const samples: HostMonitor["samples"] = []
  let previous: ReturnType<typeof cpuTimes> | undefined
  let total = 0
  function sample() {
    const next = cpuTimes()
    const elapsed = previous ? next.total - previous.total : 0
    const idle = previous ? next.idle - previous.idle : 0
    const cpu =
      previous?.cores === next.cores && elapsed > 0 && idle >= 0 && idle <= elapsed
        ? 100 * (1 - idle / elapsed)
        : null
    previous = next
    total = totalmem()
    const time = Date.now()
    if (time <= (samples.at(-1)?.time ?? 0)) samples.length = 0
    samples.push({ time, cpu, memory: 100 * (1 - freemem() / total) })
    if (samples.length > 181) samples.shift()
  }
  sample()
  const timer = setInterval(sample, 5000)
  ctx.dispose(() => clearInterval(timer))
  ctx.action("monitor", (body): HostMonitor => {
    if (body != null) throw Error("监控查询无需参数")
    const { rss, heapUsed } = process.memoryUsage()
    return {
      version,
      runtime: process.versions.nanojs
        ? "NanoJS " + process.versions.nanojs
        : "Node.js " + process.versions.node,
      platform: process.platform + " / " + process.arch,
      uptime: process.uptime(),
      cores: previous!.cores,
      total,
      rss,
      heap: heapUsed,
      samples: samples.map((point) => ({ ...point })),
    }
  })
}
