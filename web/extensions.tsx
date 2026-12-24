import { useEffect, useRef, useState } from "react"
import type { BrowserAPI, Plugin } from "../src/sdk"
import { client, type UI } from "./api"
import { Inbox } from "./inbox"
import { Logs } from "./logs"

// Native pages ship with the workbench. The server still owns registration and lifetime.
const pages = new Map([
  ["bot-inbox/messages", Inbox],
  ["webui/logs", Logs],
])

export function SettingsForm({
  entries,
  settings,
  children,
}: {
  entries: UI[]
  settings: NonNullable<BrowserAPI["settings"]>
  children: React.ReactNode
}) {
  const render = (before: boolean) =>
    entries
      .filter((e) => e.slot === "settings" && (e.position === "before") === before)
      .map((ext) => <Mount key={ext.key} ext={ext} settings={settings} />)
  return (
    <>
      {render(true)}
      {children}
      {render(false)}
    </>
  )
}

export function Mount(props: Partial<BrowserAPI> & { ext: UI }) {
  const { ext } = props
  const Page = ext.builtin && ext.slot === "page" && pages.get(ext.key)
  return Page ? (
    <Page key={ext.revision} client={client} plugin={ext.plugin} />
  ) : (
    <ExternalMount {...props} />
  )
}

function ExternalMount({
  ext,
  conversation,
  message,
  insert,
  settings,
}: Partial<BrowserAPI> & { ext: UI }) {
  const form = useRef(settings)
  form.current = settings
  const root = useRef<HTMLDivElement>(null)
  const [error, setError] = useState("")
  const base = "/plugin/" + ext.plugin + "/" + ext.revision + "/"
  const ref = useRef(insert)
  ref.current = insert
  useEffect(() => {
    let closed = false,
      cleanup: void | (() => void)
    setError("")
    const node = root.current!
    import(base + ext.entry)
      .then(({ default: plugin }: { default: Plugin }) => {
        if (closed) return
        if (!plugin.mount) throw Error("缺少 mount")
        cleanup = plugin.mount(node, ext, {
          client,
          settings: form.current
            ? { get: (k) => form.current?.get(k) ?? "", set: (k, v) => form.current?.set(k, v) }
            : undefined,
          conversation,
          message,
          asset: (path) => base + "assets/" + path,
          insert: (text) => ref.current?.(text),
          call: (name, payload) => client.call(ext.plugin, name, payload),
        })
      })
      .catch((e) => {
        if (!closed) setError(String(e))
      })
    return () => {
      closed = true
      try {
        cleanup?.()
      } catch (e) {
        console.error(e)
      }
      node.replaceChildren()
    }
  }, [base, ext.entry, ext.id, conversation, message?.content])
  return (
    <>
      {error && <small role="alert">{error}</small>}
      <div ref={root} />
    </>
  )
}
