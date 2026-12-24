import { join, resolve, dirname } from "node:path"
import { glob, lstat, readFile, writeFile, mkdir } from "node:fs/promises"
import { build } from "esbuild"
import { sha, validate, check } from "../src/packages"
import type { Manifest } from "../src/sdk"

export async function pack(folder: string, out: string) {
  const dir = resolve(folder)
  const meta: Manifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"))
  const result = await build({
    entryPoints: [join(dir, "index.ts")],
    platform: "browser",
    bundle: true,
    format: "cjs",
    minify: true,
    write: false,
  })
  check(result.outputFiles.length === 1, "只能生成一个 JS 包")
  const files = new Map<string, Uint8Array>([["plugin.cjs", result.outputFiles[0]!.contents]])
  for await (const name of glob("assets/**/*", { cwd: dir })) {
    const path = join(dir, name)
    const entry = await lstat(path)
    if (entry.isDirectory()) continue
    check(entry.isFile(), "资源必须是普通文件")
    files.set(name, await readFile(path))
  }
  const manifest: Manifest = {
    ...meta,
    files: Object.fromEntries([...files].map(([path, bytes]) => [path, sha(bytes)])),
  }
  validate(manifest)
  const text = JSON.stringify(manifest, null, 2) + "\n"
  check(
    Buffer.byteLength(text) <= 65536 &&
      [...files.values()].reduce((n, b) => n + b.length, 0) <= 16 * 1024 * 1024,
    "安装包过大",
  )
  for (const [path, bytes] of files) {
    await mkdir(dirname(join(out, path)), { recursive: true })
    await writeFile(join(out, path), bytes)
  }
  await writeFile(join(out, "manifest.json"), text)
  return manifest
}
if (import.meta.main) {
  const [, , folder, out] = process.argv
  check(folder && out, "npm run pack:plugin -- <source> <output>")
  const m = await pack(folder, out)
  console.log(m.id, m.version, "→", resolve(out))
}
