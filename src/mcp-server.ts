import { createMcpHandler, McpServer, z, type ServerContext } from "./mcp-deps"
import type { Builtin } from "./runtime"
import type { Client, Manifest, Values } from "./sdk"

type ChatInput = Parameters<Client["chat"]["send"]>[0]

const str = z.string().min(1)
const id = { id: str }
const revision = str.optional()
const values = z.record(z.string(), z.unknown())
const segments = z.array(
  z.looseObject({
    type: z.enum(["text", "at", "face", "sticker", "image", "audio", "video", "file", "custom"]),
  }),
)
const message = z
  .union([
    str,
    segments,
    z.strictObject({
      text: z.string(),
      segments: segments.optional(),
      bot: str.optional(),
      channel: str.optional(),
      thread: str.optional(),
    }),
  ])
  .describe("文本、SDK 消息段数组或含 text 和 segments 的消息对象")
const middlewareIds = z
  .array(z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/))
  .max(256)
  .optional()
const middlewareFilter = z.strictObject({ allow: middlewareIds, deny: middlewareIds })
const middleware = z
  .union([
    z.boolean(),
    middlewareFilter.extend({
      events: z.record(str.max(256), z.union([z.boolean(), middlewareFilter])).optional(),
    }),
  ])
  .describe("按注册插件 ID 筛选中间件，false 跳过全部可选中间件")
const selection = {
  middleware: middleware.optional(),
  model: str.optional(),
  skills: z.array(str).optional(),
  tools: z.array(str).optional(),
}
const watchArgs = { cursor: str.optional(), timeoutMs: z.int().min(0).max(30000).optional() }
const pushArgs = {
  token: str,
  manifest: z
    .object({
      api: z.literal(1),
      id: str,
      name: str,
      version: str,
      description: z.string(),
      files: z.record(str, str),
      settings: values.optional(),
      modelProvider: z.enum(["single", "multi"]).optional(),
    })
    .strict(),
  files: z.record(str, z.base64()).describe("相对文件路径到标准 Base64 文件内容的映射"),
}

type Group = "chat" | "plugins" | "settings"
type Operation =
  | Exclude<keyof Client, Group>
  | {
      [K in Group]: `${K}.${keyof Client[K] & string}`
    }[Group]
type Watch = (cursor: string | undefined, timeout: number, signal: AbortSignal) => Promise<unknown>

function makeServer(client: Client, owner: AbortSignal, watch: Watch) {
  const server = new McpServer({ name: "pi-bot", version: "1.0.0" })
  const { chat, plugins, settings } = client
  function tool<S extends z.ZodRawShape>(
    name: Operation,
    description: string,
    shape: S,
    run: (
      args: z.output<z.ZodObject<S>>,
      signal: AbortSignal,
      req: ServerContext["mcpReq"],
    ) => Promise<unknown>,
  ) {
    const inputSchema = z.strictObject(shape)
    server.registerTool(
      name,
      { description, inputSchema },
      async (args, { mcpReq }: ServerContext) => {
        const signal = AbortSignal.any([owner, mcpReq.signal])
        signal.throwIfAborted()
        const result = await run(args, signal, mcpReq)
        const output = result === undefined ? { ok: true } : result
        return {
          content: [{ type: "text" as const, text: JSON.stringify(output) }],
          structuredContent: { result: output },
        }
      },
    )
  }
  tool("state", "读取插件、模型、会话和应用偏好", {}, client.state)
  tool("models", "列出可用模型", {}, client.models)
  tool("capabilities", "列出 Skill 和工具目录", {}, client.capabilities)
  tool(
    "call",
    "调用插件公开的 action",
    { plugin: str, action: str, payload: z.unknown().optional() },
    (a) => client.call(a.plugin, a.action, a.payload),
  )
  tool(
    "watchPlugins",
    "首次获取 cursor，后续携带 cursor 等待插件变动，超时返回 changed=false",
    watchArgs,
    (a, signal) => watch(a.cursor, a.timeoutMs ?? 25000, signal),
  )

  tool("chat.list", "列出会话", {}, chat.list)
  tool("chat.history", "读取会话历史", id, (a) => chat.history(a.id))
  tool(
    "chat.send",
    "发送消息，省略 conversation 新建会话",
    { text: message, conversation: str.optional(), ...selection },
    ({ text, ...options }, signal, req) =>
      chat.send(text as ChatInput, { ...options, signal, ...progress(req) }),
  )
  tool(
    "chat.retry",
    "重新生成最后一条回复",
    { ...id, ...selection },
    ({ id, ...options }, signal, req) => chat.retry(id, { ...options, signal, ...progress(req) }),
  )
  tool("chat.stop", "停止生成", id, (a) => chat.stop(a.id))
  tool("chat.rename", "重命名会话", { ...id, title: str }, (a) => chat.rename(a.id, a.title))
  tool("chat.delete", "删除会话和消息", id, (a) => chat.delete(a.id))

  tool("settings.list", "列出所有设置组", {}, settings.list)
  tool("settings.get", "获取设置组及 revision", id, (a) => settings.get(a.id))
  tool("settings.update", "更新设置组，建议传入当前 revision", { ...id, values, revision }, (a) =>
    settings.update(a.id, a.values as Values, a.revision),
  )
  tool("settings.reset", "重置设置组并清除已保存的密钥", { ...id, revision }, (a) =>
    settings.reset(a.id, a.revision),
  )

  tool("plugins.list", "列出插件和运行状态", {}, plugins.list)
  tool(
    "plugins.marketplace",
    "搜索插件市场并检查可用更新，使用 source 和 latest.digest 确认安装或更新",
    { query: z.string().max(120).optional(), refresh: z.boolean().optional() },
    (options) => plugins.marketplace(options),
  )
  tool("plugins.preview", "预览插件清单与摘要", { url: str }, (a) => plugins.preview(a.url))
  tool(
    "plugins.install",
    "安装可信插件，建议先预览并传入 digest",
    { url: str, digest: str.optional() },
    (a) => plugins.install(a.url, a.digest),
  )
  tool(
    "plugins.update",
    "更新可信插件，建议先预览并传入 digest",
    { ...id, url: str.optional(), digest: str.optional() },
    (a) => plugins.update(a.id, a.url, a.digest),
  )
  tool("plugins.configure", "合并插件配置", { ...id, values }, (a) =>
    plugins.configure(a.id, a.values as Values),
  )
  tool("plugins.enable", "启用插件并运行代码", id, (a) => plugins.enable(a.id))
  tool("plugins.disable", "停用插件", id, (a) => plugins.disable(a.id))
  tool("plugins.reload", "重载插件", id, (a) => plugins.reload(a.id))
  tool("plugins.uninstall", "卸载插件", id, (a) => plugins.uninstall(a.id))
  tool("plugins.develop", "创建开发插件并返回私密开发令牌", { name: str }, (a) =>
    plugins.develop(a.name),
  )
  tool("plugins.rotateToken", "轮换并返回私密开发令牌", id, (a) => plugins.rotateToken(a.id))
  tool("plugins.revokeToken", "撤销开发令牌", id, (a) => plugins.revokeToken(a.id))
  tool("plugins.push", "用开发令牌推送可信插件，首次推送自动运行", pushArgs, (a) =>
    plugins.push(a.token, {
      manifest: a.manifest as Manifest,
      files: Object.fromEntries(
        Object.entries(a.files).map(([path, data]) => [path, Buffer.from(data, "base64")]),
      ),
    }),
  )
  return server
}

function progress(req: ServerContext["mcpReq"]) {
  const progressToken = req._meta?.progressToken
  if (progressToken === undefined) return {}
  let count = 0
  function send(message: string) {
    void req
      .notify({
        method: "notifications/progress",
        params: { progressToken, progress: ++count, message },
      })
      .catch(() => {})
  }
  return { started: () => send(""), delta: send }
}

export const mcpServer: Builtin = {
  enabled: true,
  manifest: {
    api: 1,
    id: "mcp-server",
    version: "1.0.0",
    files: {},
    name: "MCP 服务端",
    description: "在 /mcp 提供全部 Client 操作。仅向可信客户端提供工作台访问密钥。",
  },
  plugin: {
    setup(ctx) {
      let cursor = crypto.randomUUID()
      const changes = new EventTarget()
      void ctx.client.watchPlugins(() => {
        cursor = crypto.randomUUID()
        changes.dispatchEvent(new Event("change"))
      }, ctx.signal)
      const watch: Watch = async (last, timeout, signal) => {
        if (last === cursor && timeout) {
          const done = AbortSignal.any([signal, AbortSignal.timeout(timeout)])
          await new Promise<void>((resolve) => {
            const finish = () => {
              changes.removeEventListener("change", finish)
              done.removeEventListener("abort", finish)
              resolve()
            }
            changes.addEventListener("change", finish)
            done.addEventListener("abort", finish)
          })
        }
        signal.throwIfAborted()
        return { cursor, changed: cursor !== last }
      }
      // Each stateless exchange owns its transport. A self-reload cancels work
      // through the scoped client, but can still send the final management result.
      for (const method of ["POST", "GET", "DELETE"] as const)
        ctx.route(method, "/mcp", (request, client, signal) =>
          createMcpHandler(() => makeServer(client, signal, watch), {
            maxRequestBodySize: 24 * 1024 * 1024,
          }).fetch(request),
        )
    },
  },
}
