import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
import { createInterface } from "node:readline"
import type { Handler, StepRequest, StepResult } from "../sdk"
import type { Profile, Query } from "../provider-engine"

declare const MODEL_METADATA: Pick<
  typeof import("../provider-engine"),
  "formats" | "presets" | "providerSettings"
>
export const { formats, presets, providerSettings } = MODEL_METADATA

export type Job =
  | { query: Query }
  | { profile: Profile; request?: StepRequest }
  | { base: string; key: string; request: StepRequest }

// Keep credentials and messages off argv and stderr. Only the provider library runs in Bun.
async function invoke<T>(job: Job, signal: AbortSignal, delta?: StepRequest["delta"]): Promise<T> {
  signal.throwIfAborted()
  const input = JSON.stringify(job)
  const child = spawn("bun", [fileURLToPath(new URL("./provider.js", import.meta.url))], {
    stdio: ["pipe", "pipe", "ignore"],
  })
  const abort = () => {
    child.kill()
  }
  signal.addEventListener("abort", abort, { once: true })
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
  child.on("error", () => lines.close())
  child.stdin.on("error", abort)
  try {
    child.stdin.end(input)
    for await (const line of lines) {
      signal.throwIfAborted()
      let frame
      try {
        frame = JSON.parse(line)
      } catch {
        throw Error("模型进程返回了无效响应")
      }
      if ("delta" in frame) delta?.(frame.delta)
      else if ("result" in frame) return frame.result
      else throw Error("模型请求失败，请检查提供方配置")
    }
    signal.throwIfAborted()
    throw Error("模型进程未返回结果，请检查 Bun 和模型依赖")
  } finally {
    signal.removeEventListener("abort", abort)
    child.kill()
  }
}
export const queryModels = (query: Query, signal: AbortSignal) => invoke({ query }, signal)
export async function prepare(
  profile: Profile,
  signal: AbortSignal,
): Promise<Handler<"model.step">> {
  await invoke({ profile }, signal)
  return (request, { signal }) => invoke<StepResult>({ profile, request }, signal, request.delta)
}
export function compatibleStep(base: string, key: string): Handler<"model.step"> {
  return (request, { signal }) => invoke<StepResult>({ base, key, request }, signal, request.delta)
}
