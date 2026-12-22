import { setTimeout as sleep } from "node:timers/promises"
import { Client, StdioClientTransport, StreamableHTTPClientTransport } from "./mcp-deps"
import type { Builtin } from "./runtime"
import { check, identifier } from "./packages"
import { defineSettings, type InferSettings } from "./sdk"
import { object } from "./settings"

const http = { key: "transport", equals: "http" }
const stdio = { key: "transport", equals: "stdio" }
const settings = defineSettings({
  servers: {
    label: "MCP 服务",
    description:
      "仅配置可信服务。stdio 会以宿主权限启动程序。连接后还需在 Chat 或 Agent 中选择工具。",
    type: "array",
    max: 16,
    items: {
      label: "服务",
      type: "object",
      properties: {
        id: { label: "服务 ID", required: true, placeholder: "workspace" },
        transport: { label: "传输方式", type: "select", options: ["http", "stdio"] },
        url: { label: "Streamable HTTP 地址", required: true, when: http },
        token: {
          label: "Bearer Token",
          secret: true,
          bind: ["id", "url", "transport"],
          when: http,
        },
        command: { label: "可执行程序", required: true, when: stdio },
        args: {
          label: "命令行参数（勿填密钥）",
          type: "array",
          items: { label: "参数" },
          when: stdio,
        },
        env: {
          label: "环境变量 JSON",
          secret: true,
          bind: ["id", "transport", "command", "args"],
          when: stdio,
        },
        allow: {
          label: "允许注册的工具，留空为全部",
          type: "array",
          items: { label: "工具名", required: true },
        },
        timeout: { label: "调用超时（秒）", type: "number", default: 30, min: 1, max: 120 },
        enabled: { label: "启用", type: "boolean", default: true },
      },
    },
  },
})
type Server = InferSettings<typeof settings>["servers"][number]
function transport(server: Server, cwd: string, request: typeof fetch) {
  if (server.transport === "stdio") {
    let env: unknown
    try {
      env = JSON.parse(server.env || "{}")
    } catch {
      throw Error("环境变量必须为 JSON 对象")
    }
    check(
      object(env) &&
        Object.entries(env).every(
          ([k, v]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && typeof v === "string",
        ),
      "环境变量需使用字符串键值",
    )
    return new StdioClientTransport({
      command: server.command,
      args: server.args,
      cwd,
      env: env as Record<string, string>,
      stderr: "ignore",
    })
  }
  const url = new URL(server.url)
  check(
    !url.username &&
      !url.password &&
      !url.hash &&
      !url.search &&
      (url.protocol === "https:" ||
        (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))),
    "MCP 仅支持 HTTPS 或本机 HTTP，请用独立凭据字段",
  )
  return new StreamableHTTPClientTransport(url, {
    fetch: request,
    requestInit: {
      redirect: "error",
      headers: server.token ? { Authorization: "Bearer " + server.token } : {},
    },
  })
}
export const mcp: Builtin = {
  enabled: false,
  manifest: {
    id: "mcp",
    api: 1,
    version: "1.0.0",
    files: {},
    name: "MCP",
    description: "连接本地 stdio 和远程 Streamable HTTP 服务，将工具注册到公共目录。",
    settings,
  },
  plugin: {
    async setup(ctx) {
      const { servers } = ctx.values as InferSettings<typeof settings>
      const active = servers.filter((s) => s.enabled)
      check(
        new Set(active.map((s) => s.id)).size === active.length &&
          active.every((s) => identifier.test(s.id)),
        "服务 ID 无效或重复",
      )
      await Promise.all(
        active.map(async (server) => {
          const { id } = server
          const connection = transport(server, ctx.dataPath, (input, init) => ctx.fetch(input, init))
          const client = new Client(
            { name: "pi-bot", version: "0.1.0" },
            { versionNegotiation: { mode: server.transport === "stdio" ? "legacy" : "auto" } },
          )
          ctx.dispose(async () => {
            if (connection instanceof StreamableHTTPClientTransport && connection.sessionId)
              await Promise.race([connection.terminateSession().catch(() => {}), sleep(1000)])
            await client.close()
          })
          const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(18000)])
          try {
            await client.connect(connection, { signal })
            const { tools } = await client.listTools({}, { signal })
            check(tools.length <= 512, "工具过多")
            for (const tool of tools) {
              if (server.allow.length && !server.allow.includes(tool.name)) continue
              ctx.signal.throwIfAborted()
              ctx.tool(
                {
                  id: id + "/" + tool.name,
                  description: tool.description ?? tool.name,
                  inputSchema: tool.inputSchema,
                },
                async (args, meta) => {
                  try {
                    const result = await client.callTool(
                      { name: tool.name, arguments: args },
                      { signal: meta.signal, timeout: Math.round(server.timeout * 1000) },
                    )
                    const text = result.content
                      .filter((x) => x.type === "text")
                      .map((x) => x.text)
                      .join("\n")
                    return {
                      text: text || JSON.stringify(result.structuredContent ?? result.content),
                      details: result.structuredContent,
                      isError: !!result.isError,
                    }
                  } catch {
                    meta.signal.throwIfAborted()
                    throw Error("MCP 工具调用失败或超时：" + id + "/" + tool.name)
                  }
                },
              )
            }
          } catch {
            throw Error("MCP 服务连接或工具注册失败：" + id + "，请检查地址、鉴权和工具定义")
          }
        }),
      )
    },
  },
}
