import { AsyncLocalStorage } from "node:async_hooks"
import type {
  Meta,
  Maybe,
  Input,
  Output,
  Middleware,
  Handler,
  MiddlewarePolicy,
  DispatchOptions,
  EventRegistry,
  PluginEventChannel,
} from "./sdk"
import { compilePolicy, dispatchOptions, type Permit } from "./middleware"

// Internal protocol stages are not optional plugin transforms. No SDK flag or reserved priority.
const stages = new WeakSet<Function>()
export function protocolStage<K extends string>(fn: Middleware<K>) {
  stages.add(fn)
  return fn
}
const modelEvents = new Set(["chat.send", "agent.run", "model.generate", "model.step"])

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
  private registrations = new Set<{ ready: () => boolean; names: () => Iterable<string> }>()
  private defaults = new Map<string, Permit>()
  private policies = new AsyncLocalStorage<{ rules?: readonly Permit[] }>()
  constructor(private timeout = 180_000) {}
  scope(owner: string, signal: AbortSignal, ready = () => true) {
    let configured: Permit | undefined
    const add = (listener: Omit<Listener, "owner" | "signal" | "ready">) => {
      signal.throwIfAborted()
      const entry = { ...listener, owner, signal, ready }
      this.listeners.add(entry)
      signal.addEventListener("abort", () => this.listeners.delete(entry), { once: true })
    }
    const channels = new Map<string, PluginEventChannel<any, any>>()
    const events: EventRegistry = {
      register: <T, R = void>(name: string): PluginEventChannel<T, R> => {
        signal.throwIfAborted()
        if (typeof name !== "string" || !name.trim() || name !== name.trim())
          throw Error("事件名不能为空或包含首尾空白")
        const existing = channels.get(name)
        if (existing) return existing
        if (!channels.size) {
          const entry = { ready, names: () => channels.keys() }
          this.registrations.add(entry)
          signal.addEventListener("abort", () => this.registrations.delete(entry), { once: true })
        }
        const channel: PluginEventChannel<T, R> = {
          name,
          on: (fn) => add({ kind: "on", event: name, fn, priority: 0 }),
          handle: (fn, accepts) => add({ kind: "handle", event: name, fn, accepts, priority: 0 }),
          use: (fn, priority = 0) => add({ kind: "use", event: name, fn, priority }),
          emit: (value, options) =>
            this.dispatch(true, owner, name, value, signal, options) as Promise<void>,
          subscribers: () => {
            signal.throwIfAborted()
            const owners = new Set<string>()
            for (const l of this.listeners)
              if (l.event === name && l.kind === "on" && l.ready()) owners.add(l.owner)
            return [...owners]
          },
          emitTo: async (target, value, options) => {
            if (typeof target !== "string" || !target.trim()) throw Error("缺少事件接收方")
            await this.dispatch(true, owner, name, value, signal, options, target)
          },
          request: (value, options) =>
            this.dispatch(false, owner, name, value, signal, options) as Promise<R>,
        }
        channels.set(name, Object.freeze(channel))
        return channel
      },
      list: () => {
        signal.throwIfAborted()
        const names = new Set<string>()
        for (const entry of this.registrations)
          if (entry.ready()) for (const name of entry.names()) names.add(name)
        return [...names].sort()
      },
    }
    return {
      events,
      on: <K extends string>(event: K, fn: (value: Input<K>, meta: Meta) => Maybe<void>) =>
        add({ kind: "on", event, fn, priority: 0 }),
      handle: <K extends string>(event: K, fn: Handler<K>, accepts?: (data: Input<K>) => boolean) =>
        add({ kind: "handle", event, fn, accepts, priority: 0 }),
      use: <K extends string>(event: K, fn: Middleware<K>, priority = 0) =>
        add({ kind: "use", event, fn, priority }),
      setMiddlewarePolicy: (policy: MiddlewarePolicy) => {
        signal.throwIfAborted()
        const permit = compilePolicy(policy)
        if (!configured)
          signal.addEventListener(
            "abort",
            () => {
              if (this.defaults.get(owner) === configured) this.defaults.delete(owner)
            },
            { once: true },
          )
        configured = permit
        this.defaults.set(owner, permit)
      },
      request: <K extends string>(
        event: K,
        data: Input<K>,
        caller?: AbortSignal | DispatchOptions,
      ) => this.dispatch(false, owner, event, data, signal, caller) as Promise<Output<K>>,
      emit: <K extends string>(event: K, data: Input<K>, caller?: AbortSignal | DispatchOptions) =>
        this.dispatch(true, owner, event, data, signal, caller) as Promise<void>,
    }
  }
  private async dispatch(
    broadcast: boolean,
    origin: string,
    event: string,
    data: unknown,
    owner: AbortSignal,
    options?: AbortSignal | DispatchOptions,
    target?: string,
  ) {
    const { signal: caller, middleware: policyOption } = dispatchOptions(options)
    let selected = policyOption
    if (
      modelEvents.has(event) &&
      data &&
      typeof data === "object" &&
      Object.hasOwn(data, "middleware")
    ) {
      const { middleware: policy, ...payload } = data as { middleware?: MiddlewarePolicy }
      if (policy !== undefined && selected !== undefined) throw Error("请只指定一次中间件策略")
      if (policy !== undefined) selected = policy
      data = payload
    }
    const permit = selected === undefined ? this.defaults.get(origin) : compilePolicy(selected)
    const inherited = this.policies.getStore()?.rules ?? []
    const rules = permit && !inherited.includes(permit) ? [...inherited, permit] : inherited
    const signal = AbortSignal.any([
      owner,
      ...(caller ? [caller] : []),
      AbortSignal.timeout(this.timeout),
    ])
    signal.throwIfAborted()
    const id = crypto.randomUUID()
    const entries = [...this.listeners].filter((l) => l.event === event && l.ready())
    const middleware = entries
      .filter(
        (l) =>
          l.kind === "use" && (stages.has(l.fn) || rules.every((accept) => accept(event, l.owner))),
      )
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
        entries
          .filter((l) => l.kind === "on" && (target === undefined || l.owner === target))
          .map((l) => invoke(l, current, value)),
      )
      const failures = results.filter((r) => r.status === "rejected")
      if (failures.length)
        throw new AggregateError(
          failures.map((f) => f.reason),
          event + " broadcast failed",
        )
    }
    if (!rules.length) return run(0, data, signal)
    // Each active child owns its snapshot. Timers started here must not carry policy forever.
    const frame: { rules?: readonly Permit[] } = { rules }
    try {
      return await this.policies.run(frame, run, 0, data, signal)
    } finally {
      delete frame.rules
    }
  }
}
