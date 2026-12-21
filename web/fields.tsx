import { useId, useState, useEffect } from "react"
import { ChevronDown, Plus, Trash2, RefreshCw, ArrowUp, ArrowDown, X } from "lucide-react"
import type { Settings, Field, SettingData, Values } from "../src/sdk"
import { visible, initial, object } from "../src/settings"
import { client } from "./api"

type EditorProps = {
  plugin: string
  schema: Settings
  values: Values
  change: (next: Values) => void
}
export function Fields({ plugin, schema, values, change }: EditorProps) {
  return (
    <div className="fields">
      {Object.entries(schema).map(
        ([k, f]) =>
          visible(f, values) && (
            <Input
              key={k}
              field={f}
              plugin={plugin}
              parent={values}
              value={values[k] ?? initial(f)}
              set={(v) => {
                const next = { ...values, [k]: v }
                for (const [key, field] of Object.entries(schema)) {
                  if (field.secret && field.bind?.includes(k) && values[k] !== v) next[key] = ""
                }
                if (f.presets && typeof v === "string" && Object.hasOwn(f.presets, v))
                  Object.assign(next, structuredClone(f.presets[v]))
                change(next)
              }}
            />
          ),
      )}
    </div>
  )
}
function Input({
  field: f,
  value: v,
  set,
  plugin,
  parent,
}: {
  field: Field
  value: SettingData
  set: (v: SettingData) => void
  plugin: string
  parent: Values
}) {
  const id = useId()
  const help = f.description && <small>{f.description}</small>
  const [suggestions, list] = useState<string[]>([])
  const source = parent.preset
  useEffect(() => {
    let closed = false
    if (f.suggestions)
      client
        .call<string[]>(plugin, f.suggestions!, source)
        .then((items) => {
          if (!closed) list(items)
        })
        .catch(() => {})
    return () => {
      closed = true
    }
  }, [plugin, f.suggestions, source])
  if (f.type === "array" && f.discover && Array.isArray(v)) {
    return <Choices plugin={plugin} field={f} parent={parent} values={v} set={set} />
  }
  if (f.type === "object" && object(v))
    return (
      <fieldset>
        <legend>{f.label}</legend>
        {help}
        <Fields plugin={plugin} schema={f.properties!} values={v} change={set} />
      </fieldset>
    )
  if (f.type === "array" && Array.isArray(v)) {
    const item = f.items!
    const move = (from: number, to: number) => {
      const next = v.slice()
      next.splice(to, 0, ...next.splice(from, 1))
      set(next)
    }
    return (
      <section className="array">
        <div className="line">
          <b>
            {f.label} · {v.length}
          </b>
          <button
            type="button"
            disabled={v.length >= (f.max ?? 512)}
            onClick={() => set([...v, initial(item)])}
          >
            <Plus />
            添加{item.label}
          </button>
        </div>
        {help}
        {v.map((x, i) => {
          const buttons = (
            <div className="arrayActions">
              {v.length > 1 && (
                <>
                  <button type="button" disabled={!i} title="上移" onClick={() => move(i, i - 1)}>
                    <ArrowUp />
                  </button>
                  <button
                    type="button"
                    disabled={i === v.length - 1}
                    title="下移"
                    onClick={() => move(i, i + 1)}
                  >
                    <ArrowDown />
                  </button>
                </>
              )}
              <button type="button" title="移除" onClick={() => set(v.filter((_, j) => i !== j))}>
                <Trash2 />
              </button>
            </div>
          )
          const update = (value: SettingData) => set(v.map((old, j) => (j === i ? value : old)))
          if (item.type === "object" && object(x))
            return (
              <div className="entry" key={i}>
                {buttons}
                <details open>
                  <summary>
                    <ChevronDown />
                    {String(x.provider || x.id || x.name || item.label + " " + (i + 1))}
                  </summary>
                  <Fields plugin={plugin} schema={item.properties!} values={x} change={update} />
                </details>
              </div>
            )
          return (
            <div className="item" key={i}>
              <Input plugin={plugin} field={item} parent={parent} value={x} set={update} />
              {buttons}
            </div>
          )
        })}
      </section>
    )
  }
  const stored = f.secret && object(v)
  const props = {
    id,
    required: f.required && !stored,
    value: stored ? "" : String(v),
    placeholder: stored ? "已设置，输入后替换" : f.placeholder,
  }
  return (
    <div className={"field " + (f.type ?? "text")}>
      <label htmlFor={id}>
        {f.label}
        {f.required ? " *" : ""}
      </label>
      {f.type === "boolean" ? (
        <input
          id={id}
          type="checkbox"
          checked={v === true}
          onChange={(e) => set(e.target.checked)}
        />
      ) : f.type === "select" ? (
        <select {...props} onChange={(e) => set(e.target.value)}>
          {f.options?.map((o) => (
            <option key={o}>{o}</option>
          ))}
        </select>
      ) : f.type === "textarea" ? (
        <textarea {...props} onChange={(e) => set(e.target.value)} />
      ) : (
        <div className="fieldInput">
          <input
            {...props}
            type={f.secret ? "password" : f.type === "number" ? "number" : "text"}
            autoComplete="off"
            step="any"
            min={f.min}
            max={f.max}
            list={suggestions.length ? id + "-list" : undefined}
            onChange={(e) =>
              set(f.type === "number" && e.target.value ? Number(e.target.value) : e.target.value)
            }
          />
          {stored && (
            <button type="button" title="清除已存密钥" onClick={() => set("")}>
              <X />
            </button>
          )}
          {!!suggestions.length && (
            <datalist id={id + "-list"}>
              {suggestions.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </datalist>
          )}
        </div>
      )}
      {help}
    </div>
  )
}
function Choices({
  field,
  plugin,
  parent,
  values,
  set,
}: {
  field: Field
  plugin: string
  parent: Values
  values: SettingData[]
  set: (v: SettingData) => void
}) {
  const config = field.discover!
  const payload = JSON.stringify(Object.fromEntries(config.depends.map((k) => [k, parent[k]])))
  const [query, search] = useState("")
  const [refresh, fetchAgain] = useState(0)
  const [status, show] = useState("")
  const [rows, list] = useState<string[]>([])
  useEffect(() => {
    let closed = false
    list([])
    show("正在获取…")
    const timer = setTimeout(() => {
      client
        .call<{ ids: string[]; live: boolean }>(plugin, config.action, JSON.parse(payload))
        .then((data) => {
          if (closed) return
          list(data.ids)
          show(
            data.ids.length
              ? (data.live ? "在线" : "内置目录") + " · " + data.ids.length
              : "暂无可选项，可手动添加",
          )
        })
        .catch(() => {
          if (!closed) show("获取失败，请检查插件状态或手动添加")
        })
    }, 650)
    return () => {
      closed = true
      clearTimeout(timer)
    }
  }, [payload, plugin, config.action, refresh])
  const selected = values.map(String).filter(Boolean)
  const matches = rows.filter((s) => s.toLowerCase().includes(query.trim().toLowerCase()))
  function add(text: string) {
    if (!text || selected.includes(text)) return
    set([...selected, text])
    search("")
  }
  return (
    <section className="choices">
      <div className="line">
        <b>
          {field.label} · {selected.length}
        </b>
        <button type="button" title="刷新列表" onClick={() => fetchAgain((n) => n + 1)}>
          <RefreshCw />
          {status}
        </button>
      </div>
      {field.description && <small>{field.description}</small>}
      <div className="chips">
        {selected.map((item, i) => (
          <button
            key={i}
            type="button"
            onClick={() => set(selected.filter((_, j) => i !== j))}
            title={"移除 " + item}
          >
            {item}
            <X />
          </button>
        ))}
      </div>
      <div className="fieldInput">
        <input
          aria-label={field.items?.label}
          value={query}
          placeholder={"搜索或输入" + (field.items?.label ?? "名称") + "，回车添加"}
          onChange={(e) => search(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault()
              add(query.trim())
            }
          }}
        />
        <button type="button" onClick={() => add(query.trim())} disabled={!query.trim()}>
          <Plus />
          添加
        </button>
      </div>
      {!!matches.length && (
        <div className="options">
          {matches.slice(0, 100).map((item) => (
            <label key={item}>
              <input
                type="checkbox"
                checked={selected.includes(item)}
                onChange={(e) =>
                  e.target.checked ? add(item) : set(selected.filter((s) => s !== item))
                }
              />
              {item}
            </label>
          ))}
          {matches.length > 100 && <small>显示前 100 项，请搜索缩小范围</small>}
        </div>
      )}
    </section>
  )
}
