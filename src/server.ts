import { join, resolve } from "node:path"
import { Chat } from "./chat"
import { Runtime } from "./runtime"
import { builtins } from "./builtins"
import { check, type Packages } from "./packages"

export async function serve(path: string, port = 3210, packages?: Packages) {
  const runtime = new Runtime(path, builtins, packages)
  const chat = new Chat(runtime)
  const plugins = runtime.plugins
  const web = resolve(import.meta.dir, "../dist")
  await runtime.start()
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    maxRequestBodySize: 512 * 1024,
    idleTimeout: 60,
    async fetch(req, server) {
      const url = new URL(req.url),
        host = req.headers.get("host")
      const origin = req.headers.get("origin")
      if (
        !["127.0.0.1", "localhost"].some((h) => host === h + ":" + server.port) ||
        (origin && origin !== "http://" + host)
      )
        return new Response("Forbidden", { status: 403 })
      try {
        if (req.method === "POST" && url.pathname.startsWith("/api/")) {
          check(
            req.headers.get("x-pi") === "1" &&
              req.headers.get("content-type") === "application/json",
            "无效请求",
          )
          const b = (await req.json()) as Record<string, any>
          const json = (data: unknown) =>
            Response.json(data ?? { ok: true }, { headers: { "Cache-Control": "no-store" } })
          const { id } = b
          switch (url.pathname.slice(5)) {
            case "state":
              return json({
                plugins: plugins.list(),
                models: runtime.models(),
                threads: chat.list(),
              })
            case "history":
              return json(chat.history(id))
            case "rename":
              check(typeof b.title === "string", "缺少标题")
              return json(chat.edit(id, b.title))
            case "delete":
              return json(chat.edit(id))
            case "stop":
              return json(chat.stop(id))
            case "send":
              server.timeout(req, 0)
              return chat.send(id, b.model, b.text, b.retry === true, req.signal)
            case "action":
              return json(await runtime.action(id, b.name, b.payload, req.signal))
            case "preview":
              return json(await plugins.preview(b.url))
            case "install":
            case "update":
              check(typeof b.digest === "string" && typeof b.url === "string", "请先确认清单")
              return json(
                await (url.pathname === "/api/install"
                  ? plugins.install(b.url, b.digest)
                  : plugins.update(id, b.url, b.digest)),
              )
            case "configure":
              return json(await plugins.configure(id, b.values))
            case "enable":
              return json(await plugins.enable(id))
            case "reload":
              return json(await plugins.reload(id))
            case "disable":
              return json(await plugins.disable(id))
            case "uninstall":
              return json(await plugins.uninstall(id))
          }
        }
        if (req.method === "GET") {
          const headers = {
            "X-Content-Type-Options": "nosniff",
            "Referrer-Policy": "no-referrer",
            "Cache-Control": "no-store",
            "Content-Security-Policy":
              "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
          }
          const asset = url.pathname.match(/^\/plugin\/([\w-]+)\/([\w-]+)\/(.+)$/)
          if (asset) {
            const file = runtime.asset(asset[1]!, asset[2]!, asset[3]!)
            headers["Content-Security-Policy"] = "sandbox; default-src 'none'"
            return new Response(file, { headers })
          }
          const name = url.pathname === "/" ? "index.html" : url.pathname.slice(1)
          if (/^[\w.-]+\.(html|js|css|svg|woff2)$/.test(name)) {
            const file = Bun.file(join(web, name))
            if (await file.exists()) return new Response(file, { headers })
          }
        }
        return new Response("Not found", { status: 404 })
      } catch (e) {
        return Response.json(
          { error: e instanceof Error ? e.message : "操作失败" },
          { status: 400 },
        )
      }
    },
  })
  return {
    server,
    runtime,
    async close() {
      const stopped = server.stop(true)
      await chat.close()
      await stopped
      await runtime.close()
    },
  }
}
