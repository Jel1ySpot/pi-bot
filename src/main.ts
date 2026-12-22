import { existsSync, renameSync } from "node:fs"
import { parseArgs } from "node:util"
import { version } from "../package.json"
import { installExecutable } from "./executable"
const args = process.argv.slice(2)
const { values } = parseArgs({
  args,
  options: {
    version: { type: "boolean" },
    data_path: { type: "string" },
    "data-path": { type: "string" },
    port: { type: "string" },
    headless: { type: "boolean" },
  },
})
if (values.version) {
  console.log("Pi Bot " + version)
  process.exit(0)
}
process.umask(0o077)
let closing = false
const executable = process.execPath
const cwd = process.cwd()
const upgradeId = process.pid + ":" + executable
const upgrading = process.env.PI_BOT_UPGRADING === upgradeId
delete process.env.PI_BOT_UPGRADING
const env = { ...process.env }
function rollback(): never {
  console.error("新版启动失败，正在恢复上一版主程序")
  renameSync(executable + ".previous", executable)
  process.chdir(cwd)
  return process.execve!(executable, [executable, ...args], env)
}
const path = values.data_path ?? values["data-path"] ?? process.env.DATA_PATH ?? "./data"
async function launch() {
  if (values.headless) {
    const { Runtime } = await import("./runtime")
    const { builtins } = await import("./builtins")
    const runtime = new Runtime(path, builtins)
    await runtime.start()
    // Signal handlers alone do not keep the event loop alive between jobs.
    const hold = setInterval(() => {}, 86_400_000)
    console.log("Pi Bot · headless · " + runtime.root)
    return {
      async close() {
        await runtime.close()
        clearInterval(hold)
      },
    }
  }
  const port = Number(values.port ?? process.env.PORT ?? 3210)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error("无效端口")
  const { webRoot } = await import("./platform")
  if (!existsSync(new URL("index.html", webRoot))) throw Error("请先构建 WebUI")
  const { serve } = await import("./server")
  const app = await serve(path, port, undefined, undefined, (binary, next) => {
    if (closing) throw Error("服务正在关闭")
    installExecutable(binary, next)
    console.log("正在重启 Pi Bot " + next)
    void shutdown(true)
  })
  console.log("Pi Bot · http://127.0.0.1:" + app.server.port + " · " + app.runtime.root)
  if (process.env.PI_BOT_KEY === undefined)
    console.log("WebUI / MCP 访问密钥文件 · " + app.runtime.root + "/access.key")
  return app
}
const app = await launch().catch((err) => {
  if (upgrading) rollback()
  throw err
})
async function shutdown(restart = false) {
  if (closing) return
  closing = true
  await app.close()
  if (restart) {
    process.chdir(cwd)
    try {
      process.execve!(executable, [executable, ...args], { ...env, PI_BOT_UPGRADING: upgradeId })
    } catch {
      rollback()
    }
  }
  process.exit(0)
}
process.on("SIGINT", () => shutdown())
process.on("SIGTERM", () => shutdown())
