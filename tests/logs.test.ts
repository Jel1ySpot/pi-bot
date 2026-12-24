import { test } from "node:test"
import assert from "node:assert/strict"
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
  symlinkSync,
} from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { Logs } from "../src/logs"
import { Runtime } from "../src/runtime"
import { serve } from "../src/server"
import { httpClient } from "../src/remote"
import type { Context, HostLogs } from "../src/sdk"

const defaults = { level: "info", keepBackups: true, maxFileMB: 1, days: 7 } as const
function temp(t: import("node:test").TestContext) {
  const root = mkdtempSync(join(tmpdir(), "pi-logs-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}
function day(offset: number) {
  const date = new Date()
  date.setDate(date.getDate() + offset)
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-")
}

test("each runtime owns its log, settings take effect immediately and stale plugin loggers stop", async (t) => {
  const root = temp(t)
  let ctx!: Context
  const runtime = new Runtime(root, [
    {
      enabled: true,
      manifest: {
        api: 1,
        id: "sample",
        version: "1.0.0",
        name: "sample",
        files: {},
        description: "",
        settings: { credential: { label: "密钥", secret: true } },
      },
      plugin: {
        setup(c) {
          ctx = c
          const values = c.settings.register({
            nested: { type: "array", label: "nested", items: { label: "密钥", secret: true } },
          })
          if (values.nested.length) c.log.info("配置 " + values.nested[0] + " ok")
          if (c.config.credential) c.log.info(c.config.credential)
        },
      },
    },
  ])
  const isolated = new Runtime(temp(t))
  try {
    await runtime.start()
    ctx.log.debug("filtered")
    ctx.log.info("line 1\nline 2")
    ctx.log.warn("warning")
    ctx.log.error("failure")
    assert.deepEqual(
      runtime.logs.read({ limit: 3 }).entries.map((e) => e.level),
      ["error", "warn", "info"],
    )
    assert.equal(
      runtime.logs.read().entries.some((e) => e.message === "filtered"),
      false,
    )
    assert.deepEqual(isolated.logs.read().entries, [])
    await runtime.settings.update("$app", {
      logging: { ...defaults, level: "debug" },
      proxy: { url: "http://localhost:8080", username: "tester", password: "proxy-value" },
    })
    ctx.log.debug("debugging")
    assert.equal(runtime.logs.read({ limit: 1 }).entries[0]?.message, "debugging")
    ctx.log.info(ctx.proxyUrl!)
    ctx.log.info("proxy-value")
    await runtime.settings.update("sample", { credential: "hidden-one", nested: ["hidden-two"] })
    const old = ctx
    await runtime.plugins.reload("sample")
    old.log.info("obsolete")
    ctx.log.info("current")
    assert.equal(runtime.logs.read().entries[0]?.source, "sample")
    assert.equal(runtime.logs.read().entries[0]?.message, "current")
    assert.doesNotMatch(
      readFileSync(join(root, "logs/pi-bot.log"), "utf8"),
      /hidden-one|hidden-two|obsolete|proxy-value|tester/,
    )
    for (const invalid of [
      { level: "trace" },
      { maxFileMB: 0 },
      { maxFileMB: 1.5 },
      { days: -1 },
      { days: 2.5 },
      { days: 366 },
    ])
      await assert.rejects(
        runtime.settings.update("$app", { logging: { ...defaults, ...invalid } }),
      )
  } finally {
    await isolated.close()
    await runtime.close()
  }
  const next = new Runtime(root)
  try {
    assert.equal(next.logs.read().settings.level, "debug")
    assert.ok(next.logs.read().entries.some((e) => e.message === "current"))
    await next.settings.reset("$app")
    assert.equal(next.logs.read().settings.level, "info")
  } finally {
    await next.close()
  }
})

test("UTF-8 size cap rolls sequential volumes, including after restart; WebUI only reads the main file", (t) => {
  const root = temp(t)
  const path = join(root, "pi-bot.log")
  const volume = (n: number) => join(root, "pi-bot-" + day(0) + ".00" + n + ".log")
  let logs = new Logs(root)
  t.after(() => logs.close())
  logs.configure(defaults, [])
  const line = "日志🌙".repeat(480)
  for (let i = 0; i < 130; i++) logs.logger("one").info(line + i)
  const tail = logs.read({ limit: 100 }).entries
  assert.equal(tail.length, 100)
  assert.deepEqual(
    tail.map((e) => e.message),
    Array.from({ length: 100 }, (_, i) => line + (129 - i)),
  )
  for (let i = 130; i < 230; i++) logs.logger("one").info(line + i)
  assert.equal(readdirSync(root).length, 2)
  assert.ok(statSync(volume(1)).size <= 1048576)
  assert.ok(statSync(volume(1)).size > 1040000)
  assert.equal(statSync(path).mode & 0o777, 0o600)
  assert.equal(
    logs.read({ limit: 1000 }).entries.length,
    readFileSync(path, "utf8").trim().split("\n").length,
  )
  logs.close()
  logs = new Logs(root)
  logs.configure(defaults, [])
  for (let i = 230; i < 450; i++) logs.logger("two").info(line + i)
  assert.equal(readdirSync(root).length, 3)
  assert.ok(statSync(volume(2)).size <= 1048576)
  assert.ok(logs.read().entries.every((e) => e.source === "two"))
  assert.equal(
    [volume(1), volume(2), path].flatMap((file) => readFileSync(file, "utf8").trim().split("\n"))
      .length,
    450,
  )
  logs.configure({ ...defaults, keepBackups: false }, [])
  for (let i = 0; i < 220; i++) logs.logger("three").info(line + i)
  assert.equal(readdirSync(root).length, 3)
  assert.ok(statSync(path).size <= 1048576)
  assert.ok(logs.read().entries.every((e) => e.source === "three"))
})

test("midnight across restart, retention cutoff and unrelated files", (t) => {
  const root = temp(t)
  const logs = new Logs(root)
  t.after(() => logs.close())
  const path = join(root, "pi-bot.log")
  writeFileSync(path, "yesterday\n")
  const yesterday = new Date(day(-1) + "T12:00:00")
  utimesSync(path, yesterday, yesterday)
  const archive = (offset: number) => "pi-bot-" + day(offset) + ".001.log"
  for (const name of [archive(-8), archive(-7), "other.log", archive(-9) + ".save"])
    writeFileSync(join(root, name), "old")
  logs.configure(defaults, [])
  logs.logger("$runtime").info("today")
  assert.deepEqual(
    readdirSync(root).sort(),
    [archive(-7), archive(-1), "other.log", archive(-9) + ".save", "pi-bot.log"].sort(),
  )
  logs.configure({ ...defaults, days: 1 }, [])
  assert.ok(!readdirSync(root).includes(archive(-7)))
  assert.equal(readFileSync(join(root, archive(-1)), "utf8"), "yesterday\n")
  assert.equal(logs.read().entries.length, 1)
})

test("WebUI action validates limit, refuses paths and masks credentials before writing", async (t) => {
  const root = temp(t)
  const key = crypto.randomUUID()
  const app = await serve(root, 0, undefined, key)
  try {
    const client = httpClient(app.server.url + "api/", key)
    const local = app.runtime.client("test", new AbortController().signal)
    const { token } = await client.plugins.develop("example")
    for (const value of [
      key,
      token,
      "Bearer short-key",
      "api_key=test-value",
      "http://user:pw@example.org/",
      "Cookie: session=abc",
    ])
      app.runtime.log.info(value)
    const disk = readFileSync(join(root, "logs/pi-bot.log"), "utf8")
    for (const value of [key, token, "short-key", "test-value", "user:pw", "session=abc"])
      assert.ok(!disk.includes(value))
    for (const api of [client, local]) {
      const result = await api.call<HostLogs>("webui", "logs", { limit: 2 })
      assert.equal(result.entries.length, 2)
      assert.ok(!JSON.stringify(result).includes(key))
      for (const body of [
        { limit: 0 },
        { limit: 1001 },
        { limit: 1.5 },
        { limit: "1" },
        { file: "../access.key" },
        [],
        false,
      ])
        await assert.rejects(api.call("webui", "logs", body))
    }
    assert.ok(!JSON.stringify(await client.state()).includes("已隐藏"))
    await client.plugins.disable("webui")
    await assert.rejects(client.call("webui", "logs"))
  } finally {
    await app.close()
  }
})

test("unsafe main file does not prevent host operation or expose its target", (t) => {
  const root = temp(t)
  const target = join(root, "unrelated")
  writeFileSync(target, "private")
  symlinkSync(target, join(root, "pi-bot.log"))
  const logs = new Logs(root)
  t.after(() => logs.close())
  logs.configure(defaults, [])
  logs.logger("a").info("no write")
  assert.ok(logs.read().failure)
  assert.equal(readFileSync(target, "utf8"), "private")
})
