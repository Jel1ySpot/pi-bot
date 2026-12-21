import { join } from "node:path"

const root = join(import.meta.dir, "dist")
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: Number(process.env.PORT ?? 4321),
  async fetch(req) {
    let path = new URL(req.url).pathname.replace(/\/$/, "")
    if (!path) path = "/docs"
    if (!/^\/[a-zA-Z0-9._/-]+$/.test(path) || path.split("/").includes(".."))
      return new Response(null, { status: 404 })
    const page = path === "/docs" || (path.startsWith("/docs/") && !path.endsWith(".md"))
    if (page)
      path += req.headers
        .get("accept")
        ?.split(",")
        .some((s) => s.split(";")[0]?.trim() === "text/markdown" && !/;\s*q=0(?:\.0*)?$/.test(s))
        ? ".md"
        : "/index.html"
    const file = Bun.file(join(root, path))
    if (!(await file.exists())) return new Response("Not found", { status: 404 })
    const headers = new Headers({ Vary: "Accept" })
    if (path.endsWith(".md")) headers.set("Content-Type", "text/markdown; charset=utf-8")
    return new Response(file, { headers })
  },
})
console.log("Pi Bot docs", server.url.href)
