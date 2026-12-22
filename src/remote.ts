import {
  userMessage,
  type ChatInput,
  type Client,
  type ChatOptions,
  type Reply,
  type Turn,
} from "./sdk"
export type Frame =
  { type: "delta"; text: string } | { type: "end"; conversation: string; turn: Turn }

/** Fetch transport. Also usable from Bun without importing React or the runtime. */
export function httpClient(base = "/api/", key?: string, onUnauthorized?: () => void): Client {
  async function post(route: string, data: unknown = {}, signal?: AbortSignal) {
    const res = await fetch(base + route, {
      method: "POST",
      signal,
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        "X-Pi": "1",
        ...(key ? { Authorization: "Bearer " + key } : {}),
      },
      body: JSON.stringify(data),
    })
    if (res.status === 401) onUnauthorized?.()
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
  async function send(input: ChatInput, o: ChatOptions = {}, retry = false): Promise<Reply> {
    const { content, segments, source } = userMessage(input)
    const text = segments ? { ...source, text: content, segments } : content
    const res = await post(
      "send",
      {
        id: o.conversation,
        model: o.model,
        text,
        retry,
        skills: o.skills,
        tools: o.tools,
        middleware: o.middleware,
      },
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
    async watchPlugins(onChange, signal) {
      try {
        const reader = (await post("watch", {}, signal)).body!.getReader()
        try {
          while (!(await reader.read()).done) onChange()
        } finally {
          await reader.cancel()
        }
      } catch (e) {
        if (!signal.aborted) throw e
      }
    },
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
      develop: (name) => json("dev/create", { name }),
      rotateToken: (id) => json("dev/rotate", { id }),
      revokeToken: (id) => run("dev/revoke", { id }),
      async push(token, { manifest, files }) {
        const body = new FormData()
        body.set("manifest", JSON.stringify(manifest))
        for (const [file, bytes] of Object.entries(files))
          body.set(file, new Blob([new Uint8Array(bytes)]), file)
        const res = await fetch(base + "dev/push", {
          method: "POST",
          headers: { "X-Pi": "1", Authorization: "Bearer " + token },
          redirect: "error",
          body,
        })
        if (!res.ok) throw Error((await res.json()).error ?? "同步失败")
        return res.json()
      },
      list: () => json("plugins"),
      marketplace: (options) => json("marketplace", options),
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
