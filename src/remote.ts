import type { Client, ChatOptions, Reply, Turn } from "./sdk"
export type Frame =
  { type: "delta"; text: string } | { type: "end"; conversation: string; turn: Turn }

/** Fetch transport. Also usable from Bun without importing React or the runtime. */
export function httpClient(base = "/api/"): Client {
  async function post(route: string, data: unknown = {}, signal?: AbortSignal) {
    const res = await fetch(base + route, {
      method: "POST",
      signal,
      headers: { "Content-Type": "application/json", "X-Pi": "1" },
      body: JSON.stringify(data),
    })
    if (!res.ok) throw Error((await res.json()).error ?? "请求失败")
    return res
  }
  async function json<T>(route: string, data?: unknown): Promise<T> {
    const res = await post(route, data)
    return res.json()
  }
  async function run(route: string, data: unknown) {
    await json(route, data)
  }
  async function send(text: string, o: ChatOptions = {}, retry = false): Promise<Reply> {
    const res = await post(
      "send",
      { id: o.conversation, model: o.model, text, retry, skills: o.skills, tools: o.tools },
      o.signal,
    )
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader()
    let buf = ""
    try {
      o.started?.()
      for (;;) {
        const chunk = await reader.read()
        if (chunk.done) throw Error("连接已中断")
        buf += chunk.value
        const lines = buf.split("\n")
        buf = lines.pop()!
        for (const line of lines) {
          const frame: Frame = JSON.parse(line)
          if (frame.type === "end") return { conversation: frame.conversation, turn: frame.turn }
          if (frame.text) o.delta?.(frame.text)
        }
      }
    } finally {
      await reader.cancel()
    }
  }
  return {
    capabilities: () => json("capabilities"),
    state: () => json("state"),
    models: () => json("models"),
    call: (id, name, payload) => json("action", { id, name, payload }),
    chat: {
      list: () => json("threads"),
      history: (id) => json("history", { id }),
      send: (text, o) => send(text, o),
      retry: (id, o) => send("", { ...o, conversation: id }, true),
      stop: (id) => run("stop", { id }),
      rename: (id, title) => run("rename", { id, title }),
      delete: (id) => run("delete", { id }),
    },
    plugins: {
      list: () => json("plugins"),
      preview: (url) => json("preview", { url }),
      async install(url, digest) {
        await run("install", { url, digest: digest ?? (await this.preview(url)).digest })
      },
      async update(id, url, digest) {
        url ??= (await this.list()).find((p) => p.manifest.id === id)?.source
        if (!url) throw Error("不支持更新")
        await run("update", { id, url, digest: digest ?? (await this.preview(url)).digest })
      },
      enable: (id) => run("enable", { id }),
      disable: (id) => run("disable", { id }),
      reload: (id) => run("reload", { id }),
      uninstall: (id) => run("uninstall", { id }),
      configure: (id, values) => run("configure", { id, values }),
    },
    settings: {
      list: () => json("settings/list"),
      get: (id) => json("settings/get", { id }),
      update: (id, values, revision) => run("settings/update", { id, values, revision }),
      reset: (id, revision) => run("settings/reset", { id, revision }),
    },
  }
}
