import type { AgentCheckpoint, ModelRequest, Selection, ToolRound } from "./sdk"
import { check } from "./packages"

// In-process only. Never put provider state into messages or wire options.
export const continuation = Symbol("continuation")
export type Control = {
  resume?: AgentCheckpoint
  executing?: (state: unknown, calls: unknown) => void
  record?: (checkpoint: AgentCheckpoint, selected: Selection) => void | Promise<void>
}
export type ControlledRequest = ModelRequest & { [continuation]?: Control }

export function usage(history: ToolRound[]) {
  const called = new Set<string>()
  let output = 0
  for (const round of history) {
    check(
      typeof round.model === "string" &&
        typeof round.text === "string" &&
        (round.after === undefined || (Number.isSafeInteger(round.after) && round.after >= 0)) &&
        Array.isArray(round.results) &&
        round.results.length,
      "工具轮次无效",
    )
    for (const { call, text } of round.results) {
      check(
        typeof call?.id === "string" &&
          call.id &&
          !called.has(call.id) &&
          typeof call.name === "string" &&
          call.arguments &&
          typeof call.arguments === "object" &&
          typeof text === "string",
        "无效或重复的工具调用",
      )
      called.add(call.id)
      output += text.length
    }
  }
  check(output <= 256000, "累计工具结果过长")
  return { called, output }
}

export function validateCheckpoint(checkpoint: AgentCheckpoint) {
  const { history, pins, maxCalls } = checkpoint
  check(
    Array.isArray(history) &&
      history.length &&
      Array.isArray(pins) &&
      Number.isInteger(maxCalls) &&
      maxCalls >= 1 &&
      maxCalls <= 32,
    "Agent 检查点无效",
  )
  const { called } = usage(history)
  check(called.size <= maxCalls, "已达到本次工具调用上限")
  const names = new Set<string>(),
    ids = new Set<string>()
  for (const { id, name, revision } of pins) {
    check(
      typeof id === "string" &&
        id &&
        !ids.has(id) &&
        typeof name === "string" &&
        name &&
        !names.has(name) &&
        typeof revision === "string" &&
        revision,
      "工具绑定无效",
    )
    ids.add(id)
    names.add(name)
  }
}
