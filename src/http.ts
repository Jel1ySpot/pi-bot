import type { Client, ChatOptions, Reply } from "./sdk"
import type { Frame } from "./remote"

/** Only the transport knows about response framing and cancellation. */
async function stream(run: (options: ChatOptions) => Promise<Reply>) {
  const encoder = new TextEncoder(),
    stop = new AbortController()
  const opened = Promise.withResolvers<void>()
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c
    },
    cancel() {
      stop.abort()
    },
  })
  function write(frame: Frame) {
    if (!stop.signal.aborted) controller.enqueue(encoder.encode(JSON.stringify(frame) + "\n"))
  }
  run({
    signal: stop.signal,
    started() {
      write({ type: "delta", text: "" })
      opened.resolve()
    },
    delta: (text) => write({ type: "delta", text }),
  })
    .then((reply) => {
      opened.resolve()
      write({ type: "end", ...reply })
      if (!stop.signal.aborted) controller.close()
    })
    .catch((error) => {
      opened.reject(error)
      controller.error(error)
    })
  await opened.promise
  return new Response(body, {
    headers: {
      "Content-Type": "application/x-ndjson",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
    },
  })
}

/** Fixed allowlist. No dynamic lookup of arbitrary properties on the host. */
export async function handleApi(client: Client, route: string, req: Request) {
  if (req.headers.get("x-pi") !== "1") throw Error("无效请求")
  if (route === "dev/push") {
    const token = req.headers.get("authorization")?.match(/^Bearer ([\w-]{43})$/)?.[1]
    if (!token) throw Error("缺少开发令牌")
    const form = await req.formData()
    const meta = form.get("manifest")
    if (typeof meta !== "string" || meta.length > 65536 || form.getAll("manifest").length !== 1)
      throw Error("开发清单无效")
    const files: Record<string, Uint8Array> = Object.create(null)
    for (const [path, file] of form) {
      if (path === "manifest") continue
      if (typeof file === "string" || Object.hasOwn(files, path)) throw Error("开发包文件无效")
      files[path] = new Uint8Array(await file.arrayBuffer())
    }
    return Response.json(await client.plugins.push(token, { manifest: JSON.parse(meta), files }), {
      headers: { "Cache-Control": "no-store" },
    })
  }
  if (req.headers.get("content-type") !== "application/json") throw Error("无效请求")
  const data = await req.bytes()
  if (data.length > (route === "action" || route === "send" ? 12 * 1024 * 1024 : 512 * 1024))
    throw Error("请求过大")
  const b = JSON.parse(new TextDecoder().decode(data)) as Record<string, any>
  if (
    (route === "install" || route === "update") &&
    (typeof b.digest !== "string" || typeof b.url !== "string")
  )
    throw Error("请先确认清单")
  const { id } = b,
    { chat, plugins, settings } = client
  const json = (data: unknown) =>
    Response.json(data === undefined ? { ok: true } : data, {
      headers: { "Cache-Control": "no-store" },
    })
  switch (route) {
    case "dev/create":
      return json(await plugins.develop(b.name))
    case "dev/rotate":
      return json(await plugins.rotateToken(id))
    case "dev/revoke":
      return json(await plugins.revokeToken(id))
    case "watch": {
      const cancel = new AbortController()
      const signal = AbortSignal.any([req.signal, cancel.signal])
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          const write = () => {
            if (!signal.aborted && controller.desiredSize !== null && controller.desiredSize > 0)
              controller.enqueue(Uint8Array.of(10))
          }
          void client.watchPlugins(write, signal).then(
            () => {
              if (!signal.aborted && controller.desiredSize !== null) controller.close()
            },
            (err) => controller.error(err),
          )
        },
        cancel() {
          cancel.abort()
        },
      })
      return new Response(body, {
        headers: {
          "Content-Type": "application/octet-stream",
          "Cache-Control": "no-store",
          "X-Accel-Buffering": "no",
        },
      })
    }
    case "capabilities":
      return json(await client.capabilities())
    case "state":
      return json(await client.state())
    case "models":
      return json(await client.models())
    case "plugins":
      return json(await plugins.list())
    case "threads":
      return json(await chat.list())
    case "history":
      return json(await chat.history(id))
    case "rename":
      return json(await chat.rename(id, b.title))
    case "delete":
      return json(await chat.delete(id))
    case "stop":
      return json(await chat.stop(id))
    case "send":
      return stream((options) =>
        b.retry === true
          ? chat.retry(id, { ...options, model: b.model, skills: b.skills, tools: b.tools })
          : chat.send(b.text, {
              ...options,
              conversation: id,
              model: b.model,
              skills: b.skills,
              tools: b.tools,
            }),
      )
    case "action":
      return json(await client.call(id, b.name, b.payload))
    case "preview":
      return json(await plugins.preview(b.url))
    case "marketplace":
      return json(await plugins.marketplace({ query: b.query, refresh: b.refresh }))
    case "install":
      return json(await plugins.install(b.url, b.digest))
    case "update":
      return json(await plugins.update(id, b.url, b.digest))
    case "settings/list":
      return json(await settings.list())
    case "settings/get":
      return json(await settings.get(id))
    case "settings/reset":
      return json(await settings.reset(id, b.revision))
    case "configure":
    case "settings/update":
      return json(await settings.update(id, b.values, b.revision))
    case "enable":
      return json(await plugins.enable(id))
    case "reload":
      return json(await plugins.reload(id))
    case "disable":
      return json(await plugins.disable(id))
    case "uninstall":
      return json(await plugins.uninstall(id))
    default:
      return new Response("Not found", { status: 404 })
  }
}
