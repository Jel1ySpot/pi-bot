import { expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { Client, StreamableHTTPClientTransport } from "../src/mcp-deps"
import { serve } from "../src/server"
import { Packages, sha } from "../src/packages"
import type { Reply } from "../src/sdk"

const key = "fixture-secret"
const headers = { Authorization: "Bearer " + key }

for (const mode of ["auto", "legacy"] as const)
  test(
    "MCP exposes the full Client over " + mode,
    async () => {
      const root = mkdtempSync(join(tmpdir(), "pi-mcp-"))
      const fixture = Buffer.from("export default {setup(){}}")
      const packages = new Packages(join(root, "packages"), async (url) =>
        url.pathname.endsWith("/marketplace/index.json")
          ? Buffer.from(
              JSON.stringify({
                version: 1,
                plugins: [
                  {
                    id: "demo",
                    name: "Demo",
                    description: "示例",
                    tags: ["测试"],
                    source: "https://raw.githubusercontent.com/org/repo/main/manifest.json",
                  },
                ],
              }),
            )
          : url.pathname.endsWith(".json")
            ? Buffer.from(
                JSON.stringify({
                  api: 1,
                  name: "demo",
                  id: "demo",
                  version: "1.0.0",
                  description: "",
                  files: { "plugin.js": sha(fixture) },
                }),
              )
            : fixture,
      )
      const app = await serve(root, 0, packages, key)
      const url = new URL("mcp", app.server.url)
      const client = new Client({ name: "test", version: "1" }, { versionNegotiation: { mode } })
      try {
        const local = app.runtime.client("test", new AbortController().signal)
        for (const method of ["GET", "POST", "DELETE"]) {
          expect((await fetch(url, { method })).status).toBe(401)
          expect(
            (await fetch(url, { method, headers: { Authorization: "Bearer invalid" } })).status,
          ).toBe(401)
        }
        expect(
          (await fetch(url, { headers: { ...headers, Origin: "https://example.com" } })).status,
        ).toBe(403)
        await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } }))
        const names = Object.entries(local).flatMap(([name, item]) =>
          typeof item === "function" ? [name] : Object.keys(item).map((k) => name + "." + k),
        )
        const tools = (await client.listTools()).tools
        expect(tools.map((t) => t.name).sort()).toEqual(names.sort())
        const call = async <T = unknown>(name: string, args = {}) => {
          const result = await client.callTool({ name, arguments: args })
          if (result.isError) throw Error(JSON.stringify(result.content))
          return (result.structuredContent as { result: T }).result
        }
        expect(await call("state")).toEqual(JSON.parse(JSON.stringify(await local.state())))
        expect(await call("capabilities")).toEqual(await local.capabilities())
        expect(await call("models")).toContain("local/echo")
        const snapshot = await call<{ revision: string }>("settings.get", { id: "$app" })
        expect(await call("settings.list")).toBeArray()
        await call("settings.update", {
          id: "$app",
          values: { historyLimit: 5 },
          revision: snapshot.revision,
        })
        await expect(
          call("settings.reset", { id: "$app", revision: snapshot.revision }),
        ).rejects.toThrow("配置已更改")
        await call("settings.reset", { id: "$app" })
        const chunks: string[] = []
        const result = await client.callTool(
          {
            name: "chat.send",
            arguments: { text: "hello", model: "local/echo", middleware: false },
          },
          {
            onprogress: (p) => chunks.push(p.message ?? ""),
          },
        )
        expect(result.isError).toBeFalsy()
        const { conversation, turn } = (result.structuredContent as { result: Reply }).result
        expect(chunks.join("")).toBe(turn.content)
        const chat = { id: conversation }
        expect(
          await call("chat.retry", {
            ...chat,
            middleware: { allow: [], events: { "model.prepare": { allow: ["trusted"] } } },
          }),
        ).toMatchObject({ turn: { status: "complete" } })
        await expect(
          call("chat.retry", { ...chat, middleware: { allow: "wrong" } }),
        ).rejects.toThrow()
        await call("chat.rename", { ...chat, title: "new" })
        expect(await call("chat.list")).toMatchObject([{ title: "new" }])
        expect(await call("chat.history", chat)).toHaveLength(2)
        await call("chat.stop", chat)
        await call("chat.delete", chat)
        await expect(call("chat.send", { text: 123 })).rejects.toThrow()
        expect(await call("chat.list")).toEqual([])
        const source = "https://raw.githubusercontent.com/org/repo/main/manifest.json"
        expect(await call("plugins.marketplace", { query: "测试", refresh: true })).toMatchObject({
          entries: [{ id: "demo", status: "available", source }],
        })
        const { digest } = await call<{ digest: string }>("plugins.preview", { url: source })
        await call("plugins.install", { url: source, digest })
        await call("plugins.update", { id: "demo", digest })
        await call("plugins.configure", { id: "demo", values: {} })
        await call("plugins.uninstall", { id: "demo" })
        const { cursor } = await call<{ cursor: string }>("watchPlugins")
        expect(await call("watchPlugins", { cursor, timeoutMs: 5 })).toEqual({
          cursor,
          changed: false,
        })
        const waiting = call("watchPlugins", { cursor, timeoutMs: 2000 })
        const { id, token } = await call<{ id: string; token: string }>("plugins.develop", {
          name: "probe",
        })
        expect(await waiting).toMatchObject({ changed: true })
        const js = Buffer.from('export default {setup(c){c.action("echo", x=>x)}}')
        const manifest = {
          api: 1,
          id,
          name: id,
          version: "1.0.0",
          description: "",
          files: { "plugin.js": sha(js) },
        }
        await call("plugins.push", {
          token,
          manifest,
          files: { "plugin.js": js.toString("base64") },
        })
        expect(await call("call", { plugin: id, action: "echo", payload: "hello" })).toBe("hello")
        expect(JSON.stringify(await call("plugins.list"))).not.toContain(token)
        await call("plugins.rotateToken", { id })
        await call("plugins.revokeToken", { id })
        await call("plugins.reload", { id })
        await call("plugins.disable", { id })
        await call("plugins.enable", { id })
        await call("plugins.uninstall", { id })
        await call("plugins.reload", { id: "mcp-server" })
        await call("plugins.disable", { id: "mcp-server" })
        expect((await fetch(url, { headers })).status).toBe(404)
        await local.plugins.enable("mcp-server")
        expect((await client.listTools()).tools.length).toBe(names.length)
      } finally {
        await client.close()
        await app.close()
        rmSync(root, { recursive: true, force: true })
      }
    },
    15000,
  )
