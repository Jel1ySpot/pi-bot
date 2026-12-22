import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { cp, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { zipSync } from "fflate"
import { version } from "../package.json"
import { sha } from "../src/packages"
import { listen } from "../src/platform"
import { httpClient } from "../src/remote"
import type { HostUpdate } from "../src/sdk"

const root = await mkdtemp(join(tmpdir(), "pi-upgrade-"))
const bundle = join(root, "dist-nano/pi-bot")
const name = "pi-bot-" + version + "-" + process.platform + "-" + process.arch
const binary = await readFile("dist-nano/pi-bot")
const zip = zipSync({ [name + "/pi-bot"]: binary })
const asset = { name: name + ".zip", digest: "sha256:" + sha(zip), size: zip.length }
const mock = await listen({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req) {
    const path = new URL(req.url).pathname
    if (path === "/repos/Jel1ySpot/pi-bot/releases/latest")
      return Response.json({ tag_name: "v" + version, assets: [asset] })
    if (path === "/Jel1ySpot/pi-bot/releases/download/v" + version + "/" + asset.name)
      return new Response(zip)
    return new Response(null, { status: 404 })
  },
})
try {
  // Build an older host pointed at a local release. Production has no URL override.
  await cp("src", join(root, "src"), { recursive: true })
  for (const dir of ["marketplace", "web", "node_modules", "create-pi-bot-plugin"])
    await symlink(resolve(dir), join(root, dir))
  await writeFile(join(root, "package.json"), JSON.stringify({ type: "module", version: "0.0.0" }))
  const source = await readFile("src/update.ts", "utf8")
  await writeFile(
    join(root, "src/update.ts"),
    source.replaceAll(/https:\/\/(?:api\.)?github\.com/g, mock.url.origin),
  )
  execFileSync(process.execPath, ["--import", "tsx", resolve("scripts/nano.ts")], {
    cwd: root,
    stdio: "inherit",
  })
  const reserve = await listen({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() })
  const port = reserve.port
  await reserve.stop()
  const key = crypto.randomUUID()
  const child = spawn(bundle, ["--data_path", "./instance", "--port", String(port)], {
    cwd: root,
    env: { ...process.env, PATH: root, PI_BOT_KEY: key, NANOJS_EXTRACT_DIR: join(root, "cache") },
    stdio: ["ignore", "pipe", "inherit"],
  })
  const exited = once(child, "exit")
  const timeout = setTimeout(() => child.kill(9), 90000)
  child.stdout.on("data", (chunk) => console.log(chunk.toString().trim()))
  try {
    await Promise.race([once(child.stdout, "data"), exited])
    const client = httpClient("http://127.0.0.1:" + port + "/api/", key)
    const { conversation, turn } = await client.chat.send("before upgrade", { model: "local/echo" })
    const preview = await client.call<HostUpdate>("webui", "check-update")
    assert.equal(preview.current, "0.0.0")
    assert.equal(preview.release?.version, version)
    await client.call("webui", "install-update", preview.release)
    for (;;) {
      await delay(500)
      assert.equal(child.exitCode, null)
      assert.equal(child.signalCode, null)
      const state = await client.call<HostUpdate>("webui", "update-status").catch(() => undefined)
      if (!state || state.phase === "downloading" || state.phase === "restarting") continue
      assert.equal(state.current, version, state.error)
      break
    }
    assert.equal(sha(await readFile(bundle)), sha(binary))
    assert.equal(
      execFileSync(bundle + ".previous", ["--version"], { encoding: "utf8" }).trim(),
      "Pi Bot 0.0.0",
    )
    assert.equal((await client.chat.history(conversation)).at(-1)?.content, turn.content)
    console.log("NanoJS executable upgrade, backup and persistence passed")
  } finally {
    child.kill()
    await exited
    clearTimeout(timeout)
  }
} finally {
  await mock.stop()
  await rm(root, { recursive: true, force: true })
}
