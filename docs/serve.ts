import { createServer } from "node:http"
import { readFile } from "node:fs/promises"
import { join, extname } from "node:path"

const root = join(import.meta.dirname, "dist")
const types: Record<string, string> = {
  ".md": "text/markdown; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".css": "text/css",
  ".js": "text/javascript",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json",
}
const server = createServer(async (req, res) => {
  try {
    let path = new URL(req.url!, "http://localhost").pathname.replace(/\/$/, "")
    const markdown = req.headers.accept
      ?.split(",")
      .some((s) => s.split(";")[0]?.trim() === "text/markdown" && !/;\s*q=0(?:\.0*)?$/.test(s))
    if (!path) path = markdown ? "/docs.md" : "/index.html"
    if (!/^\/[a-zA-Z0-9._/-]+$/.test(path) || path.split("/").includes("..")) throw Error()
    if (path === "/docs" || (path.startsWith("/docs/") && !path.endsWith(".md")))
      path += markdown ? ".md" : "/index.html"
    const file = await readFile(join(root, path))
    res
      .writeHead(200, {
        Vary: "Accept",
        "Content-Type": types[extname(path)] ?? "application/octet-stream",
      })
      .end(file)
  } catch {
    res.writeHead(404).end("Not found")
  }
})
server.listen(Number(process.env.PORT ?? 4321), "127.0.0.1", () => {
  const addr = server.address()
  if (addr && typeof addr !== "string")
    console.log("Pi Bot docs http://127.0.0.1:" + addr.port + "/")
})
