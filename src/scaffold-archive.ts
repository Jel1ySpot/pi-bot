import { readFile } from "node:fs/promises"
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
export function archive() {
  return readFile(
    new URL(
      process.versions.nanojs ? "./initializer.tgz" : "../dist-nano/initializer.tgz",
      import.meta.url,
    ),
  )
}
