import { dirname, resolve, join } from "node:path"
import { mkdtemp, rm, mkdir, copyFile, rename, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { execFileSync } from "node:child_process"
import { build } from "esbuild"
import { create } from "tar"
import { scaffoldFiles } from "../src/scaffold-archive"

// 0.1.1 loses cancellation when intermediate AbortSignal.any() results are collected.
const runtime = execFileSync("njx", ["toolchain", "install", "nanojs@alpha-0.1.2-7476fb4"], {
  encoding: "utf8",
}).trim()
const output = resolve("dist-nano/pi-bot")
const staged = output + "." + crypto.randomUUID()
const dir = await mkdtemp(join(tmpdir(), "pi-nano-"))
try {
  await mkdir(dirname(output), { recursive: true })
  const html = await readFile("web/index.html", "utf8")
  const inputs = [...html.matchAll(/(?:href|src)="\.\/([^"]+)"/g)].map((m) => "web/" + m[1])
  await build({
    entryPoints: inputs,
    outdir: join(dir, "web"),
    bundle: true,
    minify: true,
    format: "esm",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
  })
  await writeFile(join(dir, "web/index.html"), html.replace("./app.tsx", "./app.js"))
  const files = [
    ...scaffoldFiles,
    ...["sdk.ts", "settings.ts", "segments.ts"].map((name) => "sdk/" + name),
  ]
  for (const file of files) {
    const dest = join(dir, "package", file)
    await mkdir(dirname(dest), { recursive: true })
    await copyFile(
      file.startsWith("sdk/") ? "src/" + file.slice(4) : "create-pi-bot-plugin/" + file,
      dest,
    )
  }
  await create(
    { file: join(dir, "initializer.tgz"), cwd: dir, gzip: true, portable: true },
    files.map((f) => "package/" + f),
  )
  await build({
    entryPoints: ["src/main.ts"],
    platform: "node",
    format: "esm",
    bundle: true,
    target: "es2023",
    outfile: join(dir, "main.mjs"),
    banner: {
      js: 'import {createRequire as makeRequire} from "node:module";const require=makeRequire(import.meta.url);',
    },
    define: { "process.env.NODE_ENV": '"production"' },
  })
  execFileSync(
    "njx",
    ["build", "main.mjs", "--include", "web/**", "--include", "initializer.tgz", "-o", staged],
    { cwd: dir, env: { ...process.env, NANOJS: runtime }, stdio: "inherit" },
  )
  for (const name of ["LICENSE", "LICENSE-ICU4X", "LICENSE-CLDR"])
    await copyFile(join(dirname(runtime), name), resolve("dist-nano", "nanojs-" + name))
  await copyFile(join(dir, "initializer.tgz"), resolve("dist-nano/initializer.tgz"))
  await rename(staged, output)
  console.log(output)
} finally {
  await rm(staged, { force: true })
  await rm(dir, { recursive: true, force: true })
}
