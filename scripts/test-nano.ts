import assert from "node:assert/strict"
import { cp, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { httpClient } from "../src/remote"
import { sha } from "../src/packages"
import { Client, StreamableHTTPClientTransport } from "../src/mcp-deps"

const root = await mkdtemp(join(tmpdir(), "pi-nano-"))
const bundle = join(root, "bundle")
await cp("dist-nano/pi-bot", bundle)
const data = join(root, "data")
const key = crypto.randomUUID()
const mock = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    if (new URL(req.url).pathname === "/v1/models")
      return Response.json({ data: [{ id: "sample" }] })
    const body = (await req.json()) as { model: string }
    const chunk = {
      id: "chatcmpl-1",
      created: 1,
      model: body.model,
      object: "chat.completion.chunk",
      choices: [
        { index: 0, delta: { role: "assistant", content: "nano-ok" }, finish_reason: "stop" },
      ],
    }
    return new Response("data: " + JSON.stringify(chunk) + "\n\ndata: [DONE]\n\n", {
      headers: { "content-type": "text/event-stream" },
    })
  },
})
async function launch(withBun = true) {
  const reserve = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() })
  const port = String(reserve.port)
  await reserve.stop(true)
  const child = Bun.spawn([bundle, "--port", port, "--data_path", data], {
    cwd: root,
    env: {
      ...process.env,
      PATH: withBun ? process.env.PATH : root,
      NANOJS_EXTRACT_DIR: join(root, "cache"),
      PI_BOT_KEY: key,
    },
    stderr: "inherit",
    stdout: "pipe",
  })
  const url = "http://127.0.0.1:" + port + "/"
  const client = httpClient(url + "api/", key)
  const close = async () => {
    if (child.exitCode === null) child.kill()
    const timer = setTimeout(() => child.kill(9), 3000)
    const status = await child.exited
    clearTimeout(timer)
    assert.equal(status, 0)
  }
  const timer = setTimeout(() => child.kill(9), 10000)
  const started = await child.stdout.getReader().read()
  clearTimeout(timer)
  if (started.done) throw Error("NanoJS 启动失败")
  return { url, client, close }
}

let app = await launch(false)
try {
  const { url, client } = app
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
  assert.ok((await new Bun.Archive(await tar.bytes()).files()).has("package/sdk/sdk.ts"))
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
  const js = Buffer.from(`export default {setup(ctx){
 ctx.action("save",()=>{ctx.contexts.create({model:"local/echo"}).save("saved");return true})
 ctx.action("load",()=>ctx.contexts.load("saved").snapshot().model)
 }}`)
  await client.plugins.push(token, {
    manifest: {
      id,
      name: id,
      api: 1,
      version: "1.0.0",
      description: "",
      files: { "plugin.js": sha(js) },
    },
    files: { "plugin.js": js },
  })
  await client.call(id, "save")
  await client.plugins.reload(id)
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
  console.log("Model discovery and streaming passed")
} finally {
  await mock.stop(true)
  await app.close()
  await rm(root, { recursive: true, force: true })
}
