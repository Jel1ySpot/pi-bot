import { once } from "node:events"
import { createServer } from "node:http"
import { createServer as tcp, type Server } from "node:net"

async function port(server: Server) {
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address()
  if (!address || typeof address === "string") throw Error("missing port")
  return "127.0.0.1:" + address.port
}

// Answer locally so a direct connection to the requested destination cannot pass.
export async function proxyFixture() {
  const requests: { path: string; auth?: string; body: string }[] = []
  const targets: string[] = []
  const http = createServer(async (req, res) => {
    let body = ""
    for await (const chunk of req) body += chunk
    requests.push({ path: req.url!, auth: req.headers["proxy-authorization"], body })
    if (req.url!.endsWith("/stall")) {
      res.write("started")
      return
    }
    if (req.url!.endsWith("/chat/completions")) {
      res.setHeader("Content-Type", "text/event-stream")
      const chunk = {
        choices: [
          { index: 0, delta: { role: "assistant", content: "proxied" }, finish_reason: "stop" },
        ],
      }
      res.end("data: " + JSON.stringify(chunk) + "\n\ndata: [DONE]\n\n")
      return
    }
    res.end(JSON.stringify({ data: [{ id: "proxied" }] }))
  })
  http.on("connect", (req, socket) => {
    targets.push(req.url!)
    socket.end("HTTP/1.1 403 Forbidden\r\n\r\n")
  })
  const socks = tcp((socket) => {
    socket.on("error", () => {})
    socket.once("data", () => {
      socket.write(Buffer.from([5, 0]))
      socket.once("data", (request) => {
        const domain = request[3] === 3
        const host = domain
          ? request.subarray(5, 5 + request[4]!).toString()
          : request.subarray(4, 8).join(".")
        targets.push(host + ":" + request.readUInt16BE(request.length - 2))
        socket.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 80]))
        http.emit("connection", socket)
      })
    })
  })
  return {
    http: "http://" + (await port(http)),
    socks: "socks5h://" + (await port(socks)),
    requests,
    targets,
    close() {
      http.closeAllConnections()
      http.close()
      socks.close()
    },
  }
}
