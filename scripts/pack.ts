import { join, resolve } from "node:path"
import { lstat } from "node:fs/promises"
import { sha, validate, check } from "../src/packages"
import type { Manifest } from "../src/sdk"

export async function pack(folder: string, out: string) {
  const dir = resolve(folder)
  const meta: Manifest = await Bun.file(join(dir, "manifest.json")).json()
  const result = await Bun.build({
    entrypoints: [join(dir, "index.ts")],
    target: "browser",
    format: "esm",
    splitting: false,
    minify: true,
    throw: true,
  })
  check(result.outputs.length === 1, "只能生成一个 JS 包")
  const files = new Map<string, Uint8Array>([
    ["plugin.js", new Uint8Array(await result.outputs[0]!.arrayBuffer())],
  ])
  for await (const name of new Bun.Glob("assets/**/*").scan({
    cwd: dir,
    onlyFiles: true,
    dot: true,
  })) {
    const path = join(dir, name)
    check((await lstat(path)).isFile(), "资源必须是普通文件")
    files.set(name, await Bun.file(path).bytes())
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
  for (const [path, bytes] of files) await Bun.write(join(out, path), bytes, { createPath: true })
  await Bun.write(join(out, "manifest.json"), text)
  return manifest
}
if (import.meta.main) {
  const [, , folder, out] = Bun.argv
  check(folder && out, "bun scripts/pack.ts <source> <output>")
  const m = await pack(folder, out)
  console.log(m.id, m.version, "→", resolve(out))
}
