import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { zipSync } from "fflate"
import { version } from "../package.json"
import { sha } from "../src/packages"
import { downloadRelease, latest, registerUpdates } from "../src/update"
import { replaceExecutable } from "../src/executable"
import type { Context, HostUpdate } from "../src/sdk"

const signal = new AbortController().signal
const root = "pi-bot-999.0.0-" + process.platform + "-" + process.arch
const binary = Buffer.from("fixture")
const bytes = zipSync({ [root + "/pi-bot"]: binary, other: Buffer.from("unused") })
const asset = { name: root + ".zip", digest: "sha256:" + sha(bytes), size: bytes.length }
const metadata = { tag_name: "v999.0.0", assets: [asset] }
const release = {
  version: "999.0.0",
  tag: metadata.tag_name,
  digest: sha(bytes),
  size: bytes.length,
}

test("preview only accepts newer stable releases with a platform asset and a digest", async () => {
  const preview = (data: unknown) => latest(async () => Response.json(data), signal)
  assert.deepEqual(await preview(metadata), release)
  assert.equal(await preview({ tag_name: "v" + version }), undefined)
  assert.equal(await preview({ tag_name: "0.0.0" }), undefined)
  await assert.rejects(preview({ ...metadata, prerelease: true }), /版本无效/)
  await assert.rejects(preview({ ...metadata, tag_name: "v999.0.0/other" }), /版本无效/)
  await assert.rejects(
    preview({ ...metadata, assets: [{ ...asset, name: "other.zip" }] }),
    /暂未提供/,
  )
  await assert.rejects(preview({ ...metadata, assets: [{ ...asset, digest: null }] }), /SHA-256/)
})

test("asset downloads restrict redirects, verify size, digest and archive path", async () => {
  const result = await downloadRelease(
    release,
    async (url, init) => {
      if (init?.redirect === "manual") {
        assert.equal(
          url,
          "https://github.com/Jel1ySpot/pi-bot/releases/download/v999.0.0/" + asset.name,
        )
        return Response.redirect("https://release-assets.githubusercontent.com/release")
      }
      assert.equal(init?.redirect, "error")
      return new Response(bytes)
    },
    signal,
  )
  assert.equal(sha(result), sha(binary))
  await assert.rejects(
    downloadRelease(release, async () => Response.redirect("https://example.com"), signal),
    /地址无效/,
  )
  await assert.rejects(
    downloadRelease(release, async () => new Response(new Uint8Array(bytes.length)), signal),
    /SHA-256/,
  )
  await assert.rejects(
    downloadRelease(release, async () => new Response(new Uint8Array(bytes.length + 1)), signal),
    /大小限制/,
  )
  const wrong = zipSync({ "../pi-bot": binary })
  await assert.rejects(
    downloadRelease(
      { ...release, digest: sha(wrong), size: wrong.length },
      async () => new Response(wrong),
      signal,
    ),
    /缺少主程序/,
  )
})

test("webui binds confirmation to server preview, serializes installs and cancels on unload", async () => {
  const stop = new AbortController()
  const actions = new Map<string, Parameters<Context["action"]>[1]>()
  const download = Promise.withResolvers<Response>()
  let installed = false
  const ctx = {
    signal: stop.signal,
    action(name, fn) {
      actions.set(name, fn)
    },
    fetch: async (url) =>
      String(url).includes("api.github.com") ? Response.json(metadata) : download.promise,
  } satisfies Pick<Context, "signal" | "action" | "fetch">
  registerUpdates(ctx as Context, () => {
    installed = true
  })
  const call = async (name: string, body?: unknown) =>
    (await actions.get(name)!(body, signal)) as HostUpdate
  await assert.rejects(call("install-update", release), /重新检查/)
  const preview = await call("check-update")
  preview.release!.digest = "changed"
  await assert.rejects(call("install-update", preview.release), /重新检查/)
  assert.equal((await call("install-update", release)).phase, "downloading")
  await assert.rejects(call("install-update", release), /正在更新/)
  stop.abort()
  download.resolve(new Response(bytes))
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal((await call("update-status")).phase, "failed")
  assert.equal(installed, false)
})

test("preflight rejects mismatched binaries before replacing the executable or backup", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-stage-"))
  const path = join(dir, "pi-bot")
  try {
    writeFileSync(path, "old", { mode: 0o700 })
    writeFileSync(path + ".previous", "backup")
    const next = Buffer.from("#!/bin/sh\necho Pi Bot 1.0.0\n")
    assert.throws(() => replaceExecutable(path, next, "2.0.0"), /启动检查/)
    assert.equal(readFileSync(path, "utf8"), "old")
    assert.equal(readFileSync(path + ".previous", "utf8"), "backup")
    replaceExecutable(path, next, "1.0.0")
    assert.equal(readFileSync(path + ".previous", "utf8"), "old")
    assert.deepEqual(readFileSync(path), next)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
