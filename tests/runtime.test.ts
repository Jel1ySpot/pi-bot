import { setTimeout as sleep } from "node:timers/promises"
import { test, afterEach } from "node:test"
import { expect } from "expect"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createRequire } from "node:module"
import { Runtime, type Builtin } from "../src/runtime"
import { Packages, sha, sourceURL, validate } from "../src/packages"
import type { Context, Incoming, Outgoing } from "../src/sdk"
import type { PluginEvent } from "../src/sdk"

const base = {
  api: 1 as const,
  id: "test",
  name: "Test",
  version: "1.0.0",
  description: "",
  files: {},
}
const dirs: string[] = []
function temp() {
  const dir = mkdtempSync(join(tmpdir(), "pi-test-"))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
const builtin = (id: string, setup: (c: Context) => void): Builtin => ({
  manifest: { ...base, id },
  enabled: true,
  plugin: { setup },
})
test("bot discovery, optional receipts and successful delivery notifications", async () => {
  let c!: Context
  const sent: (Outgoing & { id?: string })[] = []
  const app = new Runtime(temp(), [
    builtin("adapter", (ctx) => {
      ctx.bot("basic", () => {})
      ctx.bot(
        "full",
        (m) => {
          if (m.text === "bad") throw Error("not sent")
          return { id: "42" }
        },
        { status: () => ({ online: true }), contacts: () => [{ channel: "1", name: "A" }] },
      )
    }),
    builtin("consumer", (ctx) => {
      c = ctx
      c.on("bot.sent", (m) => {
        sent.push(m)
      })
      c.use("bot.send", (m, next) => next({ ...m, text: m.text.trim() }))
    }),
  ])
  try {
    await app.start()
    expect(await c.request("bot.status", { bot: "basic" })).toEqual({ contacts: false })
    expect(await c.request("bot.contacts", { bot: "basic" })).toEqual([])
    expect(await c.request("bot.status", { bot: "full" })).toEqual({ online: true, contacts: true })
    expect(await c.request("bot.contacts", { bot: "full" })).toEqual([{ channel: "1", name: "A" }])
    const outgoing = { bot: "full", channel: "1", text: " ok " }
    await c.request("bot.send", outgoing)
    await expect(c.request("bot.send", { ...outgoing, text: "bad" })).rejects.toThrow("not sent")
    expect(sent).toEqual([{ ...outgoing, text: "ok", id: "42" }])
    await app.plugins.disable("adapter")
    await expect(c.request("bot.status", { bot: "full" })).rejects.toThrow()
  } finally {
    await app.close()
  }
})
test("independent adapter, middleware, responder and provider", async () => {
  let receive!: (msg: Omit<Incoming, "bot">) => Promise<void>
  const sent: Outgoing[] = []
  const app = new Runtime(temp(), [
    builtin("adapter", (c) => {
      receive = c.bot("tg", (m) => {
        sent.push(m)
      })
    }),
    builtin("router", (c) =>
      c.on("bot.message", async (m, { signal }) => {
        const answer = await c.request(
          "model.generate",
          { model: "demo/x", messages: [{ role: "user", content: m.text }] },
          signal,
        )
        await m.reply(answer, { quote: true })
        await m.reply("done")
      }),
    ),
    builtin("middleware", (c) =>
      c.use("model.generate", (v, next) => next({ ...v, model: "demo/y" })),
    ),
    builtin("provider", (c) =>
      c.provider("demo", ["y"], (m) => m.model + ":" + m.messages[0]?.content),
    ),
  ])
  await app.start()
  await receive({ channel: "a", thread: "b", author: "c", id: "100", text: "hi" })
  expect(sent[0]).toEqual({ channel: "a", bot: "tg", thread: "b", quote: "100", text: "demo/y:hi" })
  expect(sent[1]?.quote).toBeUndefined()
  await app.plugins.disable("provider")
  expect(app.models()).toEqual([])
  await app.close()
})
test("plugin can install, reload, update, roll back, disable and uninstall another bundle", async () => {
  const root = temp(),
    url = "https://raw.githubusercontent.com/org/repo/main/manifest.json"
  const encode = (s: string) => new TextEncoder().encode(s)
  const build = (v: number) =>
    encode(
      `export default {setup(c){c.set("n",(c.get("n")||0)+1);c.provider("hot",["v${v}"],()=>String(c.get("n")));c.ui({id:"p",slot:"page",title:"test"})}}`,
    )
  let js = build(1)
  const packages = new Packages(join(root, "packages"), async (u) =>
    u.pathname.endsWith(".json")
      ? encode(JSON.stringify({ ...base, files: { "plugin.js": sha(js) } }))
      : js,
  )
  let ctx!: Context
  let app = new Runtime(
    root,
    [
      builtin("manager", (c) => {
        ctx = c
      }),
    ],
    packages,
  )
  await app.start()
  const p = ctx.plugins
  await p.install(url)
  expect(app.models()).toEqual([])
  await p.enable("test")
  expect(app.models()).toEqual(["hot/v1"])
  await p.reload("test")
  expect(await ctx.request("model.generate", { model: "hot/v1", messages: [] })).toBe("2")
  const previous = await p.preview(url)
  js = build(2)
  await expect(p.update("test", url, previous.digest)).rejects.toThrow("清单")
  await p.update("test")
  expect(app.models()).toEqual(["hot/v2"])
  js = encode('export default {setup(){throw Error("oops")}}')
  await expect(p.update("test")).rejects.toThrow("oops")
  expect(app.models()).toEqual(["hot/v2"])
  await app.close()
  app = new Runtime(root, [], packages)
  await app.start()
  expect(app.models()).toEqual(["hot/v2"])
  await app.plugins.disable("test")
  expect(app.plugins.list()[0]?.extensions).toEqual([])
  await app.plugins.uninstall("test")
  expect(app.plugins.list()).toEqual([])
  await app.close()
})
test("CommonJS teardown releases the cache and parent references after disposal", async () => {
  const app = new Runtime(temp())
  const p = app.plugins
  const { cache } = createRequire(import.meta.url)
  const bundle = (code: string) => {
    const js = Buffer.from(code)
    return { manifest: { ...base, files: { "plugin.cjs": sha(js) } }, files: { "plugin.cjs": js } }
  }
  const build = bundle(`let calls = 0
    module.exports = {setup(ctx) {
      ctx.action("count", () => ++calls)
      ctx.dispose(() => {
        module.exports.cachedAtDispose = require.cache[__filename] === module
        module.exports.linkedAtDispose = module.parent.children.includes(module)
      })
    }}`)
  const count = () => app.action(base.id, "count", null, AbortSignal.timeout(1000))
  try {
    await app.start()
    const { id, token } = await p.develop(base.id)
    const { digest } = await p.push(token, build)
    const key = join(app.packages.path(id, digest), "plugin.cjs")
    const first = cache[key]
    expect(first).toBeDefined()
    const parent = first!.parent!
    const expectLoaded = (...keys: string[]) => {
      const local = (path: string) => path.startsWith(app.packages.root + "/")
      const children = parent.children.filter((m) => local(m.filename))
      keys.sort()
      expect(Object.keys(cache).filter(local).sort()).toEqual(keys)
      expect(children.map((m) => m.filename).sort()).toEqual(keys)
      for (const child of children) expect(cache[child.filename]).toBe(child)
    }
    expectLoaded(key)
    const sibling = await p.develop("sibling")
    const other = await p.push(sibling.token, {
      ...build,
      manifest: { ...build.manifest, id: sibling.id },
    })
    const siblingKey = join(app.packages.path(sibling.id, other.digest), "plugin.cjs")
    const second = cache[siblingKey]!
    expectLoaded(key, siblingKey)
    expect(await count()).toBe(1)
    await p.reload(id)
    expect(first!.exports.cachedAtDispose).toBe(true)
    expect(first!.exports.linkedAtDispose).toBe(true)
    expect(first!.parent).toBeNull()
    expectLoaded(key, siblingKey)
    expect(cache[key]).not.toBe(first)
    expect(await count()).toBe(1)
    await p.push(token, build)
    expectLoaded(key, siblingKey)
    expect(await count()).toBe(1)
    const broken = bundle('exports.default = { setup() { throw Error("broken") } }')
    await expect(p.push(token, broken)).rejects.toThrow("broken")
    expectLoaded(key, siblingKey)
    expect(await count()).toBe(1)
    await p.disable(id)
    expectLoaded(siblingKey)
    await p.enable(id)
    expect(await count()).toBe(1)
    await p.uninstall(id)
    expectLoaded(siblingKey)
    expect(cache[siblingKey]).toBe(second)
    await p.uninstall(sibling.id)
    expectLoaded()
  } finally {
    await app.close()
  }
})
test("reject unsafe paths and untrusted hosts", () => {
  expect(() => validate(base)).toThrow("入口")
  const hash = "a".repeat(64)
  expect(() => validate({ ...base, files: { "plugin.js": hash, "plugin.cjs": hash } })).toThrow(
    "入口",
  )
  expect(() => sourceURL("https://127.0.0.1/a/b/c/manifest.json")).toThrow()
  expect(() =>
    validate({ ...base, files: { "plugin.js": "a".repeat(64), "assets/../x": "b".repeat(64) } }),
  ).toThrow()
})

test("lifecycle brackets teardown, isolates observers and reports rollback", async () => {
  const log: string[] = []
  const events: PluginEvent[] = [
    "plugin.starting",
    "plugin.started",
    "plugin.stopping",
    "plugin.stopped",
    "plugin.failed",
    "plugin.reloaded",
  ]
  let fail = false
  const app = new Runtime(temp(), [
    builtin("watcher", (c) => {
      for (const event of events)
        c.on(event, (m) => {
          if (m.id === "target") log.push(event + ":" + m.reason)
        })
      c.on("app.ready", (m) => {
        log.push(m.running.join(","))
      })
      c.on("app.stopping", () => {
        log.push("closing")
      })
      c.on("plugin.reloaded", () => {
        throw Error("observer failure")
      })
    }),
    builtin("target", (c) => {
      c.dispose(() => {
        log.push("dispose")
      })
      if (fail) {
        fail = false
        throw Error("bad setup")
      }
      c.on("plugin.stopping", (m) => {
        if (m.id === c.id) log.push("self")
      })
    }),
  ])
  await app.start()
  await app.plugins.reload("target")
  fail = true
  await expect(app.plugins.reload("target")).rejects.toThrow("bad setup")
  expect(app.plugins.list().find((p) => p.manifest.id === "target")?.running).toBe(true)
  await app.close()
  expect(log).toEqual([
    "plugin.starting:boot",
    "plugin.started:boot",
    "watcher,target",
    "plugin.stopping:reload",
    "self",
    "dispose",
    "plugin.stopped:reload",
    "plugin.starting:reload",
    "plugin.started:reload",
    "plugin.reloaded:reload",
    "plugin.stopping:reload",
    "self",
    "dispose",
    "plugin.stopped:reload",
    "plugin.starting:reload",
    "dispose",
    "plugin.failed:reload",
    "plugin.starting:rollback",
    "plugin.started:rollback",
    "closing",
    "plugin.stopping:shutdown",
    "self",
    "dispose",
    "plugin.stopped:shutdown",
  ])
})
test("scheduled callbacks respect plugin scope and named jobs recover once after restart", async () => {
  const path = temp(),
    calls: string[] = []
  let ctx!: Context
  const plugin = builtin("tasks", (c) => {
    ctx = c
    c.scheduler.register("remind", (v) => {
      calls.push(String(v))
    })
  })
  let app = new Runtime(path, [plugin])
  await app.start()
  const cancel = ctx.scheduler.after(10, () => {
    calls.push("cancelled")
  })
  expect(cancel()).toBe(true)
  ctx.scheduler.at(new Date(), () => {
    calls.push("at")
  })
  ctx.scheduler.after(4, () => {
    calls.push("after")
  })
  await sleep(25)
  expect(calls).toEqual(["at", "after"])
  ctx.scheduler.after(200, () => {
    calls.push("leak")
  })
  const id = ctx.scheduler.schedule("remind", Date.now() + 30000, "cancelled")
  expect(ctx.scheduler.cancel(id)).toBe(true)
  ctx.scheduler.schedule("remind", Date.now() + 100, "wake")
  expect(ctx.scheduler.list()).toHaveLength(1)
  await app.close()
  await sleep(225)
  app = new Runtime(path, [plugin])
  await app.start()
  await sleep(20)
  expect(calls).toEqual(["at", "after", "wake"])
  expect(ctx.scheduler.list()).toHaveLength(0)
  await app.plugins.reload("tasks")
  await sleep(10)
  expect(calls).toHaveLength(3)
  await app.close()
})
