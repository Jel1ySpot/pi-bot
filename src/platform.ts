import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { once } from "node:events"
import { readFileSync } from "node:fs"
import mime from "mime"
import { parse } from "yaml"
import { compare } from "semver"

export const webRoot = new URL("./web/", import.meta.url)
export const parseYaml = parse
export const compareVersions = compare
export function file(path: string) {
  return new Blob([readFileSync(path)], { type: mime.getType(path) ?? "application/octet-stream" })
}

type Listener = {
  hostname: string
  port: number
  maxRequestBodySize?: number
  idleTimeout?: number
  fetch(
    req: Request,
    server: { port: number; timeout(req: Request, seconds: number): void },
  ): Response | Promise<Response>
}

export async function listen(options: Listener) {
  const server = createServer((req, res) => {
    respond(req, res).catch(() => {
      if (res.headersSent) res.destroy()
      else res.writeHead(500).end()
    })
  })
  server.setTimeout((options.idleTimeout ?? 60) * 1000)
  server.listen(options.port, options.hostname)
  await once(server, "listening")
  const address = server.address()
  if (!address || typeof address === "string") throw Error("监听端口无效")
  const port = address.port
  const url = new URL("http://" + options.hostname + ":" + port)
  async function respond(req: IncomingMessage, res: ServerResponse) {
    const stop = new AbortController()
    res.once("close", () => stop.abort())
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of req) {
      size += chunk.length
      if (size > (options.maxRequestBodySize ?? 24 * 1024 * 1024)) {
        res.writeHead(413).end()
        return
      }
      chunks.push(chunk)
    }
    const headers = new Headers()
    for (let i = 0; i < req.rawHeaders.length; i += 2)
      headers.append(req.rawHeaders[i]!, req.rawHeaders[i + 1]!)
    if (!req.url?.startsWith("/") || (size && ["GET", "HEAD"].includes(req.method!))) {
      res.writeHead(400).end()
      return
    }
    const request = new Request(url.origin + req.url, {
      method: req.method,
      headers,
      signal: stop.signal,
      body: size ? Buffer.concat(chunks) : undefined,
    })
    const response = await options.fetch(request, {
      port,
      timeout(_, seconds) {
        res.setTimeout(seconds * 1000)
      },
    })
    if (stop.signal.aborted) return response.body?.cancel()
    response.headers.forEach((value, name) => res.setHeader(name, value))
    res.writeHead(response.status)
    if (response.body) {
      const reader = response.body.getReader()
      const cancel = () => {
        void reader.cancel().catch(() => {})
      }
      stop.signal.addEventListener("abort", cancel, { once: true })
      try {
        while (!stop.signal.aborted) {
          const { done, value } = await reader.read()
          if (done) break
          if (!res.write(value)) await once(res, "drain", { signal: stop.signal })
        }
      } finally {
        stop.signal.removeEventListener("abort", cancel)
        reader.releaseLock()
      }
    }
    res.end()
  }
  return {
    port,
    url,
    async stop(_force?: boolean) {
      const closed = once(server, "close")
      server.close()
      server.closeAllConnections()
      await closed
    },
  }
}
