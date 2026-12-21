import { join } from "node:path"
import { createHash } from "node:crypto"
import pkg from "../create-pi-bot-plugin/package.json"

// Serve just the bundled initializer. Never resolve user-supplied paths or proxy registry traffic.
const prefix = "/npm/" + pkg.name
export const scaffoldFiles = [
  "package.json",
  "create.mjs",
  "template/package.json",
  "template/src/index.ts",
  "template/assets/tip.txt",
  "template/gitignore",
  "template/README.md",
  "template/tsconfig.json",
  "template/vite.config.mjs",
  "template/dev.mjs",
]
async function pack() {
  const root = join(import.meta.dir, "../create-pi-bot-plugin")
  const files: Record<string, Bun.BunFile> = {}
  for (const file of scaffoldFiles) {
    files["package/" + file] = Bun.file(join(root, file))
  }
  for (const file of ["sdk.ts", "settings.ts", "segments.ts"])
    files["package/sdk/" + file] = Bun.file(join(import.meta.dir, file))
  const bytes = await new Bun.Archive(files, { compress: "gzip" }).bytes()
  const shasum = createHash("sha1").update(bytes).digest("hex")
  const integrity = "sha512-" + createHash("sha512").update(bytes).digest("base64")
  return { bytes, shasum, integrity, path: prefix + "/-/create-pi-bot-plugin-" + shasum + ".tgz" }
}
let cached: ReturnType<typeof pack> | undefined
export async function initializer(url: URL) {
  if (url.pathname !== prefix && !url.pathname.startsWith(prefix + "/-/"))
    return new Response(null, { status: 404 })
  const { bytes, path, shasum, integrity } = await (cached ??= pack().catch((error) => {
    cached = undefined
    throw error
  }))
  if (url.pathname === path)
    return new Response(bytes, { headers: { "Content-Type": "application/octet-stream" } })
  if (url.pathname !== prefix) return new Response(null, { status: 404 })
  const dist = { tarball: url.origin + path, shasum, integrity }
  return Response.json(
    {
      name: pkg.name,
      "dist-tags": { latest: pkg.version },
      versions: { [pkg.version]: { ...pkg, dist } },
    },
    { headers: { "Cache-Control": "no-store" } },
  )
}
