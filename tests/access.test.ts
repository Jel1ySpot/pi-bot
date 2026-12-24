import { setTimeout as sleep } from "node:timers/promises"
import { test } from "node:test"
import { expect } from "expect"
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { serve } from "../src/server"
import { sha } from "../src/packages"
import { httpClient } from "../src/remote"
import type { HostMonitor } from "../src/sdk"

test("shared key, session revocation, restart and developer credential isolation", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-access-"))
  const override = process.env.PI_BOT_KEY === undefined ? undefined : crypto.randomUUID()
  let app = await serve(root, 0, undefined, override)
  try {
    const file = join(root, "access.key")
    const key = override ?? readFileSync(file, "utf8").trim()
    if (process.env.PI_BOT_KEY === undefined) {
      expect(statSync(file).mode & 0o777).toBe(0o600)
      expect(key).toHaveLength(43)
    }
    const post = (path: string, headers: Record<string, string> = {}) =>
      fetch(new URL(path, app.server.url), {
        method: "POST",
        headers: { "X-Pi": "1", "Content-Type": "application/json", ...headers },
        body: "{}",
      })
    const bearer = { Authorization: "Bearer " + key }
    for (const path of [
      "api/state",
      "api/dev/create",
      "api/watch",
      "api/send",
      "api/settings/update",
      "api/action",
      "mcp",
    ]) {
      expect((await post(path)).status).toBe(401)
      expect((await post(path, { Authorization: "Bearer wrong" })).status).toBe(401)
    }
    expect((await post("api/state?key=" + key)).status).toBe(401)
    expect((await post("auth/login", { Authorization: "Bearer wrong" })).status).toBe(401)
    expect((await post("auth/login", { ...bearer, Origin: "https://example.org" })).status).toBe(
      403,
    )
    const login = await post("auth/login", bearer)
    expect(login.status).toBe(204)
    const cookie = login.headers.get("set-cookie")!
    expect(cookie).toContain("HttpOnly")
    expect(cookie).toContain("SameSite=Strict")
    expect(cookie).not.toContain(key)
    const session = { Cookie: cookie.split(";")[0]! }
    expect((await post("auth/session", session)).status).toBe(204)
    expect((await post("api/state", { ...session, Authorization: "Bearer wrong" })).status).toBe(
      401,
    )
    expect((await post("mcp", session)).status).toBe(401)
    const state = await post("api/state", session)
    expect(state.status).toBe(200)
    expect(await state.text()).not.toContain(key)
    const client = httpClient(app.server.url + "api/", key)
    const monitor = await client.call<HostMonitor>("webui", "monitor")
    expect(monitor.total).toBeGreaterThan(0)
    expect(monitor.rss).toBeGreaterThan(0)
    expect(monitor.samples.at(-1)?.memory).toBeGreaterThanOrEqual(0)
    expect(monitor.samples.at(-1)?.memory).toBeLessThanOrEqual(100)
    expect(JSON.stringify(monitor)).not.toContain(key)
    await expect(client.call("webui", "monitor", {})).rejects.toThrow("无需参数")
    await client.plugins.disable("webui")
    await expect(client.call("webui", "monitor")).rejects.toThrow("不可用")
    await client.plugins.enable("webui")
    expect((await client.call<HostMonitor>("webui", "monitor")).samples[0]?.cpu).toBeNull()
    const { token } = await client.plugins.develop("test")
    expect((await post("api/state", { Authorization: "Bearer " + token })).status).toBe(401)
    const watch = (await post("api/watch", session)).body!.getReader()
    expect((await watch.read()).done).toBe(false)
    expect((await post("auth/logout", session)).status).toBe(204)
    expect((await watch.read()).done).toBe(true)
    expect((await post("api/state", session)).status).toBe(401)
    const before = (await post("auth/login", bearer)).headers.get("set-cookie")!
    await app.close()
    app = await serve(root, 0, undefined, override)
    expect((await post("api/state", { Cookie: before.split(";")[0]! })).status).toBe(401)
    expect((await post("api/state", bearer)).status).toBe(200)
  } finally {
    await app.close()
    rmSync(root, { force: true, recursive: true })
  }
})

test("authenticated plugin routes follow setup, rollback, cancellation and unloading", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-route-"))
  const app = await serve(root, 0, undefined, "route-key")
  try {
    const p = app.runtime.plugins
    const { id, token } = await p.develop("web-test")
    const push = (extra = "") => {
      const js = Buffer.from(`export default {setup(c){
        c.route("POST","/demo/echo",async (req,client)=>Response.json({
          body:await req.text(),headers:[req.headers.get("authorization"),req.headers.get("cookie")],
          models:await client.models()
        }))
        c.route("GET","/demo/wait",(req,client,signal)=>new Promise(resolve=>{
          c.set("waiting",true)
          signal.addEventListener("abort",()=>resolve(new Response("aborted")))
        }))
        c.action("waiting",()=>c.get("waiting"))
        ${extra}
      }}`)
      return p.push(token, {
        manifest: {
          api: 1,
          id,
          name: id,
          description: "",
          version: "1.0.0",
          files: { "plugin.js": sha(js) },
        },
        files: { "plugin.js": js },
      })
    }
    const headers = { Authorization: "Bearer route-key", Cookie: "private=value" }
    const url = new URL("demo/echo?q=1", app.server.url)
    const echo = () => fetch(url, { method: "POST", headers, body: "abc" })
    await expect(push('throw Error("failed setup")')).rejects.toThrow("failed setup")
    expect((await echo()).status).toBe(404)
    await push()
    expect((await fetch(url, { method: "POST" })).status).toBe(401)
    expect((await fetch(url, { headers })).status).toBe(404)
    const plugin = p.list().find((x) => x.manifest.id === id)!
    const asset = new URL("/plugin/" + id + "/" + plugin.revision + "/plugin.js", url)
    expect((await fetch(asset)).status).toBe(401)
    expect((await fetch(asset, { headers })).status).toBe(200)
    await expect(push('c.route("POST","/demo/echo",()=>{})')).rejects.toThrow("重复")
    for (const path of [
      "/api/send",
      "/mcp",
      "/npm/foo",
      "/plugin/x",
      "/auth/login",
      "/demo/../x",
    ]) {
      await expect(push('c.route("POST","' + path + '",()=>{})')).rejects.toThrow("保留")
    }
    expect(await (await echo()).json()).toEqual({
      body: "abc",
      headers: [null, null],
      models: ["local/echo"],
    })
    await p.reload(id)
    const waiting = fetch(new URL("/demo/wait", url), {
      headers,
      signal: AbortSignal.timeout(3000),
    })
    const client = app.runtime.client("tester", AbortSignal.timeout(2000))
    while (!(await client.call(id, "waiting"))) await sleep(5)
    await p.disable(id)
    expect(await (await waiting).text()).toBe("aborted")
    expect((await echo()).status).toBe(404)
  } finally {
    await app.close()
    rmSync(root, { force: true, recursive: true })
  }
})
