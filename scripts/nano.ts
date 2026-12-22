import { resolve } from "node:path"
import { mkdtemp, rm, mkdir, copyFile, rename } from "node:fs/promises"
import { tmpdir } from "node:os"
import { archive, scaffoldFiles } from "../src/scaffold-archive"
import { formats, presets, providerSettings } from "../src/provider-engine"

// 0.1.1 can lose cancellation when intermediate AbortSignal.any() results are collected.
const tool = Bun.spawnSync(["njx", "toolchain", "install", "nanojs@alpha-0.1.2-7476fb4"], {
  stderr: "inherit",
})
if (!tool.success) throw Error("无法获取 NanoJS 工具链")
const runtime = tool.stdout.toString().trim()
const output = resolve("dist-nano/pi-bot")
const staged = output + "." + crypto.randomUUID()
const outdir = await mkdtemp(resolve(tmpdir(), "pi-nano-build-"))
try {
  await Bun.build({
    entrypoints: ["web/index.html"],
    outdir: resolve(outdir, "web"),
    target: "browser",
    minify: true,
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    throw: true,
  })
  const bytes = await archive()
  await Bun.write(outdir + "/initializer.tgz", bytes)
  await Bun.build({
    entrypoints: ["src/nano/provider.ts"],
    outdir,
    target: "bun",
    throw: true,
  })
  await Bun.build({
    entrypoints: ["src/main.ts"],
    outdir,
    target: "node",
    throw: true,
    naming: "[name].mjs",
    define: { MODEL_METADATA: JSON.stringify({ formats, presets, providerSettings }) },
    plugins: [
      {
        name: "nanojs",
        setup(build) {
          build.onResolve({ filter: /^\.\/(platform|provider-engine)$/ }, ({ path }) => ({
            path: resolve("src/nano", path + ".ts"),
          }))
          build.onResolve({ filter: /^bun:sqlite$/ }, () => ({
            path: resolve("src/nano/sqlite.ts"),
          }))
          build.onResolve({ filter: /^bun:jsc$/ }, () => ({ path: "node:v8", external: true }))
          build.onLoad({ filter: /\/scaffold-archive\.ts$/ }, () => ({
            loader: "js",
            contents: `import { readFile } from "node:fs/promises"
          export const scaffoldFiles=${JSON.stringify(scaffoldFiles)}
          export const archive=()=>readFile(new URL("./initializer.tgz",import.meta.url))`,
          }))
        },
      },
    ],
  })

  await mkdir("dist-nano", { recursive: true })
  const bundle = Bun.spawnSync(
    [
      "njx",
      "build",
      "main.mjs",
      "--include",
      "web/**",
      "--include",
      "initializer.tgz",
      "--include",
      "provider.js",
      "-o",
      staged,
    ],
    { cwd: outdir, env: { ...process.env, NANOJS: runtime }, stdout: "inherit", stderr: "inherit" },
  )
  if (!bundle.success) throw Error("NanoJS 构建失败")
  for (const name of ["LICENSE", "LICENSE-ICU4X", "LICENSE-CLDR"])
    await copyFile(resolve(runtime, "..", name), resolve("dist-nano", "nanojs-" + name))
  await rename(staged, output)
  console.log(output)
} finally {
  await rm(staged, { force: true })
  await rm(outdir, { recursive: true, force: true })
}
