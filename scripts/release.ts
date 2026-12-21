import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { version } from "../package.json"
import { pack } from "./pack"
import { sha } from "../src/packages"
import { scaffoldFiles } from "../src/scaffold"

const tmp = await mkdtemp(join(tmpdir(), "pi-release-"))
await mkdir("release", { recursive: true })
try {
  const root = "pi-bot-" + version
  const files: Record<string, ReturnType<typeof Bun.file>> = {}
  async function collect(base: string, pattern: string, prefix = "") {
    for await (const name of new Bun.Glob(pattern).scan({ cwd: base, onlyFiles: true })) {
      files[root + "/" + prefix + name] = Bun.file(join(base, name))
    }
  }
  const build = await Bun.build({
    entrypoints: ["web/index.html"],
    outdir: join(tmp, "dist"),
    target: "browser",
    minify: true,
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    throw: true,
  })
  if (!build.success) throw Error("WebUI build failed")
  for (const plugin of ["notes", "responder", "telegram"])
    await pack("examples/" + plugin, join(tmp, "plugins", plugin))
  await collect(tmp, "**/*")
  await collect(".", "src/*.ts")
  await collect(".", "marketplace/index.json")
  // Bundle the tool validator and MCP transports with their transitive dependencies.
  await Bun.build({
    entrypoints: ["src/deps.ts", "src/mcp-deps.ts"],
    target: "bun",
    outdir: join(tmp, "vendor"),
    throw: true,
  })
  for (const file of ["deps", "mcp-deps"]) {
    delete files[root + "/src/" + file + ".ts"]
    files[root + "/src/" + file + ".js"] = Bun.file(join(tmp, "vendor/" + file + ".js"))
  }
  // Ship provider dependencies and the native module for the release host.
  await collect(".", "node_modules/@oh-my-pi/**/*")
  await collect(".", "scripts/pack.ts")
  for (const file of scaffoldFiles) {
    const path = "create-pi-bot-plugin/" + file
    files[root + "/" + path] = Bun.file(path)
  }
  await collect(".", "examples/**/*")
  await collect(".", "docs/content/docs/*")
  await collect(".", "docs/serve.ts")
  await collect(".", "docs/dist/**/*")
  await collect(".", "README.md")
  await collect(".", "AGENTS.md")
  for (const prefix of ["node_modules/*", "node_modules/@*/*"]) {
    for (const pattern of ["LICENSE*", "license*", "COPYING*"]) {
      await collect(".", prefix + "/" + pattern, "notices/")
      await collect("docs", prefix + "/" + pattern, "notices/docs/")
    }
  }
  if (!files[root + "/notices/node_modules/react/LICENSE"])
    throw Error("Missing third-party notices")
  const name = "release/" + root + ".zip"
  await Bun.Archive.write(name, files, { format: "zip" })
  const sum = sha(await Bun.file(name).bytes())
  await Bun.write(name + ".sha256", sum + "  " + root + ".zip\n")
  console.log(name, sum)
} finally {
  await rm(tmp, { recursive: true, force: true })
}
