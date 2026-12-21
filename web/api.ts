import type { PluginInfo } from "../src/sdk"
import type { Thread } from "../src/chat"
export type State = { plugins: PluginInfo[]; models: string[]; threads: Thread[] }
export async function post(route: string, data: unknown = {}) {
  const res = await fetch("/api/" + route, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Pi": "1" },
    body: JSON.stringify(data),
  })
  if (!res.ok) throw Error((await res.json()).error ?? "请求失败")
  return res
}
export async function api<T = unknown>(route: string, data?: unknown): Promise<T> {
  return (await post(route, data)).json()
}
export const extensionList = (plugins: PluginInfo[]) =>
  plugins.flatMap((p) =>
    p.extensions.map((ext) => ({
      ...ext,
      plugin: p.manifest.id,
      revision: p.revision!,
      key: p.manifest.id + "/" + ext.id,
    })),
  )
export type UI = ReturnType<typeof extensionList>[number]
