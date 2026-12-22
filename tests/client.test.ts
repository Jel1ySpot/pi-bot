import { spawn } from "node:child_process"
import { once } from "node:events"
import { setTimeout as sleep } from "node:timers/promises"
import { test } from "node:test"
import { expect } from "expect"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Client, Context } from "../src/sdk"
import { Runtime } from "../src/runtime"
import { builtins } from "../src/builtins"
import { httpClient } from "../src/remote"
import { serve } from "../src/server"
import { Packages, sha } from "../src/packages"

test("headless CLI stays available without an HTTP listener and closes on SIGTERM", async () => {
  const root = mkdtempSync(join(tmpdir(), "headless-"))
  const child = spawn("dist-nano/pi-bot", ["--data_path", root, "--headless", "--port", "0"], {
    stdio: ["ignore", "pipe", "inherit"],
  })
  const exited = once(child, "exit")
  try {
    const [first] = await once(child.stdout, "data")
    expect(String(first)).toContain("headless")
    await sleep(80)
    expect(child.exitCode).toBeNull()
    child.kill("SIGTERM")
    expect((await exited)[0]).toBe(0)
  } finally {
    if (child.exitCode === null) child.kill()
    await exited
    rmSync(root, { recursive: true, force: true })
  }
})

const url = "https://raw.githubusercontent.com/org/repo/main/manifest.json"
function fixture(dir: string) {
  const bytes = (s: string) => new TextEncoder().encode(s)
  const js = bytes(`export default {setup(c){
    const {token}=c.settings.register({token:{label:"token",secret:true}})
    c.beforeModel(d=>{if(d.messages.at(-1)?.content==="isolate")d.messages.unshift({role:"system",content:"before"})})
    c.context(d=>{if(d.messages.at(-1)?.content==="isolate")d.messages.unshift({role:"system",content:"after"})})
    c.action("probe",async id=>({configured:!!token,models:await c.client.models(),title:(await c.client.settings.get(id)).name}))
    c.provider("demo",["fast"],q=>{
      const text=q.messages.map(m=>m.content).join("|")
      q.delta?.(text)
      return text
    })
  }}`)
  return new Packages(join(dir, "packages"), async (u) =>
    u.pathname.endsWith(".json")
      ? bytes(
          JSON.stringify({
            api: 1,
            id: "probe",
            version: "1.0.0",
            name: "Probe",
            description: "",
            files: { "plugin.js": sha(js) },
          }),
        )
      : js,
  )
}

async function contract(client: Client) {
  const { plugins, settings, chat } = client
  const preview = await plugins.preview(url)
  await plugins.install(url, preview.digest)
  await plugins.enable("probe")
  await plugins.update("probe")
  await plugins.reload("probe")
  expect(await client.models()).toContain("demo/fast")
  expect((await settings.list()).map((s) => s.id)).toContain("probe")
  const first = await settings.get("probe")
  await settings.update("probe", { token: "test-secret" }, first.revision)
  await expect(settings.reset("probe", first.revision)).rejects.toThrow("配置已更改")
  expect(JSON.stringify(await settings.list())).not.toContain("test-secret")
  expect(JSON.stringify(await client.state())).not.toContain("test-secret")
  expect((await settings.get("probe")).values.token).toHaveProperty("$keep")
  expect(await client.call("probe", "probe", "$app")).toMatchObject({
    configured: true,
    title: "应用设置",
  })
  await settings.reset("probe")
  expect(await client.call("probe", "probe", "$app")).toMatchObject({ configured: false })

  const app = await settings.get("$app")
  await settings.update(
    "$app",
    { historyLimit: 1, systemPrompt: "rule", defaultModel: "demo/fast" },
    app.revision,
  )
  await expect(settings.update("$app", { historyLimit: 2 }, app.revision)).rejects.toThrow(
    "配置已更改",
  )
  await expect(settings.update("$app", { timeout: 1.5 })).rejects.toThrow("整数")
  await expect(settings.update("$app", null!)).rejects.toThrow("缺少设置")
  const chunks: string[] = []
  const { conversation, turn } = await chat.send("hello", {
    started: () => chunks.push("start"),
    delta: (t) => chunks.push(t),
  })
  expect(chunks).toEqual(["start", "rule|hello"])
  expect(turn.status).toBe("complete")
  expect((await chat.send("world", { conversation })).turn.content).toBe("rule|world")
  expect((await chat.retry(conversation)).turn.content).toBe("rule|world")
  expect(await chat.history(conversation)).toHaveLength(4)
  const isolated = await chat.send("isolate", { middleware: false })
  expect(isolated.turn.content).toBe("rule|isolate")
  expect(
    (
      await chat.retry(isolated.conversation, {
        middleware: { allow: [], events: { "context.prepare": { allow: ["probe"] } } },
      })
    ).turn.content,
  ).toBe("after|rule|isolate")
  expect((await chat.retry(isolated.conversation)).turn.content).toBe("after|before|rule|isolate")
  await chat.delete(isolated.conversation)
  await expect(chat.send("isolate", { middleware: { allow: ["bad id"] } })).rejects.toThrow(
    "中间件策略",
  )
  expect(await chat.list()).toHaveLength(1)
  await chat.rename(conversation, "new")
  expect((await chat.list())[0]?.title).toBe("new")
  await chat.delete(conversation)
  expect(await chat.history(conversation)).toHaveLength(0)
  await plugins.disable("probe")
  expect(await client.models()).not.toContain("demo/fast")
  await plugins.uninstall("probe")
  expect((await plugins.list()).some((p) => p.manifest.id === "probe")).toBe(false)
  await settings.reset("$app")
  expect((await client.state()).preferences.historyLimit).toBe(80)
}

test("plugin Client without a web server shares the public contract and signals changes", async () => {
  const root = mkdtempSync(join(tmpdir(), "local-client-"))
  const changed: string[] = []
  let ctx!: Context
  const app = new Runtime(
    root,
    [
      ...builtins,
      {
        manifest: {
          api: 1,
          id: "manager",
          name: "Manager",
          version: "1.0.0",
          description: "",
          files: {},
        },
        enabled: true,
        plugin: {
          setup(c) {
            ctx = c
            c.on("settings.changed", (e) => {
              changed.push(e.id + "." + e.operation)
            })
          },
        },
      },
    ],
    fixture(root),
  )
  try {
    await app.start()
    await contract(ctx.client)
    expect(changed).toEqual(["probe.update", "probe.reset", "$app.update", "$app.reset"])
    await ctx.settings.update("$app", { timeout: 99 })
    await ctx.plugins.disable("manager")
    await expect(ctx.client.models()).rejects.toThrow()
  } finally {
    await app.close()
  }
  const next = new Runtime(root)
  try {
    expect(next.preferencesView.timeout).toBe(99)
  } finally {
    await next.close()
    rmSync(root, { recursive: true, force: true })
  }
})
test("fetch Client runs the same contract through the loopback transport", async () => {
  const root = mkdtempSync(join(tmpdir(), "remote-client-"))
  const app = await serve(root, 0, fixture(root), "test-key")
  try {
    await contract(httpClient(app.server.url + "api/", "test-key"))
  } finally {
    await app.close()
    rmSync(root, { recursive: true, force: true })
  }
})
