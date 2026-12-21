import type { PluginInfo, Snapshot } from "../src/sdk"
import { httpClient } from "../src/remote"
export const client = httpClient()
export type State = Omit<Snapshot, "preferences"> & Partial<Pick<Snapshot, "preferences">>
export const extensionList = (plugins: PluginInfo[]) =>
  plugins.flatMap((p) =>
    p.extensions.map((ext) => ({
      ...ext,
      plugin: p.manifest.id,
      builtin: !p.source && !p.development,
      revision: p.revision!,
      key: p.manifest.id + "/" + ext.id,
    })),
  )
export type UI = ReturnType<typeof extensionList>[number]
