import { build, loadEnv } from "vite"
import { watch } from "chokidar"
import { readFile } from "node:fs/promises"
import { createHash } from "node:crypto"

let version = 0,
  running = false,
  timer
function queue() {
  version++
  clearTimeout(timer)
  timer = setTimeout(sync, 120)
}
async function sync() {
  if (running) return
  running = true
  const current = version
  try {
    const { PI_BOT_URL, PI_BOT_TOKEN } = loadEnv("development", process.cwd(), "PI_BOT_")
    if (!PI_BOT_TOKEN || !PI_BOT_URL) throw Error("请在 .env.local 填写 PI_BOT_URL 和 PI_BOT_TOKEN")
    const url = new URL(PI_BOT_URL)
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !(
        url.protocol === "https:" ||
        (url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
      )
    )
      throw Error("请使用 HTTPS 或本机 HTTP 地址")
    const output = await build({ mode: "development", logLevel: "warn", build: { write: false } })
    if (current !== version) return
    const files = (Array.isArray(output) ? output[0] : output).output
    const form = new FormData()
    const manifest = JSON.parse(await readFile("manifest.json", "utf8"))
    manifest.files = {}
    for (const file of files) {
      if (file.fileName === "manifest.json") continue
      const bytes = file.type === "chunk" ? file.code : file.source
      manifest.files[file.fileName] = createHash("sha256").update(bytes).digest("hex")
      form.set(file.fileName, new Blob([bytes]), file.fileName)
    }
    form.set("manifest", JSON.stringify(manifest))
    const res = await fetch(new URL("/api/dev/push", url), {
      method: "POST",
      headers: { "X-Pi": "1", Authorization: "Bearer " + PI_BOT_TOKEN },
      body: form,
      redirect: "error",
      signal: AbortSignal.timeout(90000),
    })
    if (res.status === 404) throw Error("请检查 Pi Bot 地址和版本")
    const result = await res.json()
    if (!res.ok) throw Error(result.error ?? "同步失败")
    console.log(
      "[pi-bot] " +
        result.id +
        " · " +
        result.digest.slice(0, 10) +
        (result.running ? " 已热加载" : " 已同步（插件已停用）"),
    )
  } catch (error) {
    console.error("[pi-bot] " + error.message + "。修改文件后自动重试。")
  } finally {
    running = false
    if (current !== version) {
      clearTimeout(timer)
      timer = setTimeout(sync, 120)
    }
  }
}

watch(["src", "assets", "manifest.json", "vite.config.mjs", ".env.local"], {
  ignoreInitial: true,
  usePolling: process.platform === "linux" && process.cwd().startsWith("/mnt/"),
  awaitWriteFinish: { stabilityThreshold: 100, pollInterval: 40 },
})
  .on("ready", queue)
  .on("all", queue)
  .on("error", (error) => console.error(error.message))
