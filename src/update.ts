import { unzipSync } from "fflate"
import { gt, valid } from "semver"
import { version as current } from "../package.json"
import { sha } from "./packages"
import type { Context, HostUpdate } from "./sdk"

const repo = "Jel1ySpot/pi-bot"
const platform = process.platform + "-" + process.arch
const limit = 128 * 1024 * 1024
type Release = NonNullable<HostUpdate["release"]>

// Network errors can include signed redirect URLs or proxy credentials.
class UpdateError extends Error {}
function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new UpdateError(message)
}

async function read(url: string, max: number, request: typeof fetch, signal: AbortSignal) {
  const init = {
    headers: { "User-Agent": "Pi-Bot/" + current },
    signal,
    redirect: "manual" as const,
  }
  let res = await request(url, init)
  if (res.status === 302) {
    const target = new URL(res.headers.get("location") ?? "", url)
    await res.body?.cancel()
    check(
      target.origin === "https://release-assets.githubusercontent.com" &&
        !target.username &&
        !target.password,
      "发布包下载地址无效",
    )
    res = await request(target, { ...init, redirect: "error" })
  }
  check(res.ok && res.body, "GitHub 请求失败，HTTP " + res.status)
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of res.body) {
    size += chunk.byteLength
    check(size <= max, "GitHub 响应超过大小限制")
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

export async function latest(
  request: typeof fetch,
  signal: AbortSignal,
): Promise<Release | undefined> {
  const bytes = await read(
    "https://api.github.com/repos/" + repo + "/releases/latest",
    1024 * 1024,
    request,
    signal,
  )
  const data = JSON.parse(bytes.toString("utf8"))
  const tag = data?.tag_name
  check(
    !data?.draft &&
      !data?.prerelease &&
      typeof tag === "string" &&
      /^v?\d+\.\d+\.\d+$/.test(tag) &&
      valid(tag),
    "GitHub 发布版本无效",
  )
  const version = tag.replace(/^v/, "")
  if (!gt(version, current)) return
  const name = "pi-bot-" + version + "-" + platform + ".zip"
  const asset = data.assets?.find((item: { name: string }) => item.name === name)
  check(asset, "新版暂未提供 " + platform + " 发布包")
  check(
    typeof asset.digest === "string" && /^sha256:[a-f0-9]{64}$/.test(asset.digest),
    "发布包缺少有效的 SHA-256 摘要",
  )
  check(Number.isSafeInteger(asset.size) && asset.size > 0 && asset.size <= limit, "发布包大小无效")
  return { version, tag, digest: asset.digest.slice(7), size: asset.size }
}

export async function downloadRelease(
  release: Release,
  request: typeof fetch,
  signal: AbortSignal,
) {
  const root = "pi-bot-" + release.version + "-" + platform
  const url =
    "https://github.com/" + repo + "/releases/download/" + release.tag + "/" + root + ".zip"
  const bytes = await read(url, release.size, request, signal)
  check(bytes.length === release.size && sha(bytes) === release.digest, "发布包 SHA-256 校验失败")
  const path = root + "/pi-bot"
  let found = false
  const files = unzipSync(bytes, {
    filter(entry) {
      if (entry.name !== path) return false
      check(!found && entry.originalSize > 0 && entry.originalSize <= limit, "发布包主程序无效")
      found = true
      return true
    },
  })
  const binary = files[path]
  check(binary, "发布包缺少主程序")
  return binary
}

export function registerUpdates(
  ctx: Context,
  install: (binary: Uint8Array, version: string) => void,
) {
  let state: HostUpdate = { current, phase: "idle" }
  const busy = () => state.phase === "downloading" || state.phase === "restarting"
  ctx.action("update-status", () => structuredClone(state))
  ctx.action("check-update", async (_, signal) => {
    check(!busy(), "正在更新主程序")
    let release
    try {
      release = await latest(ctx.fetch, signal)
    } catch (err) {
      if (err instanceof UpdateError) throw err
      throw Error("无法检查更新，请检查网络和代理设置")
    }
    signal.throwIfAborted()
    check(!busy(), "正在更新主程序")
    state = { current, phase: "idle", release }
    return structuredClone(state)
  })
  ctx.action("install-update", (body) => {
    check(!busy(), "正在更新主程序")
    const release = state.release
    const input = body as Partial<Release> | null
    check(
      release && input?.version === release.version && input.digest === release.digest,
      "请重新检查并确认主程序版本",
    )
    // A download can outlive an action request. Cancel it when the plugin scope closes.
    state = { current, phase: "downloading", release }
    const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(300_000)])
    void downloadRelease(release, ctx.fetch, signal)
      .then((binary) => {
        signal.throwIfAborted()
        try {
          install(binary, release.version)
        } catch {
          throw new UpdateError("新版启动检查或文件替换失败，请检查安装目录权限和磁盘空间")
        }
        state = { current, phase: "restarting", release }
      })
      .catch((err) => {
        state = {
          current,
          phase: "failed",
          error: signal.aborted
            ? "下载超时或已取消"
            : err instanceof UpdateError
              ? err.message
              : "下载或解压失败，请检查网络和发布包",
        }
      })
    return structuredClone(state)
  })
}
