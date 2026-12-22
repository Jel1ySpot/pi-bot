import { join } from "node:path"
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
export async function archive() {
  const root = join(import.meta.dir, "../create-pi-bot-plugin")
  const files: Record<string, Bun.BunFile> = {}
  for (const file of scaffoldFiles) {
    files["package/" + file] = Bun.file(join(root, file))
  }
  for (const file of ["sdk.ts", "settings.ts", "segments.ts"])
    files["package/sdk/" + file] = Bun.file(join(import.meta.dir, file))
  return await new Bun.Archive(files, { compress: "gzip" }).bytes()
}
