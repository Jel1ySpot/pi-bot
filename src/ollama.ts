import type { Context } from "@earendil-works/pi-ai"
import type { Options } from "./provider-engine"
import type { StepRequest, StepResult } from "./sdk"
import { check } from "./packages"

export async function ollama(
  model: { id: string; baseUrl: string },
  history: Context,
  req: StepRequest,
  o: Options,
): Promise<StepResult> {
  const messages: unknown[] = []
  if (history.systemPrompt) messages.push({ role: "system", content: history.systemPrompt })
  for (const m of history.messages) {
    if (m.role === "system") continue
    const content =
      typeof m.content === "string"
        ? m.content
        : m.content
            .filter((p) => p.type === "text")
            .map((p) => p.text)
            .join("")
    if (m.role === "assistant") {
      const calls = m.content
        .filter((p) => p.type === "toolCall")
        .map((p) => ({ function: { name: p.name, arguments: p.arguments } }))
      messages.push({ role: m.role, content, tool_calls: calls.length ? calls : undefined })
    } else if (m.role === "toolResult")
      messages.push({ role: "tool", tool_name: m.toolName, content })
    else {
      const images =
        typeof m.content === "string"
          ? []
          : m.content.filter((p) => p.type === "image").map((p) => p.data)
      messages.push({ role: "user", content, images: images.length ? images : undefined })
    }
  }
  const response = await (o.fetch ?? fetch)(model.baseUrl + "/api/chat", {
    method: "POST",
    signal: o.signal,
    redirect: "error",
    headers: {
      "content-type": "application/json",
      ...(o.apiKey && o.apiKey !== "no-key" ? { authorization: "Bearer " + o.apiKey } : {}),
    },
    body: JSON.stringify({
      model: model.id,
      messages,
      stream: true,
      tools: history.tools?.map((tool) => ({ type: "function", function: tool })),
      options: {
        temperature: o.temperature,
        num_predict: o.maxTokens,
        top_p: o.topP,
        top_k: o.topK,
        stop: o.stopSequences,
        frequency_penalty: o.frequencyPenalty,
        presence_penalty: o.presencePenalty,
      },
    }),
  })
  check(response.ok && response.body, "Ollama HTTP " + response.status)
  const calls: StepResult["calls"] = []
  let text = "",
    pending = ""
  function consume(line: string) {
    if (!line.trim()) return false
    const frame = JSON.parse(line)
    check(!frame.error, "Ollama 模型请求失败")
    const delta = frame.message?.content
    if (typeof delta === "string" && delta) {
      text += delta
      req.delta?.(delta)
    }
    for (const call of frame.message?.tool_calls ?? [])
      calls.push({
        id: call.id || crypto.randomUUID(),
        name: call.function.name,
        arguments: call.function.arguments,
      })
    return frame.done === true
  }
  const decoder = new TextDecoder()
  for await (const chunk of response.body) {
    pending += decoder.decode(chunk, { stream: true })
    check(pending.length < 4000000, "模型响应过大")
    const lines = pending.split("\n")
    pending = lines.pop()!
    for (const line of lines) if (consume(line)) return { text, calls }
  }
  check(consume(pending + decoder.decode()), "模型连接提前结束")
  return { text, calls }
}
