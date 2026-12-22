import { parseYaml } from "./platform"
import { existsSync } from "node:fs"
import { readFile, mkdir, readdir, realpath, lstat } from "node:fs/promises"
import { resolve, join, dirname } from "node:path"
import { check } from "./packages"
import type { Builtin } from "./runtime"
import { object } from "./settings"
import { defineSettings, type InferSettings } from "./sdk"

const settings = defineSettings({
  directories: {
    label: "额外技能目录",
    description: "每个目录下按 <名称>/SKILL.md 存放。默认读取插件存储目录。修改文件后重载插件。",
    type: "array",
    max: 16,
    items: { label: "目录", required: true },
  },
  entries: {
    label: "内联 Skill",
    type: "array",
    max: 128,
    items: {
      label: "Skill",
      type: "object",
      properties: {
        name: { label: "名称", required: true, placeholder: "summarize" },
        description: { label: "说明", required: true },
        instructions: { label: "指令（Markdown）", type: "textarea", required: true },
        enabled: { label: "启用", type: "boolean", default: true },
      },
    },
  },
})
function validate(name: string, description: unknown): asserts description is string {
  check(
    name.length <= 64 &&
      /^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) &&
      typeof description === "string" &&
      description.trim() &&
      description.length <= 1024,
    "技能名称或说明无效：" + name,
  )
}
async function load(dir: string, name: string) {
  const file = join(dir, name, "SKILL.md")
  const stat = await lstat(file)
  check(
    stat.isFile() && stat.size <= 256000 && dirname(await realpath(dirname(file))) === dir,
    "技能文件无效：" + name,
  )
  const source = (await readFile(file, "utf8")).replaceAll("\r\n", "\n")
  const match = source.match(/^---[ \t]*\n([\s\S]*?)\n---[ \t]*\n([\s\S]+)$/)
  check(match && match[1]!.length <= 8192 && match[2]!.trim(), "缺少技能元数据或正文：" + name)
  const meta = parseYaml(match[1]!)
  check(object(meta) && meta.name === name, "技能名称与目录不匹配：" + name)
  validate(name, meta.description)
  return { description: meta.description, body: match[2]!.trim() }
}
export const skills: Builtin = {
  enabled: true,
  manifest: {
    id: "skills",
    api: 1,
    version: "1.0.0",
    files: {},
    name: "Skills",
    description: "从 SKILL.md 或内联指令注册技能，按请求加载。",
    settings,
  },
  plugin: {
    async setup(ctx) {
      const { entries, directories } = ctx.values as InferSettings<typeof settings>
      for (const item of entries) {
        if (!item.enabled) continue
        validate(item.name, item.description)
        ctx.skill({ id: item.name, description: item.description }, () => item.instructions)
      }
      await mkdir(ctx.dataPath, { recursive: true })
      for (const directory of new Set([ctx.dataPath, ...directories])) {
        const dir = await realpath(resolve(ctx.dataPath, directory))
        for (const entry of await readdir(dir, { withFileTypes: true })) {
          if (!entry.isDirectory() || entry.name.startsWith(".")) continue
          const name = entry.name
          if (!existsSync(join(dir, name, "SKILL.md"))) continue
          const { description } = await load(dir, name)
          ctx.skill({ id: name, description }, async () => (await load(dir, name)).body)
        }
      }
    },
  },
}
