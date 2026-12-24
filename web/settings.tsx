import { useState, useEffect } from "react"
import type { SettingsSnapshot, Values } from "../src/sdk"
import { client, extensionList, iconUrl, type State } from "./api"
import { PluginIcon } from "./plugin-icon"
import { Fields } from "./fields"
import { Update } from "./update"
import { SettingsForm } from "./extensions"
import { SlidersHorizontal, Plug, RotateCcw, Check } from "lucide-react"

export function Preferences({ state, refresh }: { state: State; refresh: () => Promise<void> }) {
  const [all, list] = useState<SettingsSnapshot[]>([])
  const [selected, open] = useState("$app")
  const [data, set] = useState<Values>({})
  const [busy, setBusy] = useState(false)
  const [error, report] = useState("")
  const [saved, mark] = useState(false)
  const snapshot = all.find((s) => s.id === selected)
  const entries = extensionList(state.plugins).filter((ext) => ext.slot === "settings")
  function change(data: Values) {
    set(data)
    mark(false)
  }
  function choose(row: SettingsSnapshot) {
    open(row.id)
    change(row.values)
    report("")
  }
  async function load(id: string) {
    const rows = await client.settings.list()
    list(rows)
    choose(rows.find((r) => r.id === id) ?? rows[0]!)
  }
  useEffect(() => {
    load("$app").catch((e) => report(e.message))
  }, [])
  const revision = state.plugins.find((p) => p.manifest.id === selected)?.settingsRevision
  useEffect(() => {
    if (
      !revision ||
      !snapshot ||
      revision === snapshot.revision ||
      busy ||
      data !== snapshot.values
    )
      return
    let cancelled = false
    client.settings
      .get(selected)
      .then((row) => {
        if (cancelled) return
        list((rows) => rows.map((item) => (item.id === selected ? row : item)))
        set((old) => (old === snapshot.values ? row.values : old))
      })
      .catch((e) => {
        if (!cancelled) report(e.message)
      })
    return () => {
      cancelled = true
    }
  }, [revision, selected, snapshot, busy, data])
  async function save(reset = false) {
    if (!snapshot || busy) return
    if (reset && !confirm("恢复默认值将清除当前分组的设置和密钥。确定继续？")) return
    setBusy(true)
    report("")
    mark(false)
    try {
      if (reset) await client.settings.reset(selected, snapshot.revision)
      else await client.settings.update(selected, data, snapshot.revision)
      await load(selected)
      await refresh()
      mark(true)
    } catch (e) {
      report((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="admin">
      <h1>设置</h1>
      <div className="preferences">
        <div className="groups">
          {all
            .filter((r) => Object.keys(r.schema).length || entries.some((e) => e.plugin === r.id))
            .map((r) => (
              <button
                disabled={busy}
                className={r.id === selected ? "selected" : ""}
                key={r.id}
                onClick={() => choose(r)}
              >
                <PluginIcon
                  src={iconUrl(state.plugins.find((p) => p.manifest.id === r.id)?.manifest)}
                >
                  {r.id === "$app" ? <SlidersHorizontal /> : <Plug />}
                </PluginIcon>
                {r.name}
              </button>
            ))}
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            save()
          }}
        >
          {snapshot && (
            <>
              <div className="line">
                <strong>{snapshot.name}</strong>
                <button type="button" disabled={busy} onClick={() => save(true)}>
                  <RotateCcw />
                  恢复默认
                </button>
              </div>
              <SettingsForm
                entries={entries.filter((ext) => ext.plugin === selected)}
                settings={{
                  get: (k) => data[k] ?? "",
                  set: (k, v) => {
                    set((old) => ({ ...old, [k]: v }))
                    mark(false)
                  },
                }}
              >
                <Fields plugin={selected} schema={snapshot.schema} values={data} change={change} />
              </SettingsForm>
              <div className="line">
                <small role="status">{saved ? "设置已保存" : ""}</small>
                <button disabled={busy} className="primary">
                  <Check />
                  保存设置
                </button>
              </div>
            </>
          )}
          {error && <p role="alert">{error}</p>}
          {snapshot?.id === "$app" &&
            state.plugins.some((p) => p.manifest.id === "webui" && p.running) && <Update />}
        </form>
      </div>
    </section>
  )
}
