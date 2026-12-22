import { mkdtemp, rm, mkdir, glob, readFile, writeFile, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { zipSync, type Zippable } from "fflate"
import { pack } from "./pack"
import { sha } from "../src/packages"
import { scaffoldFiles } from "../src/scaffold-archive"
const { version } = JSON.parse(await readFile("package.json", "utf8"))
const tmp = await mkdtemp(join(tmpdir(), "pi-release-"))
try {
  const root = "pi-bot-" + version + "-" + process.platform + "-" + process.arch
  const files: Zippable = {}
  async function collect(base: string, pattern: string, prefix = "") {
    for await (const name of glob(pattern, { cwd: base })) {
      const path = join(base, name)
      if ((await stat(path)).isFile()) files[root + "/" + prefix + name] = await readFile(path)
    }
  }
  for (const id of ["notes", "responder", "telegram"])
    await pack("examples/" + id, join(tmp, "plugins", id))
  await collect(tmp, "plugins/**/*")
  for (const path of scaffoldFiles) await collect(".", "create-pi-bot-plugin/" + path)
  await collect("dist-nano", "nanojs-LICENSE*", "notices/")
  files[root + "/pi-bot"] = [await readFile("dist-nano/pi-bot"), { os: 3, attrs: 0o100755 * 65536 }]
  for (const pattern of [
    "README.md",
    "AGENTS.md",
    "docs/serve.ts",
    "docs/dist/**/*",
    "docs/content/docs/*",
    "src/*.ts",
    "src/model-presets.*",
    "scripts/pack.ts",
    "examples/**/*",
    "package.json",
    "package-lock.json",
    "tsconfig.json",
    "marketplace/index.json",
  ])
    await collect(".", pattern)
  for (const base of [".", "docs"])
    for (const prefix of ["node_modules/*", "node_modules/@*/*"]) {
      for (const name of ["LICENSE*", "license*", "COPYING*"])
        await collect(base, prefix + "/" + name, base === "." ? "notices/" : "notices/docs/")
    }
  if (!files[root + "/notices/node_modules/react/LICENSE"])
    throw Error("Missing third-party notices")
  const bytes = zipSync(files, { level: 6 })
  await mkdir("release", { recursive: true })
  const name = root + ".zip"
  await writeFile("release/" + name, bytes)
  await writeFile("release/" + name + ".sha256", sha(bytes) + "  " + name + "\n")
  console.log("release/" + name)
} finally {
  await rm(tmp, { recursive: true, force: true })
}
