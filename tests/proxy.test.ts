import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Context } from "../src/sdk"
import { Runtime, type Builtin } from "../src/runtime"
import { modelService } from "../src/providers"
import { proxyFixture } from "./proxy-fixture"
import { listen } from "../src/platform"
import { createProxy } from "../src/proxy"

test("proxy settings are private, bound, persistent and live for existing plugins", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-proxy-"))
  let ctx!: Context
  const probe: Builtin = {
    manifest: { id: "probe", name: "Probe", api: 1, version: "1.0.0", files: {}, description: "" },
    enabled: true,
    plugin: {
      setup(c) {
        ctx = c
      },
    },
  }
  let runtime = new Runtime(root, [probe])
  const proxy = await proxyFixture()
  try {
    await runtime.start()
    assert.equal(ctx.proxyUrl, undefined)
    const settings = ctx.client.settings
    for (const url of [
      "ftp://localhost",
      "http://u:p@proxy",
      "http://proxy/path",
      "socks5://host:0",
      "bad",
    ]) {
      await assert.rejects(settings.update("$app", { proxy: { url } }), /代理地址/)
    }
    const password = "private@#%:/"
    await settings.update("$app", { proxy: { url: proxy.http, username: "me", password } })
    const row = await settings.get("$app")
    assert.ok(
      !JSON.stringify([await ctx.client.state(), await settings.list()]).includes("private"),
    )
    assert.ok(!("proxy" in (await ctx.client.state()).preferences))
    assert.equal(decodeURIComponent(new URL(ctx.proxyUrl!).password), password)
    const saved = row.values.proxy as Record<string, string>
    await assert.rejects(settings.update("$app", { proxy: { ...saved, url: proxy.socks } }), /密钥/)
    await settings.update("$app", { historyLimit: 10 }, row.revision)
    await runtime.close()
    runtime = new Runtime(root, [probe])
    await runtime.start()
    assert.equal(decodeURIComponent(new URL(ctx.proxyUrl!).password), password)
    const res = await ctx.fetch("http://example.invalid/data")
    assert.deepEqual(await res.json(), { data: [{ id: "proxied" }] })
    assert.equal(
      proxy.requests[0]?.auth,
      "Basic " + Buffer.from("me:" + password).toString("base64"),
    )
    await assert.rejects(runtime.packages.marketIndex(AbortSignal.timeout(2000)))
    assert.deepEqual(proxy.targets, ["raw.githubusercontent.com:443"])
    await ctx.client.settings.reset("$app")
    assert.equal(ctx.proxyUrl, undefined)
    assert.equal(ctx.fetch, globalThis.fetch)
  } finally {
    proxy.close()
    await runtime.close()
    await rm(root, { recursive: true, force: true })
  }
})

test("discovery respects loopback bypass and switches proxies without reload", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-proxy-"))
  const runtime = new Runtime(root, [modelService])
  const proxy = await proxyFixture()
  const local = await listen({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => Response.json({ data: [{ id: "direct" }] }),
  })
  try {
    await runtime.start()
    const client = runtime.client("test", new AbortController().signal)
    const discover = () =>
      client.call("model-service", "discover", {
        preset: "custom",
        api: "openai-completions",
        base: local.url.origin,
        key: "",
      })
    await client.settings.update("$app", { proxy: { url: proxy.http } })
    assert.deepEqual(await discover(), { ids: ["direct"], live: true })
    assert.equal(proxy.requests.length, 0)
    for (const url of [proxy.http, proxy.socks.replace("5h", "5")]) {
      await client.settings.update("$app", { proxy: { url, bypassLocal: false } })
      assert.deepEqual(await discover(), { ids: ["proxied"], live: true })
    }
    assert.equal(proxy.requests.length, 2)
    assert.deepEqual(proxy.targets, [local.url.host])
  } finally {
    await local.stop()
    proxy.close()
    await runtime.close()
    await rm(root, { recursive: true, force: true })
  }
})

test("proxy streams responses and forwards cancellation", async () => {
  const proxy = await proxyFixture()
  try {
    for (const url of [proxy.http, proxy.socks]) {
      const transport = createProxy({ url, username: "", password: "", bypassLocal: true })!
      const stop = new AbortController()
      const response = await transport.fetch(
        new Request("http://example.invalid/stall", { signal: stop.signal }),
      )
      const reader = response.body!.getReader()
      assert.equal(new TextDecoder().decode((await reader.read()).value), "started")
      stop.abort()
      await assert.rejects(reader.read())
    }
  } finally {
    proxy.close()
  }
})
