import type { Meta, Maybe, Input, Output, Middleware, Handler } from "./sdk"

type Listener = {
  ready: () => boolean
  owner: string
  signal: AbortSignal
  event: string
  kind: "use" | "on" | "handle"
  priority: number
  fn: (...args: any[]) => any
  accepts?: (data: any) => boolean
}
export function untilAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    if (signal.aborted) abort()
    else signal.addEventListener("abort", abort, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort))
  })
}
export class Bus {
  private listeners = new Set<Listener>()
  constructor(private timeout = 180_000) {}
  scope(owner: string, signal: AbortSignal, ready = () => true) {
    const add = (listener: Omit<Listener, "owner" | "signal" | "ready">) => {
      signal.throwIfAborted()
      const entry = { ...listener, owner, signal, ready }
      this.listeners.add(entry)
      signal.addEventListener("abort", () => this.listeners.delete(entry), { once: true })
    }
    return {
      on: <K extends string>(event: K, fn: (value: Input<K>, meta: Meta) => Maybe<void>) =>
        add({ kind: "on", event, fn, priority: 0 }),
      handle: <K extends string>(event: K, fn: Handler<K>, accepts?: (data: Input<K>) => boolean) =>
        add({ kind: "handle", event, fn, accepts, priority: 0 }),
      use: <K extends string>(event: K, fn: Middleware<K>, priority = 0) =>
        add({ kind: "use", event, fn, priority }),
      request: <K extends string>(event: K, data: Input<K>, caller?: AbortSignal) =>
        this.dispatch(false, owner, event, data, signal, caller) as Promise<Output<K>>,
      emit: <K extends string>(event: K, data: Input<K>, caller?: AbortSignal) =>
        this.dispatch(true, owner, event, data, signal, caller) as Promise<void>,
    }
  }
  private async dispatch(
    broadcast: boolean,
    origin: string,
    event: string,
    data: unknown,
    owner: AbortSignal,
    caller?: AbortSignal,
  ) {
    const signal = AbortSignal.any([
      owner,
      ...(caller ? [caller] : []),
      AbortSignal.timeout(this.timeout),
    ])
    signal.throwIfAborted()
    const id = crypto.randomUUID()
    const entries = [...this.listeners].filter((l) => l.event === event && l.ready())
    const middleware = entries
      .filter((l) => l.kind === "use")
      .sort((a, b) => b.priority - a.priority)
    const invoke = async (l: Listener, current: AbortSignal, ...args: unknown[]) => {
      const combined = AbortSignal.any([current, l.signal])
      combined.throwIfAborted()
      return untilAbort(Promise.resolve(l.fn(...args, { origin, id, signal: combined })), combined)
    }
    const run = async (index: number, value: unknown, current: AbortSignal): Promise<unknown> => {
      current.throwIfAborted()
      const m = middleware[index]
      if (m) {
        let called = false
        return invoke(m, current, value, (next = value) => {
          if (called) throw Error("next() called twice")
          called = true
          return run(index + 1, next, AbortSignal.any([current, m.signal]))
        })
      }
      if (!broadcast) {
        const match = entries.find(
          (l) => l.kind === "handle" && !l.signal.aborted && (!l.accepts || l.accepts(value)),
        )
        if (!match) throw Error("没有插件处理 " + event)
        return invoke(match, current, value)
      }
      const results = await Promise.allSettled(
        entries.filter((l) => l.kind === "on").map((l) => invoke(l, current, value)),
      )
      const failures = results.filter((r) => r.status === "rejected")
      if (failures.length)
        throw new AggregateError(
          failures.map((f) => f.reason),
          event + " broadcast failed",
        )
    }
    return run(0, data, signal)
  }
}
