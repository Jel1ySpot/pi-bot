import { mkdir, rm, rename } from "node:fs/promises"
import { join } from "node:path"
import type { Manifest } from "./sdk"

export const identifier = /^[a-z][a-z0-9_-]{0,63}$/
export function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message)
}
export function sha(bytes: Uint8Array) {
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex")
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
    record(m.files) && m.files["plugin.js"] && Object.keys(m.files).length <= 64,
    "缺少 plugin.js 或文件过多",
  )
  for (const [file, hash] of Object.entries(m.files)) {
    check(
      file === "plugin.js" || /^assets\/(?:[\w-][\w.-]*\/)*[\w-][\w.-]*$/.test(file),
      "非法资源路径",
    )
    check(typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash), "无效的 SHA-256")
  }
  check(m.settings === undefined || record(m.settings), "无效的设置")
  for (const [key, field] of Object.entries(m.settings ?? {})) {
    check(
      /^[a-zA-Z][\w-]{0,63}$/.test(key) &&
        record(field) &&
        typeof field.label === "string" &&
        (field.secret === undefined || typeof field.secret === "boolean") &&
        (field.required === undefined || typeof field.required === "boolean") &&
        (field.default === undefined || (!field.secret && typeof field.default === "string")),
      "无效的设置字段",
    )
  }
}
export type Download = (url: URL, limit: number) => Promise<Uint8Array>
async function download(url: URL, limit: number) {
  const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(20000) })
  check(res.ok && res.body, "下载失败 HTTP " + res.status)
  const bytes = new Bun.ArrayBufferSink()
  bytes.start()
  let total = 0
  for await (const part of res.body) {
    total += part.length
    check(total <= limit, "插件超出大小限制")
    bytes.write(part)
  }
  return new Uint8Array(bytes.end())
}
export class Packages {
  constructor(
    readonly root: string,
    private read: Download = download,
  ) {}
  async preview(source: string) {
    const bytes = await this.read(sourceURL(source), 65536)
    const manifest = JSON.parse(new TextDecoder().decode(bytes)) as Manifest
    validate(manifest)
    return { manifest, digest: sha(bytes) }
  }
  path(id: string, digest: string) {
    return join(this.root, id, digest)
  }
  async stage(source: string, m: Manifest, digest: string) {
    const dir = this.path(m.id, digest)
    const tmp = dir + "-" + crypto.randomUUID()
    await mkdir(tmp, { recursive: true })
    try {
      let left = 16 * 1024 * 1024
      for (const [file, expected] of Object.entries(m.files)) {
        const bytes = await this.read(new URL(file, sourceURL(source)), left)
        left -= bytes.length
        check(left >= 0 && sha(bytes) === expected, file + " 校验失败")
        await Bun.write(join(tmp, file), bytes, { createPath: true })
      }
      if (await Bun.file(join(dir, "plugin.js")).exists()) return
      await rename(tmp, dir)
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
  }
}
