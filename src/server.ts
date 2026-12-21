import { handleApi } from "./http"
import { initializer } from "./scaffold"
import { join, resolve } from "node:path"
import { Runtime } from "./runtime"
import { builtins } from "./builtins"
import type { Packages } from "./packages"

export async function serve(path: string, port = 3210, packages?: Packages) {
  const runtime = new Runtime(
    path,
    [
      ...builtins,
      {
        manifest: {
          api: 1,
          id: "webui",
          version: "1.0.0",
          files: {},
          name: "聊天界面",
          description: "设置浏览器发送快捷键和快捷提示词。",
        },
        enabled: true,
        plugin: {
          setup(ctx) {
            ctx.settings.register({
              shortcut: { type: "select", label: "发送快捷键", options: ["Enter", "Ctrl + Enter"] },
              prompts: { type: "boolean", label: "显示快捷提示词", default: true },
            })
          },
        },
      },
    ],
    packages,
  )
  const web = resolve(import.meta.dir, "../dist")
  await runtime.start()
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    maxRequestBodySize: 17 * 1024 * 1024,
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
          const route = url.pathname.slice(5)
          if (route === "send" || route === "watch") server.timeout(req, 0)
          return await handleApi(runtime.client("$http", req.signal), route, req)
        }
        if (req.method === "GET") {
          if (url.pathname.startsWith("/npm/")) return await initializer(url)
          const headers = {
            "X-Content-Type-Options": "nosniff",
            "Referrer-Policy": "no-referrer",
            "Cache-Control": "no-store",
            "Content-Security-Policy":
              "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; media-src 'self' data: blob: https:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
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
      await stopped
      await runtime.close()
    },
  }
}
