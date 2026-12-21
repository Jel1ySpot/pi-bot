#!/usr/bin/env node
import { copyFile, cp, mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { existsSync } from "node:fs"
import { join, resolve } from "node:path"

const id = process.argv[2]
if (!id || !/^[a-z][a-z0-9_-]{0,63}$/.test(id)) {
  console.error("请传入 Pi Bot 创建的插件 ID，例如 my-plugin")
  process.exit(1)
}
const dir = resolve(id)
if (existsSync(dir)) {
  console.error("目录已存在，请在空目录中创建项目：" + dir)
  process.exit(1)
}
const from = join(import.meta.dirname, "template")
const sdk = existsSync(join(import.meta.dirname, "sdk"))
  ? join(import.meta.dirname, "sdk")
  : join(import.meta.dirname, "../src")
await mkdir(dir)
await cp(from, dir, { recursive: true })
await rename(join(dir, "gitignore"), join(dir, ".gitignore"))
await mkdir(join(dir, "pi-bot"))
for (const file of ["sdk.ts", "settings.ts", "segments.ts"])
  await copyFile(join(sdk, file), join(dir, "pi-bot", file))
const json = async (file, value) =>
  writeFile(join(dir, file), JSON.stringify(value, null, 2) + "\n")
const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8"))
await json("package.json", { ...pkg, name: id })
await json("manifest.json", {
  api: 1,
  id,
  name: id,
  version: "0.1.0",
  description: "Pi Bot 开发插件",
})
await writeFile(join(dir, ".env.local"), "PI_BOT_URL=http://127.0.0.1:3210\nPI_BOT_TOKEN=\n", {
  mode: 0o600,
})
console.log(
  "已创建 " +
    id +
    "。将 Pi Bot 提供的 URL 和令牌粘贴到 .env.local，然后运行：\n\n  cd " +
    id +
    "\n  npm install\n  npm run dev\n",
)
