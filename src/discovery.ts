import { PROVIDER_DESCRIPTORS, type Model } from "@oh-my-pi/pi-catalog"
import { check } from "./packages"
import { object } from "./settings"

export function validateEndpoint(base: string) {
  const url = new URL(base)
  check(
    !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      (url.protocol === "https:" ||
        (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))),
    "仅支持 HTTPS 或本机 HTTP 服务",
  )
}
function distinct(ids: string[]) {
  return [...new Set(ids.filter((id) => id.length && id.length <= 200 && !/\s/.test(id)))].slice(
    0,
    5000,
  )
}
export async function discover(
  preset: string,
  base: string,
  format: string,
  key: string,
  catalog: Model[],
  caller: AbortSignal,
) {
  const signal = AbortSignal.any([caller, AbortSignal.timeout(9000)])
  const fallback = distinct(catalog.map((m) => m.id))
  const api = format === "auto" ? catalog[0]?.api : format
  const root =
    base.trim().replace(/\/+$/, "") ||
    catalog.find((m) => m.api === api)?.baseUrl?.replace(/\/+$/, "")
  if (base) validateEndpoint(base)
  try {
    if (
      root &&
      [
        "openai-completions",
        "openai-responses",
        "openrouter",
        "anthropic-messages",
        "google-generative-ai",
        "ollama-chat",
      ].includes(api ?? "")
    ) {
      validateEndpoint(root)
      const headers = new Headers({ Accept: "application/json" })
      let path = "/models"
      if (api === "ollama-chat") path = "/api/tags"
      if (api === "anthropic-messages") {
        if (!root.endsWith("/v1")) path = "/v1/models"
        headers.set("anthropic-version", "2023-06-01")
        if (key) headers.set("x-api-key", key)
      } else if (api === "google-generative-ai") {
        if (!/\/v\d+(beta)?$/.test(root)) path = "/v1beta/models"
        if (key) headers.set("x-goog-api-key", key)
      } else if (key) headers.set("Authorization", "Bearer " + key)
      const response = await fetch(root + path, { headers, signal, redirect: "error" })
      check(response.ok && response.body, "获取模型列表失败")
      let bytes = 0
      const chunks: Uint8Array[] = []
      for await (const chunk of response.body) {
        bytes += chunk.length
        check(bytes <= 8388608, "模型列表过大")
        chunks.push(chunk)
      }
      const json = JSON.parse(Buffer.concat(chunks).toString("utf8"))
      const rows: unknown = json.data ?? json.models ?? json
      if (Array.isArray(rows)) {
        const ids = distinct(
          rows.flatMap((row) => {
            const name =
              typeof row === "string" ? row : object(row) ? (row.id ?? row.name ?? row.model) : null
            return typeof name === "string"
              ? [api === "google-generative-ai" ? name.replace(/^models\//, "") : name]
              : []
          }),
        )
        if (ids.length) return { ids, live: true }
      }
    } else if (!base && key) {
      const desc = PROVIDER_DESCRIPTORS.find((d) => d.providerId === preset)
      const models = await desc
        ?.createModelManagerOptions({ apiKey: key })
        .fetchDynamicModels?.(signal)
      if (models?.length) return { ids: distinct(models.map((m) => m.id)), live: true }
    }
  } catch {
    caller.throwIfAborted()
  }
  return { ids: fallback, live: false }
}
