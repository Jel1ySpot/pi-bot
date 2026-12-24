import { pluginEntry, type PluginInfo, type Snapshot } from "../src/sdk"
import { httpClient } from "../src/remote"
// A host restart invalidates sessions and can also replace the bundled WebUI.
export const client = httpClient("/api/", undefined, () => location.reload())
export async function session(action: "login" | "logout" | "session", key?: string) {
  const res = await fetch("/auth/" + action, {
    method: "POST",
    redirect: "error",
    headers: { "X-Pi": "1", ...(key ? { Authorization: "Bearer " + key } : {}) },
  })
  if (res.status === 401) return false
  if (!res.ok) throw Error("登录服务不可用")
  return true
}
export type State = Omit<Snapshot, "preferences"> & Partial<Pick<Snapshot, "preferences">>
export const extensionList = (plugins: PluginInfo[]) =>
  plugins.flatMap((p) =>
    p.extensions.map((ext) => ({
      ...ext,
      plugin: p.manifest.id,
      entry: pluginEntry(p.manifest),
      builtin: !p.source && !p.development,
      revision: p.revision!,
      key: p.manifest.id + "/" + ext.id,
    })),
  )
export type UI = ReturnType<typeof extensionList>[number]
