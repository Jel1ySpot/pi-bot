import { parseArgs } from "node:util"
import { serve } from "./server"
const { values } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    data_path: { type: "string" },
    "data-path": { type: "string" },
    port: { type: "string" },
  },
})
process.umask(0o077)
const path = values.data_path ?? values["data-path"] ?? process.env.DATA_PATH ?? "./data"
const port = Number(values.port ?? process.env.PORT ?? 3210)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error("无效端口")
if (!(await Bun.file(import.meta.dir + "/../dist/index.html").exists()))
  throw Error("请先运行 bun run build")
const app = await serve(path, port)
console.log("Pi Bot · http://127.0.0.1:" + app.server.port + " · " + app.runtime.root)
let closing = false
async function shutdown() {
  if (closing) return
  closing = true
  await app.close()
  process.exit(0)
}
process.on("SIGINT", shutdown)
process.on("SIGTERM", shutdown)
