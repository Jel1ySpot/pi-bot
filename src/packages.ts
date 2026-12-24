import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { validateSettings } from "./settings"
import { mkdir, rm, rename, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { pluginEntry, pluginIcon, type Manifest } from "./sdk"

export const identifier = /^[a-z][a-z0-9_-]{0,63}$/
export function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message)
}
export function sha(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex")
}
export function sourceURL(source: string) {
  const url = new URL(source)
  check(
    url.origin === "https://raw.githubusercontent.com" &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      /^\/(?:[\w.-]+\/){3,}manifest\.json$/.test(url.pathname),
    "请使用 GitHub Raw 的 HTTPS manifest.json 链接",
  )
  return url
}
function record(value: unknown) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}
export function validate(m: Manifest) {
  check(
    record(m) && m.api === 1 && typeof m.id === "string" && identifier.test(m.id),
    "无效的插件 ID 或 API 版本",
  )
  check(
    typeof m.name === "string" &&
      m.name.length > 0 &&
      m.name.length <= 80 &&
      typeof m.description === "string" &&
      m.description.length <= 500 &&
      typeof m.version === "string" &&
      /^\d+\.\d+\.\d+(-[\w.-]+)?$/.test(m.version),
    "无效的插件信息",
  )
  check(
    record(m.files) &&
      Object.hasOwn(m.files, "plugin.cjs") !== Object.hasOwn(m.files, "plugin.js") &&
      Object.keys(m.files).length <= 64,
    "必须且只能包含一个入口 plugin.cjs 或 plugin.js，文件数不能超过 64",
  )
  const entry = pluginEntry(m)
  for (const [file, hash] of Object.entries(m.files)) {
    check(file === entry || /^assets\/(?:[\w-][\w.-]*\/)*[\w-][\w.-]*$/.test(file), "非法资源路径")
    check(typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash), "无效的 SHA-256")
  }
  check(
    m.modelProvider === undefined || m.modelProvider === "single" || m.modelProvider === "multi",
    "无效的提供方类型",
  )
  check(m.icon === undefined || pluginIcon(m), "插件图标必须是 files 中列出的 assets/ 图片")
  if (m.settings !== undefined) validateSettings(m.settings)
}
export type Download = (url: URL, limit: number, signal?: AbortSignal) => Promise<Uint8Array>
export async function download(
  url: URL,
  limit: number,
  signal = AbortSignal.timeout(20000),
  fetch = globalThis.fetch,
) {
  const res = await fetch(url, { redirect: "error", signal })
  check(res.ok && res.body, "下载失败 HTTP " + res.status)
  const bytes: Uint8Array[] = []
  let total = 0
  for await (const part of res.body) {
    total += part.length
    check(total <= limit, "插件超出大小限制")
    bytes.push(part)
  }
  return Buffer.concat(bytes)
}
export class Packages {
  constructor(
    readonly root: string,
    private read: Download = download,
  ) {}
  async marketIndex(signal: AbortSignal): Promise<unknown> {
    const url = new URL(
      "https://raw.githubusercontent.com/Jel1ySpot/pi-bot/main/marketplace/index.json",
    )
    const bytes = await this.read(url, 512 * 1024, signal)
    return JSON.parse(new TextDecoder().decode(bytes))
  }
  async preview(source: string, signal?: AbortSignal) {
    const bytes = await this.read(sourceURL(source), 65536, signal)
    const manifest = JSON.parse(new TextDecoder().decode(bytes)) as Manifest
    validate(manifest)
    return { manifest, digest: sha(bytes) }
  }
  path(id: string, digest: string) {
    return join(this.root, id, digest)
  }
  async stage(source: string, m: Manifest, digest: string) {
    return this.store(m, digest, (file, left) => this.read(new URL(file, sourceURL(source)), left))
  }
  async store(
    m: Manifest,
    digest: string,
    read: (path: string, limit: number) => Promise<Uint8Array>,
  ) {
    const dir = this.path(m.id, digest)
    const tmp = dir + "-" + crypto.randomUUID()
    await mkdir(tmp, { recursive: true })
    try {
      let left = 16 * 1024 * 1024
      for (const [file, expected] of Object.entries(m.files)) {
        const bytes = await read(file, left)
        left -= bytes.length
        check(left >= 0 && sha(bytes) === expected, file + " 校验失败")
        await mkdir(dirname(join(tmp, file)), { recursive: true })
        await writeFile(join(tmp, file), bytes)
      }
      if (existsSync(join(dir, pluginEntry(m)))) return
      await rename(tmp, dir)
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
  }
}
