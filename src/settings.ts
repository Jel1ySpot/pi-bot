import type { Settings, Field, SettingValues, SettingData, Values } from "./sdk"
import { defineSettings, logLevels } from "./sdk"
export const appSchema = defineSettings({
  defaultModel: {
    label: "默认模型",
    placeholder: "provider/modelname",
    description: "未手动选定模型时使用，留空则使用首个可用模型。",
  },
  systemPrompt: {
    type: "textarea",
    label: "聊天系统提示词",
    placeholder: "每次聊天请求前加入，不写入会话历史。",
  },
  historyLimit: { type: "number", label: "上下文消息数", min: 1, max: 200, default: 80 },
  timeout: { type: "number", label: "生成超时（秒）", min: 1, max: 180, default: 180 },
  logging: {
    type: "object",
    label: "运行日志",
    properties: {
      level: {
        type: "select",
        label: "最低记录等级",
        options: logLevels,
        default: "info",
        description: "按 debug、info、warn、error 递增，只记录所选等级及以上的日志。",
      },
      keepBackups: {
        type: "boolean",
        label: "保留日志备份",
        default: true,
        description: "跨天或写满时按日期和序号备份。关闭后，届时清空主文件，已有备份仍按期限清理。",
      },
      maxFileMB: {
        type: "number",
        label: "单个日志文件上限（MiB）",
        min: 1,
        max: 256,
        default: 10,
        description: "主文件达到上限后按日期和序号分卷。调低上限不会拆分已有记录。",
      },
      days: {
        type: "number",
        label: "日志备份保留天数",
        min: 1,
        max: 365,
        default: 7,
        description: "按主机本地日期计算，不含今天。缩短期限会立即清理过期备份。",
      },
    },
  },
  proxy: {
    type: "object",
    label: "出站代理",
    description: "用于模型、插件市场、远程 MCP 和使用 ctx.fetch 的插件。保存后对新请求生效。",
    properties: {
      url: {
        label: "代理地址",
        placeholder: "http://127.0.0.1:7890 或 socks5://127.0.0.1:1080",
        description: "留空直连。支持 HTTP、SOCKS5 和 SOCKS5H（由代理解析域名）。",
      },
      username: { label: "代理用户名", placeholder: "无需认证时留空" },
      password: { label: "代理密码", secret: true, bind: ["url", "username"] },
      bypassLocal: { label: "本机回环地址直连", type: "boolean", default: true },
    },
  },
})
export function object(v: unknown): v is Values {
  return !!v && typeof v === "object" && !Array.isArray(v)
}
export function visible(f: Field, siblings: Values) {
  return !f.when || siblings[f.when.key] === f.when.equals
}
export function initial(f: Field): SettingData {
  if (f.type === "array") return []
  if (f.type === "object") return defaults(f.properties!)
  return (
    f.default ??
    (f.type === "number"
      ? (f.min ?? 0)
      : f.type === "boolean"
        ? false
        : f.type === "select"
          ? f.options![0]!
          : "")
  )
}
export function defaults(schema: Settings): Values {
  return Object.fromEntries(Object.entries(schema).map(([k, f]) => [k, initial(f)]))
}
export function validateSettings(schema: Settings, depth = 0) {
  if (depth > 10 || !schema || typeof schema !== "object" || Array.isArray(schema))
    throw Error("无效的配置结构")
  for (const [key, f] of Object.entries(schema)) {
    const fail = () => {
      throw Error("无效的设置字段：" + key)
    }
    if (
      !/^[a-zA-Z][\w-]{0,63}$/.test(key) ||
      Object.hasOwn(Object.prototype, key) ||
      !f ||
      typeof f.label !== "string" ||
      (f.description !== undefined && typeof f.description !== "string") ||
      !["text", "number", "textarea", "boolean", "select", "object", "array"].includes(
        f.type ?? "text",
      ) ||
      (f.secret !== undefined && typeof f.secret !== "boolean") ||
      (f.required !== undefined && typeof f.required !== "boolean") ||
      (f.secret && (f.default !== undefined || (!!f.type && f.type !== "text"))) ||
      (f.when !== undefined &&
        (!f.when ||
          !Object.hasOwn(schema, f.when.key) ||
          schema[f.when.key]?.secret ||
          !["string", "number", "boolean"].includes(typeof f.when.equals))) ||
      (f.bind !== undefined &&
        (!Array.isArray(f.bind) || f.bind.some((k) => !Object.hasOwn(schema, k)))) ||
      (f.type === "select" &&
        (!Array.isArray(f.options) ||
          !f.options.length ||
          f.options.some((v) => typeof v !== "string"))) ||
      (f.min !== undefined && !Number.isFinite(f.min)) ||
      (f.max !== undefined && !Number.isFinite(f.max)) ||
      ((f.min ?? 0) > (f.max ?? Infinity) && f.min !== undefined)
    )
      fail()
    if (f.type === "array" || f.type === "object") {
      if (f.default !== undefined) fail()
      validateSettings(f.type === "object" ? f.properties! : { item: f.items! }, depth + 1)
    } else if (f.default !== undefined) parseField({ ...f, required: false }, f.default)
  }
}
export function parseField(f: Field, value: SettingData): SettingData {
  const fail = (): never => {
    throw Error("配置值无效：" + f.label)
  }
  if (f.type === "array") {
    if (
      !Array.isArray(value) ||
      value.length < (f.min ?? (f.required ? 1 : 0)) ||
      value.length > Math.min(f.max ?? 512, 512)
    )
      return fail()
    return value.map((item) => parseField(f.items!, item))
  }
  if (f.type === "object") {
    if (!object(value) || Object.keys(value).some((k) => !Object.hasOwn(f.properties!, k)))
      return fail()
    return parseSettings(f.properties!, value) as Values
  }
  if (f.type === "boolean") {
    if (typeof value === "boolean") return value
    if (value === "true" || value === "false") return value === "true"
    return fail()
  }
  if (f.type === "number") {
    if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return fail()
    const n = Number(value)
    if (!Number.isFinite(n) || n < (f.min ?? -Infinity) || n > (f.max ?? Infinity)) return fail()
    return n
  }
  if (
    typeof value !== "string" ||
    value.length > 8192 ||
    (f.required && !value.trim()) ||
    (f.type === "select" && !f.options?.includes(value))
  )
    return fail()
  return value
}
export function parseSettings<S extends Settings>(schema: S, values: Values): SettingValues<S> {
  const input = { ...defaults(schema), ...values }
  return Object.freeze(
    Object.fromEntries(
      Object.entries(schema).map(([k, f]) => {
        if (!visible(f, input)) return [k, initial(f)]
        return [k, parseField(f, input[k]!)]
      }),
    ),
  ) as SettingValues<S>
}
type Secret = { value: string; binding: string }
function transform(
  schema: Settings,
  values: Values,
  salt: string,
  secrets: Map<string, Secret>,
  restore: boolean,
): Values {
  function visit(f: Field, v: SettingData, path: string, parent: Values): SettingData {
    if (f.secret) {
      const binding = JSON.stringify(f.bind?.map((k) => parent[k]) ?? [])
      if (restore) {
        if (typeof v === "string") return v
        const entry = object(v) && typeof v.$keep === "string" ? secrets.get(v.$keep) : null
        if (
          !entry ||
          entry.binding !== binding ||
          !v ||
          !object(v) ||
          String(v.$keep).replace(/\/\d+\//g, "/*/") !== path.replace(/\/\d+\//g, "/*/")
        )
          throw Error("配置或地址已变，请重新输入密钥")
        return entry.value
      }
      if (typeof v !== "string" || !v) return ""
      secrets.set(path, { value: v, binding })
      return { $keep: path }
    }
    if (f.type === "array") {
      if (!Array.isArray(v)) throw Error("无效数组：" + f.label)
      return v.map((x, i) => visit(f.items!, x, path + "/" + i, parent))
    }
    if (f.type === "object") {
      if (!object(v)) throw Error("无效对象：" + f.label)
      if (restore && Object.keys(v).some((k) => !Object.hasOwn(f.properties!, k)))
        throw Error("未知的配置字段")
      return fields(f.properties!, v, path)
    }
    return v
  }
  function fields(schema: Settings, values: Values, path: string): Values {
    const input = { ...defaults(schema), ...values }
    return Object.fromEntries(
      Object.entries(schema).map(([key, f]) => [
        key,
        visit(f, input[key]!, path + "/" + key, input),
      ]),
    )
  }
  return fields(schema, values, salt)
}
export function publicValues(schema: Settings, values: Values, salt: string) {
  return transform(schema, values, salt, new Map(), false)
}
export function secretValues(schema: Settings, values: Values) {
  const secrets = new Map<string, Secret>()
  transform(schema, values, "", secrets, false)
  return [...secrets.values()].map(({ value }) => value)
}
/** Carry only compatible fields across schema upgrades. A secret must stay secret and retain its bindings. */
export function migrateValues(previous: Settings, next: Settings, saved: Values): Values {
  function move(old: Field, field: Field, value: SettingData): SettingData {
    if ((old.type ?? "text") !== (field.type ?? "text")) return initial(field)
    if (
      old.secret &&
      (!field.secret || JSON.stringify(old.bind ?? []) !== JSON.stringify(field.bind ?? []))
    )
      return ""
    if (field.type === "array" && Array.isArray(value))
      return value.map((item) => move(old.items!, field.items!, item))
    if (field.type === "object" && object(value))
      return migrateValues(old.properties!, field.properties!, value)
    return value
  }
  return Object.fromEntries(
    Object.entries(next).flatMap(([key, field]) => {
      const old = previous[key]
      if (!old || !Object.hasOwn(saved, key)) return []
      return [[key, move(old, field, saved[key]!)]]
    }),
  )
}
export function configure(schema: Settings, values: Values, changes: Values, salt: string): Values {
  if (!object(changes) || Object.keys(changes).some((k) => !Object.hasOwn(schema, k)))
    throw Error("未知配置项")
  const secrets = new Map<string, Secret>()
  const current = transform(schema, values, salt, secrets, false)
  const resolved = transform(schema, { ...current, ...changes }, salt, secrets, true)
  // Validate supplied fields now. Required fields can be filled across multiple edits before enabling.
  for (const [k, f] of Object.entries(schema)) {
    if (!visible(f, resolved)) resolved[k] = initial(f)
    else if (Object.hasOwn(changes, k)) resolved[k] = parseField(f, resolved[k]!)
  }
  return { ...values, ...resolved }
}
