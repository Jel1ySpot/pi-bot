import { existsSync } from "node:fs"
import { parseArgs } from "node:util"
const { values } = parseArgs({
  args: process.argv.slice(2),
  options: {
    data_path: { type: "string" },
    "data-path": { type: "string" },
    port: { type: "string" },
    headless: { type: "boolean" },
  },
})
process.umask(0o077)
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
  const app = await serve(path, port)
  console.log("Pi Bot · http://127.0.0.1:" + app.server.port + " · " + app.runtime.root)
  if (process.env.PI_BOT_KEY === undefined)
    console.log("WebUI / MCP 访问密钥文件 · " + app.runtime.root + "/access.key")
  return app
}
const app = await launch()
let closing = false
async function shutdown() {
  if (closing) return
  closing = true
  await app.close()
  process.exit(0)
}
process.on("SIGINT", shutdown)
process.on("SIGTERM", shutdown)
