import { defineConfig } from "vite"
import { createHash } from "node:crypto"
import { readFile, readdir, lstat } from "node:fs/promises"

async function assets(dir = "assets") {
  if (!(await lstat(dir)).isDirectory()) throw Error("请使用普通资源目录")
  const files = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue
    const path = dir + "/" + entry.name
    if (entry.isDirectory()) files.push(...(await assets(path)))
    else if (entry.isFile() && /^assets\/(?:[\w-][\w.-]*\/)*[\w-][\w.-]*$/.test(path))
      files.push(path)
    else throw Error("非法资源路径：" + path)
  }
  return files
}

export default defineConfig(({ mode }) => ({
  publicDir: false,
  envDir: false,
  build: {
    lib: { entry: "src/index.ts", formats: ["cjs"], fileName: () => "plugin.cjs" },
    minify: mode === "production",
    sourcemap: mode === "development" ? "inline" : false,
    rolldownOptions: { output: { codeSplitting: false } },
  },
  plugins: [
    {
      name: "pi-bot-package",
      async generateBundle(_, bundle) {
        const js = bundle["plugin.cjs"]
        if (Object.keys(bundle).length !== 1 || js?.type !== "chunk")
          throw Error("插件必须构建为单个 plugin.cjs，其他文件请放到 assets/")
        const files = {}
        let size = 0
        const hash = (name, bytes) => {
          size += Buffer.byteLength(bytes)
          files[name] = createHash("sha256").update(bytes).digest("hex")
        }
        hash("plugin.cjs", js.code)
        for (const fileName of await assets()) {
          const source = await readFile(fileName)
          hash(fileName, source)
          this.emitFile({ type: "asset", fileName, source })
        }
        const manifest = JSON.parse(await readFile("manifest.json", "utf8"))
        const source = JSON.stringify({ ...manifest, files }, null, 2) + "\n"
        if (
          size > 16 * 1024 * 1024 ||
          Object.keys(files).length > 64 ||
          Buffer.byteLength(source) > 65536
        )
          throw Error("插件包超过宿主限制")
        this.emitFile({ type: "asset", fileName: "manifest.json", source })
      },
    },
  ],
}))
