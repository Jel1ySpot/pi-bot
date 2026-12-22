import type { Context, DispatchOptions, MiddlewarePolicy } from "./sdk"

export type Permit = (event: string, owner: string) => boolean

function check(condition: unknown): asserts condition {
  if (!condition) throw Error("中间件策略无效")
}

function record(value: unknown): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
}

function owners(value: unknown) {
  if (value === undefined) return
  check(
    Array.isArray(value) &&
      value.length <= 256 &&
      value.every((id) => typeof id === "string" && /^[a-z][a-z0-9_-]{0,63}$/.test(id)),
  )
  return new Set<string>(value)
}

function filter(value: unknown) {
  if (typeof value === "boolean") return () => value
  check(record(value) && Object.keys(value).every((k) => k === "allow" || k === "deny"))
  const allow = owners(value.allow),
    deny = owners(value.deny)
  return (owner: string) => (!allow || allow.has(owner)) && !deny?.has(owner)
}

/** Snapshot caller-owned arrays before any user middleware runs. */
export function compilePolicy(policy: MiddlewarePolicy): Permit {
  if (typeof policy === "boolean") return () => policy
  check(record(policy))
  const { events, ...base } = policy
  const fallback = filter(base)
  const overrides = new Map<string, ReturnType<typeof filter>>()
  if (events !== undefined) {
    check(record(events) && Object.keys(events).length <= 128)
    for (const [event, rule] of Object.entries(events)) {
      check(event.length > 0 && event.length <= 256)
      overrides.set(event, filter(rule))
    }
  }
  return (event, owner) => (overrides.get(event) ?? fallback)(owner)
}

export function dispatchOptions(options?: AbortSignal | DispatchOptions): DispatchOptions {
  if (options instanceof AbortSignal) return { signal: options }
  return options ?? {}
}

// Apply the same policy to attachment resolution and generation. Validate before writing a turn.
export function scopedRequest(
  request: Context["request"],
  policy?: MiddlewarePolicy,
): Context["request"] {
  if (policy === undefined) return request
  compilePolicy(policy)
  const middleware = structuredClone(policy)
  return (event, data, opts) => request(event, data, { ...dispatchOptions(opts), middleware })
}
