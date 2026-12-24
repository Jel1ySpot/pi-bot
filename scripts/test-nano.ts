import { spawn } from "node:child_process"
import { once } from "node:events"
import { listen } from "../src/platform"
import { unpack } from "../tests/archive"
import { proxyFixture } from "../tests/proxy-fixture"
import assert from "node:assert/strict"
import { cp, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { httpClient } from "../src/remote"
import type { HostLogs, HostMonitor } from "../src/sdk"
import { sha } from "../src/packages"
import { Client, StreamableHTTPClientTransport } from "../src/mcp-deps"

const root = await mkdtemp(join(tmpdir(), "pi-nano-"))
const bundle = join(root, "bundle")
await cp("dist-nano/pi-bot", bundle)
const data = join(root, "data")
const key = crypto.randomUUID()
const bodies: { path: string; body: any }[] = []
const received = Promise.withResolvers<void>()
const cancelled = Promise.withResolvers<void>()
const mock = await listen({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    if (new URL(req.url).pathname === "/v1/models")
      return Response.json({ data: [{ id: "sample" }] })
    const path = new URL(req.url).pathname
    const body = (await req.json()) as any
    bodies.push({ path, body })
    if (body.messages?.at(-1)?.content === "cancel-test") {
      received.resolve()
      await once(req.signal, "abort")
      cancelled.resolve()
      return new Response(null, { status: 204 })
    }
    if (path === "/api/chat")
      return new Response(
        JSON.stringify({ message: { role: "assistant", content: "ollama-ok" }, done: true }) + "\n",
      )
    if (!path.endsWith("/chat/completions"))
      return Response.json({ error: { message: "end of fixture" } }, { status: 400 })
    const tool = body.tools?.[0]?.function
    const call = tool && !body.messages.some((m: any) => m.role === "tool")
    const chunk = {
      id: "chatcmpl-1",
      created: 1,
      model: body.model,
      object: "chat.completion.chunk",
      choices: [
        {
          index: 0,
          delta: call
            ? {
                role: "assistant",
                tool_calls: [
                  {
                    index: 0,
                    id: "call_test",
                    type: "function",
                    function: { name: tool.name, arguments: "{}" },
                  },
                ],
              }
            : { role: "assistant", content: "nano-ok" },
          finish_reason: call ? "tool_calls" : "stop",
        },
      ],
    }
    return new Response("data: " + JSON.stringify(chunk) + "\n\ndata: [DONE]\n\n", {
      headers: { "content-type": "text/event-stream" },
    })
  },
})
async function launch() {
  const reserve = await listen({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() })
  const port = String(reserve.port)
  await reserve.stop(true)
  const child = spawn(bundle, ["--port", port, "--data_path", data], {
    cwd: root,
    env: {
      ...process.env,
      PATH: root,
      NANOJS_EXTRACT_DIR: join(root, "cache"),
      PI_BOT_KEY: key,
    },
    stdio: ["ignore", "pipe", "inherit"],
  })
  const url = "http://127.0.0.1:" + port + "/"
  const client = httpClient(url + "api/", key)
  const exited = once(child, "exit")
  const close = async () => {
    if (child.exitCode === null) child.kill()
    const timer = setTimeout(() => child.kill(9), 3000)
    const [status] = await exited
    clearTimeout(timer)
    assert.equal(status, 0)
  }
  const timer = setTimeout(() => child.kill(9), 10000)
  await Promise.race([once(child.stdout, "data"), exited])
  clearTimeout(timer)
  if (child.exitCode !== null) throw Error("NanoJS 启动失败")
  return { url, client, close }
}

let app = await launch()
try {
  const { url, client } = app
  const monitor = await client.call<HostMonitor>("webui", "monitor")
  assert.match(monitor.runtime, /^NanoJS /)
  assert.ok(monitor.rss > 0 && monitor.total > 0 && monitor.cores > 0 && monitor.samples.length)
  const page = await (await fetch(url)).text()
  assert.match(page, /Pi Bot/)
  for (const [, file] of page.matchAll(/(?:src|href)="([^"]+)"/g)) {
    const asset = await fetch(new URL(file!, url))
    assert.equal(asset.status, 200)
    assert.match(asset.headers.get("content-type")!, /javascript|css/)
  }
  assert.equal((await fetch(url + "api/state", { method: "POST" })).status, 401)
  assert.equal(
    (await fetch(url + "api/state", { headers: { Origin: "https://example.org" } })).status,
    403,
  )
  const login = await fetch(url + "auth/login", {
    method: "POST",
    headers: { "X-Pi": "1", Authorization: "Bearer " + key },
  })
  assert.equal(login.status, 204)
  const cookie = login.headers.get("set-cookie")!.split(";")[0]!
  assert.equal(
    (await fetch(url + "auth/session", { method: "POST", headers: { "X-Pi": "1", cookie } }))
      .status,
    204,
  )
  const meta = (await (await fetch(url + "npm/create-pi-bot-plugin")).json()) as {
    "dist-tags": { latest: string }
    versions: Record<string, { dist: { tarball: string } }>
  }
  const tar = await fetch(meta.versions[meta["dist-tags"].latest]!.dist.tarball)
  assert.ok((await unpack(await tar.bytes())).has("package/sdk/sdk.ts"))
  for (const p of await client.plugins.list())
    if (p.enabled) assert.ok(p.running, p.manifest.id + " " + p.error)
  let delta = ""
  const { conversation, turn } = await client.chat.send("你好", {
    model: "local/echo",
    delta: (t) => {
      delta += t
    },
  })
  assert.equal(delta, turn.content)
  assert.match(delta, /你好/)
  const started = Promise.withResolvers<void>()
  const pending = client.chat.retry(conversation, { model: "local/echo", started: started.resolve })
  await started.promise
  await client.chat.stop(conversation)
  assert.equal((await pending).turn.status, "stopped")
  await client.chat.retry(conversation, { model: "local/echo" })
  console.log("WebUI, auth, initializer and echo passed")
  const { id, token } = await client.plugins.develop("nano-test")
  const js = Buffer.from(`let loads = 0
module.exports = {mount(root){root.textContent="mounted"}, setup(ctx){
 ctx.log.info("插件日志测试")
 ctx.action("runtime",()=>process.versions.nanojs)
 ctx.action("loads",()=>loads)
 ctx.action("json-format",(_,signal)=>ctx.request("model.generate",{
   model:"test/sample",messages:[{role:"user",content:"Respond in JSON"}],
   options:{response_format:{type:"json_object"}}
 },signal))
 loads++
 ctx.action("simd",()=>{
   // (func (export "x") (result i32) i32.const 42 i32x4.splat i32x4.extract_lane 0)
   const bytes = Buffer.from("AGFzbQEAAAABBQFgAAF/AwIBAAcFAQF4AAAKCwEJAEEq/RH9GwAL","base64")
   return new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports.x()
 })
 ctx.action("cancel",()=>{
   const source = new AbortController()
   let signal = source.signal
   for(let i=0;i<8;i++) signal = AbortSignal.any([signal, new AbortController().signal])
   source.abort("cancelled")
   return signal.reason
 })
 ctx.action("save",()=>{ctx.contexts.create({model:"local/echo"}).save("saved");return true})
 ctx.action("load",()=>ctx.contexts.load("saved").snapshot().model)
 ctx.action("proxy",async (_,signal)=>{
   if(!ctx.proxyUrl) throw Error("Missing proxy")
   return (await ctx.fetch("http://example.invalid/probe",{method:"POST",body:"test",signal})).json()
 })
 ctx.tool({id:"check",description:"test",inputSchema:{type:"object"}},()=>({text:"tool-ok"}))
 }}`)
  await client.plugins.push(token, {
    manifest: {
      id,
      name: id,
      api: 1,
      version: "1.0.0",
      description: "",
      files: { "plugin.cjs": sha(js) },
    },
    files: { "plugin.cjs": js },
  })
  const logs = await client.call<HostLogs>("webui", "logs", { limit: 10 })
  assert.equal(logs.failure, undefined)
  assert.ok(logs.entries.some((entry) => entry.source === id && entry.message === "插件日志测试"))
  const revision = (await client.plugins.list()).find((p) => p.manifest.id === id)!.revision
  const entry = await fetch(url + "plugin/" + id + "/" + revision + "/plugin.cjs", {
    headers: { cookie },
  })
  assert.equal(entry.status, 200)
  assert.match(entry.headers.get("content-type")!, /javascript/)
  const browser = await import(
    "data:text/javascript;base64," + Buffer.from(await entry.bytes()).toString("base64")
  )
  const panel = { textContent: "" }
  browser.default.mount(panel)
  assert.equal(panel.textContent, "mounted")
  assert.equal(await client.call(id, "runtime"), "0.1.6")
  assert.equal(await client.call(id, "simd"), 42)
  assert.equal(await client.call(id, "cancel"), "cancelled")
  console.log("WebAssembly SIMD and nested AbortSignal cancellation passed")
  await client.call(id, "save")
  await client.plugins.reload(id)
  assert.equal(await client.call(id, "loads"), 1)
  assert.equal(await client.call(id, "load"), "local/echo")
  console.log("Plugin upload, reload and contexts passed")
  const mcp = new Client({ name: "nano-test", version: "1" })
  try {
    await mcp.connect(
      new StreamableHTTPClientTransport(new URL("mcp", url), {
        requestInit: { headers: { Authorization: "Bearer " + key } },
      }),
    )
    assert.ok((await mcp.listTools()).tools.some((t) => t.name === "chat.send"))
  } finally {
    await mcp.close()
  }
  console.log("MCP passed")
  await app.close()
  app = await launch()
  assert.equal((await app.client.chat.history(conversation)).at(-1)?.content, delta)
  assert.equal(await app.client.call(id, "load"), "local/echo")
  console.log("Restart and persistence passed")
  const proxy = await proxyFixture()
  try {
    for (const url of [proxy.http, proxy.socks]) {
      await app.client.settings.update("$app", {
        proxy: { url, username: "user", password: "p@ss" },
      })
      assert.deepEqual(await app.client.call(id, "proxy"), { data: [{ id: "proxied" }] })
      assert.equal(proxy.requests.at(-1)?.body, "test")
      assert.equal(
        proxy.requests.at(-1)?.auth,
        url === proxy.http ? "Basic " + Buffer.from("user:p@ss").toString("base64") : undefined,
      )
    }
    assert.deepEqual(proxy.targets, ["example.invalid:80"])
    const profile = {
      provider: "probe",
      api: "openai-completions",
      base: mock.url.origin + "/v1",
      models: ["sample"],
      key: "fixture",
    }
    await app.client.plugins.configure("model-service", { providers: [profile] })
    for (const url of [proxy.http, proxy.socks]) {
      await app.client.settings.update("$app", { proxy: { url, bypassLocal: false } })
      const reply = await app.client.chat.send("test", { model: "probe/sample" })
      assert.equal(reply.turn.content, "proxied")
    }
    await app.client.plugins.configure("model-service", {
      providers: [{ ...profile, api: "bedrock-converse-stream", base: "https://example.invalid" }],
    })
    await app.client.settings.update("$app", { proxy: { url: proxy.http } })
    await app.client.chat.send("test", { model: "probe/sample" })
    assert.equal(proxy.targets.at(-1), "example.invalid:443")
    await app.client.settings.reset("$app")
    console.log("HTTP and SOCKS5 proxy passed")
  } finally {
    proxy.close()
  }
  const base = mock.url.origin + "/v1"
  const profile = {
    provider: "test",
    preset: "custom",
    base,
    api: "openai-completions",
    models: ["sample"],
    key: "fixture",
  }
  assert.deepEqual(await app.client.call("model-service", "discover", profile), {
    ids: ["sample"],
    live: true,
  })
  await app.client.plugins.configure("model-service", { providers: [profile] })
  let streamed = ""
  const reply = await app.client.chat.send("test", {
    model: "test/sample",
    delta: (t) => {
      streamed += t
    },
  })
  assert.equal(reply.turn.content, "nano-ok")
  assert.equal(streamed, "nano-ok")
  assert.equal(bodies.at(-1)!.body.response_format, undefined)
  await app.client.call(id, "json-format")
  assert.deepEqual(bodies.at(-1)!.body.response_format, { type: "json_object" })
  const active = crypto.randomUUID()
  const running = app.client.chat.send("cancel-test", {
    conversation: active,
    model: "test/sample",
  })
  const deadline = AbortSignal.timeout(6000)
  const timedOut = once(deadline, "abort").then(() => {
    throw Error("模型取消超时")
  })
  await Promise.race([received.promise, timedOut])
  await app.client.chat.stop(active)
  assert.equal((await running).turn.status, "stopped")
  await Promise.race([cancelled.promise, timedOut])
  const withTool = await app.client.chat.send("tool", {
    model: "test/sample",
    tools: [id + "/check"],
  })
  assert.equal(withTool.turn.content, "nano-ok")
  assert.match(JSON.stringify(bodies.at(-1)!.body.messages.at(-1)), /tool-ok/)
  await app.client.plugins.configure("model-service", {
    providers: [{ ...profile, api: "ollama-chat", base: mock.url.origin }],
  })
  assert.equal(
    (await app.client.chat.send("test", { model: "test/sample" })).turn.content,
    "ollama-ok",
  )
  console.log("Model discovery, streaming, tools and Ollama passed")
  for (const api of [
    "openai-completions",
    "openai-responses",
    "anthropic-messages",
    "google-generative-ai",
  ]) {
    await app.client.plugins.configure("model-service", { providers: [{ ...profile, api }] })
    bodies.length = 0
    await app.client.chat.send([{ type: "image", src: "data:image/png;base64,AQID" }], {
      model: "test/sample",
    })
    assert.match(JSON.stringify(bodies), /AQID/, api)
  }
  console.log("Multimodal request mapping passed")
} finally {
  await mock.stop(true)
  await app.close()
  await rm(root, { recursive: true, force: true })
}
