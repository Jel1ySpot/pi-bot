import { listen, file as staticFile, webRoot } from "./platform"
import { existsSync } from "node:fs"
import { handleApi } from "./http"
import { access, unauthorized } from "./auth"
import { mcpServer } from "./mcp-server"
import { initializer } from "./scaffold"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { Runtime } from "./runtime"
import { builtins } from "./builtins"
import type { Packages } from "./packages"
import { registerUpdates } from "./update"
import { registerMonitor } from "./monitor"

export async function serve(
  path: string,
  port = 3210,
  packages?: Packages,
  key?: string,
  install?: Parameters<typeof registerUpdates>[1],
) {
  const sessions = access(path, key)
  const runtime = new Runtime(
    path,
    [
      ...builtins,
      mcpServer,
      {
        manifest: {
          api: 1,
          id: "webui",
          version: "1.0.0",
          files: {},
          name: "WebUI",
          description: "提供主机监控、运行日志、主程序更新和聊天界面设置。",
        },
        enabled: true,
        plugin: {
          setup(ctx) {
            registerMonitor(ctx)
            ctx.ui({ id: "logs", slot: "page", title: "运行日志" })
            ctx.action("logs", (body) => runtime.logs.read(body))
            if (install) registerUpdates(ctx, install)
            ctx.settings.register({
              shortcut: { type: "select", label: "发送快捷键", options: ["Enter", "Ctrl + Enter"] },
              prompts: { type: "boolean", label: "显示快捷提示词", default: true },
            })
          },
        },
      },
    ],
    packages,
    sessions.redact,
  )
  const web = fileURLToPath(webRoot)
  await runtime.start()
  const server = await listen({
    hostname: "127.0.0.1",
    port,
    // A 16 MiB development build expands to about 22 MiB in a Base64 MCP call.
    maxRequestBodySize: 24 * 1024 * 1024,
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
        const auth = sessions.authenticate(req, server.port!)
        if (url.pathname.startsWith("/auth/")) return auth.handle(url.pathname)
        if (
          ((url.pathname.startsWith("/api/") && url.pathname !== "/api/dev/push") ||
            url.pathname.startsWith("/plugin/")) &&
          !auth.allowed
        )
          return unauthorized()
        if (req.method === "POST" && url.pathname.startsWith("/api/")) {
          const route = url.pathname.slice(5)
          if (route === "send" || route === "watch") server.timeout(req, 0)
          return await handleApi(runtime.client("$http", auth.signal), route, req)
        }
        const route = runtime.webRoute(req.method, url.pathname)
        if (route) {
          const browser = auth.allowed && req.headers.get("x-pi") === "1" && url.pathname !== "/mcp"
          if (!auth.bearer && !browser) return unauthorized()
          const headers = new Headers(req.headers)
          headers.delete("authorization")
          headers.delete("cookie")
          const signal = AbortSignal.any([auth.signal, route.signal])
          const request = new Request(req, { headers })
          server.timeout(req, 0)
          const response = await route.handler(request, runtime.client(route.id, signal), signal)
          const outgoing = new Headers(response.headers)
          outgoing.set("Cache-Control", "no-store")
          return new Response(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers: outgoing,
          })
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
            if (asset[3] === "plugin.cjs") {
              // Keep native browser import() and isolate the bundle's CommonJS globals.
              const module = new Blob(
                [
                  "const module = { exports: {} }; (function (module, exports) {",
                  file,
                  "\n}).call(module.exports, module, module.exports);\nexport default module.exports?.default ?? module.exports;\n",
                ],
                { type: "text/javascript" },
              )
              return new Response(module, { headers })
            }
            return new Response(file, { headers })
          }
          const name = url.pathname === "/" ? "index.html" : url.pathname.slice(1)
          if (/^[\w.-]+\.(html|js|css|svg|woff2)$/.test(name)) {
            const path = join(web, name)
            if (existsSync(path)) return new Response(staticFile(path), { headers })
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
      sessions.close()
      await stopped
      await runtime.close()
    },
  }
}
