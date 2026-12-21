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
  if (req.headers.get("x-pi") !== "1" || req.headers.get("content-type") !== "application/json")
    throw Error("无效请求")
  const b = (await req.json()) as Record<string, any>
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
