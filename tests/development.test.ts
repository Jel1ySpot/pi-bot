import { readFile } from "node:fs/promises"
import { unpack } from "./archive"
import { test } from "node:test"
import { expect } from "expect"
import { mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import type { Client, DevelopmentBuild } from "../src/sdk"
import { httpClient } from "../src/remote"
import { serve } from "../src/server"
import { sha } from "../src/packages"
import { Runtime } from "../src/runtime"
import { createHash } from "node:crypto"
import { scaffoldFiles } from "../src/scaffold"

test("the npm initializer serves only the versioned template and matching SDK", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-npm-"))
  const app = await serve(root, 0)
  try {
    const base = new URL("npm/", app.server.url)
    const res = await fetch(new URL("create-pi-bot-plugin", base))
    expect(res.status).toBe(200)
    const meta = (await res.json()) as {
      "dist-tags": { latest: string }
      versions: Record<string, { dist: { integrity: string; tarball: string } }>
    }
    const { dist } = meta.versions[meta["dist-tags"].latest]!
    expect(new URL(dist.tarball).origin).toBe(base.origin)
    const bytes = await (await fetch(dist.tarball)).bytes()
    expect("sha512-" + createHash("sha512").update(bytes).digest("base64")).toBe(dist.integrity)
    const files = await unpack(bytes)
    expect([...files.keys()].sort()).toEqual(
      [...scaffoldFiles, "sdk/sdk.ts", "sdk/settings.ts", "sdk/segments.ts"]
        .map((path) => "package/" + path)
        .sort(),
    )
    expect(await files.get("package/sdk/sdk.ts")?.text()).toBe(await readFile("src/sdk.ts", "utf8"))
    expect(await files.get("package/template/gitignore")?.text()).toContain(".env*")
    for (const path of ["vite", "create-pi-bot-plugin/-/private.tgz"])
      expect((await fetch(new URL(path, base))).status).toBe(404)
  } finally {
    await app.close()
    rmSync(root, { recursive: true, force: true })
  }
})

function build(id: string, version: string): DevelopmentBuild {
  const js = Buffer.from(`export default { setup(c) {
    if("${version}"==="bad")throw Error("broken build")
    const {prefix}=c.settings.register({prefix:{label:"Prefix",default:"a"}})
    c.action("value",()=>prefix+"${version}")
    c.ui({id:"panel",title:"demo",slot:"page"})
  } }`)
  const files = { "plugin.js": js, "assets/hi.txt": Buffer.from(version) }
  return {
    manifest: {
      api: 1,
      id,
      name: id,
      description: "",
      version: "1.0.0",
      files: Object.fromEntries(Object.entries(files).map(([k, v]) => [k, sha(v)])),
    },
    files,
  }
}

async function contract(client: Client, app: Runtime) {
  const p = client.plugins
  const changes = new AbortController()
  let count = 0
  const first = Promise.withResolvers<void>()
  const watch = client.watchPlugins(() => {
    count++
    first.resolve()
  }, changes.signal)
  try {
    await first.promise
    const { id, token } = await p.develop("Dev Test")
    expect(id).toBe("dev-test")
    const initial = await client.state()
    expect(JSON.stringify(initial)).not.toContain(token)
    expect(JSON.stringify(app.db.query("SELECT * FROM plugins").all())).not.toContain(token)
    await expect(p.develop(id)).rejects.toThrow()
    await expect(p.develop("chat")).rejects.toThrow()
    await expect(p.enable(id)).rejects.toThrow("同步")
    const second = await p.develop("演示插件")
    await expect(p.push(second.token, build(id, "x"))).rejects.toThrow("令牌")
    await expect(p.push(token, build("chat", "x"))).rejects.toThrow("令牌")
    expect((await p.push(token, build(id, "1"))).running).toBe(true)
    expect((await p.list()).find((x) => x.manifest.id === id)?.manifest.name).toBe("Dev Test")
    await client.settings.update(id, { prefix: "b" })
    const original = (await p.list()).find((x) => x.manifest.id === id)!.revision!
    expect(await app.asset(id, original, "assets/hi.txt").text()).toBe("1")
    const corrupted = build(id, "bad")
    corrupted.files["plugin.js"] = Buffer.from("bad")
    await expect(p.push(token, corrupted)).rejects.toThrow("校验")
    expect(await client.call(id, "value")).toBe("b1")
    const unsafe = build(id, "2")
    unsafe.manifest.files["assets/../outside"] = sha(Buffer.from(""))
    await expect(p.push(token, unsafe)).rejects.toThrow("非法")
    await expect(p.push(token, build(id, "bad"))).rejects.toThrow("broken build")
    expect(await client.call(id, "value")).toBe("b1")
    await p.push(token, build(id, "2"))
    expect(await client.call(id, "value")).toBe("b2")
    expect(() => app.asset(id, original, "plugin.js")).toThrow()
    const rotated = await p.rotateToken(id)
    await expect(p.push(token, build(id, "3"))).rejects.toThrow("令牌")
    await p.disable(id)
    expect((await p.push(rotated.token, build(id, "3"))).running).toBe(false)
    await p.enable(id)
    expect(await client.call(id, "value")).toBe("b3")
    await p.revokeToken(id)
    await expect(p.push(rotated.token, build(id, "4"))).rejects.toThrow("令牌")
    expect(await client.call(id, "value")).toBe("b3")
    const last = await p.rotateToken(id)
    await p.uninstall(id)
    await expect(p.push(last.token, build(id, "5"))).rejects.toThrow("令牌")
    expect(count).toBeGreaterThan(1)
  } finally {
    changes.abort()
    await watch
  }
}
for (const http of [false, true])
  test(
    "development keys, reload, rollback and revocation via " + (http ? "HTTP" : "local client"),
    async () => {
      const root = mkdtempSync(join(tmpdir(), "pi-dev-"))
      const app = await serve(root, 0, undefined, "test-key")
      try {
        await contract(
          http
            ? httpClient(app.server.url + "api/", "test-key")
            : app.runtime.client("tester", new AbortController().signal),
          app.runtime,
        )
      } finally {
        await app.close()
        rmSync(root, { recursive: true, force: true })
      }
    },
  )

test("development builds and token hashes survive restart", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-dev-restart-"))
  let app = new Runtime(root)
  try {
    await app.start()
    const { id, token } = await app.plugins.develop("notes")
    await app.plugins.push(token, build(id, "1"))
    await app.close()
    app = new Runtime(root)
    await app.start()
    expect(await app.action(id, "value", null, AbortSignal.timeout(1000))).toBe("a1")
    expect((await app.plugins.push(token, build(id, "2"))).running).toBe(true)
  } finally {
    await app.close()
    rmSync(root, { recursive: true, force: true })
  }
})
