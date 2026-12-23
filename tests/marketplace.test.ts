import { test } from "node:test"
import { expect } from "expect"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import bundled from "../marketplace/index.json"
import { Catalog, parseIndex } from "../src/marketplace"
import { Packages, sha } from "../src/packages"
import { httpClient } from "../src/remote"
import { serve } from "../src/server"

const source = "https://raw.githubusercontent.com/org/repo/main/dist/manifest.json"
const demo = { id: "demo", name: "Demo", description: "测试", tags: ["QQ"], source }
const bytes = (data: unknown) => Buffer.from(JSON.stringify(data))

test("market rejects ambiguous or untrusted listings and falls back to bundled plugins", async () => {
  for (const plugins of [
    [demo, demo],
    [{ ...demo, source: "https://example.org/manifest.json" }],
    [{ ...demo, tags: [42] }],
  ]) {
    expect(() => parseIndex({ version: 1, plugins })).toThrow()
  }
  expect(parseIndex(bundled).map((item) => item.id)).toEqual(
    expect.arrayContaining(["pi-bot-qbot", "pi-bot-onebot", "pi-bot-command", "social-link-img"]),
  )
  const catalog = new Catalog(
    new Packages("", async () => bytes({ version: 2 })),
    new AbortController().signal,
  )
  const result = await catalog.search(() => undefined, { query: "扫码 qBot" })
  expect(result.index).toBe("bundled")
  expect(result.entries).toMatchObject([{ id: "pi-bot-qbot", status: "unavailable" }])
  const commands = await catalog.search(() => undefined, { query: "指令 command" })
  expect(commands.entries).toMatchObject([
    {
      id: "pi-bot-command",
      source: "https://raw.githubusercontent.com/Jel1ySpot/pi-bot-command/main/dist/manifest.json",
    },
  ])
  const cards = await catalog.search(() => undefined, { query: "Twitter 长图" })
  expect(cards.entries).toMatchObject([
    {
      id: "social-link-img",
      source: "https://raw.githubusercontent.com/Jel1ySpot/social-link-img/main/dist/manifest.json",
    },
  ])
})

for (const mode of ["local", "http"])
  test("marketplace search, install and hot update via " + mode, async () => {
    const root = mkdtempSync(join(tmpdir(), "pi-market-"))
    let version = "1.9.0",
      description = "示例",
      offline = false,
      reads = 0
    const packages = new Packages(join(root, "packages"), async (url) => {
      if (url.pathname.endsWith("/marketplace/index.json")) {
        reads++
        if (offline) throw Error("offline")
        return bytes({
          version: 1,
          plugins: [
            demo,
            { ...demo, id: "other", name: "Other", source: source.replace("/repo/", "/other/") },
          ],
        })
      }
      const js = Buffer.from('export default {setup(c){c.action("version",()=>"' + version + '")}}')
      if (url.pathname.endsWith("plugin.js")) return js
      return bytes({
        api: 1,
        id: "demo",
        name: "Demo",
        version,
        description,
        files: { "plugin.js": sha(js) },
        settings: { token: { label: "Token", secret: true } },
      })
    })
    const app = await serve(root, 0, packages, "test-key")
    try {
      const client =
        mode === "local"
          ? app.runtime.client("test", new AbortController().signal)
          : httpClient(new URL("api/", app.server.url).href, "test-key")
      const { plugins } = client
      const [all, filtered] = await Promise.all([
        plugins.marketplace(),
        plugins.marketplace({ query: "org qq demo" }),
      ])
      expect(reads).toBe(1)
      expect(all.index).toBe("github")
      expect(all.entries).toMatchObject([
        { id: "demo", status: "available" },
        { id: "other", status: "unavailable", error: "清单 ID 与索引不匹配" },
      ])
      expect(filtered.entries).toHaveLength(1)
      expect((await plugins.marketplace({ query: "no-match" })).entries).toEqual([])
      const entry = all.entries[0]!
      await plugins.install(entry.source.replace("/org/repo/", "/Org/Repo/"), entry.latest!.digest)
      expect((await plugins.list()).find((p) => p.manifest.id === "demo")?.enabled).toBe(false)
      const check = async (refresh = false) => (await plugins.marketplace({ refresh })).entries[0]!
      expect((await check()).status).toBe("installed")
      await client.settings.update("demo", { token: "private-value" })
      await plugins.enable("demo")
      expect(await client.call("demo", "version")).toBe("1.9.0")
      version = "1.10.0"
      expect((await check()).status).toBe("installed")
      const next = await check(true)
      expect(next).toMatchObject({
        status: "update",
        installedVersion: "1.9.0",
        latest: { version },
      })
      expect(JSON.stringify(next)).not.toContain("private-value")
      description = "changed"
      await expect(plugins.update("demo", source, next.latest!.digest)).rejects.toThrow(
        "清单已变化",
      )
      expect(await client.call("demo", "version")).toBe("1.9.0")
      await plugins.update("demo", source, (await check(true)).latest!.digest)
      expect((await check()).status).toBe("installed")
      expect(await client.call("demo", "version")).toBe(version)
      expect((await client.settings.get("demo")).values.token).toHaveProperty("$keep")
      description = "same version, new digest"
      expect((await check(true)).status).toBe("update")
      version = "1.9.2"
      expect((await check(true)).status).toBe("newer")
      await plugins.uninstall("demo")
      await plugins.install(source.replace("/repo/", "/another/"), (await check()).latest!.digest)
      expect((await check()).status).toBe("conflict")
      offline = true
      expect((await plugins.marketplace({ refresh: true })).index).toBe("cached")
      await expect(plugins.marketplace({ query: "a".repeat(121) })).rejects.toThrow(
        "无效的市场查询",
      )
    } finally {
      await app.close()
      rmSync(root, { recursive: true, force: true })
    }
  })
