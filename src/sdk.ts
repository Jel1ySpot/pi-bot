/** API v1. Use type-only imports so your plugin ships as one ESM bundle. */
export type Message = { role: "system" | "user" | "assistant"; content: string }
export type WindowOptions = { maxMessages?: number; maxChars?: number }
export type Generation = Omit<ModelRequest, "messages"> &
  WindowOptions & { system?: string; signal?: AbortSignal }
export interface Conversation {
  history(options?: WindowOptions): Message[]
  append(...messages: Message[]): Promise<void>
  replace(messages: Message[]): Promise<void>
  trim(options: WindowOptions): Promise<void>
  clear(): Promise<void>
  generate(text: string, options: Generation): Promise<string>
  summarize(options: Generation & { keep?: number }): Promise<void>
}
export interface Memory {
  open(key: string): Conversation
  forMessage(message: Incoming, scope?: "user" | "channel"): Conversation
  window(messages: Message[], options?: WindowOptions): Message[]
}
export type ModelRequest = {
  model: string
  messages: Message[]
  options?: Record<string, unknown>
  delta?: (text: string) => void
}
export type Address = { bot: string; channel: string; thread?: string }
export type Incoming = Address & {
  id: string
  author: string
  text: string
  raw?: unknown
}
export type Outgoing = Address & { text: string; quote?: string }
export type Received = Incoming & {
  reply(text: string, options?: { quote?: boolean }): Promise<void>
}
export type LifecycleReason =
  | "boot"
  | "install"
  | "update"
  | "configure"
  | "enable"
  | "disable"
  | "reload"
  | "uninstall"
  | "rollback"
  | "shutdown"
export type PluginEvent =
  | "plugin.installed"
  | "plugin.starting"
  | "plugin.started"
  | "plugin.stopping"
  | "plugin.stopped"
  | "plugin.updated"
  | "plugin.configured"
  | "plugin.reloaded"
  | "plugin.uninstalled"
  | "plugin.failed"
export type LifecycleInfo = Readonly<{ id: string; version: string; reason: LifecycleReason }>
type PluginEvents = Record<PluginEvent, [LifecycleInfo, void]>
export interface Events extends PluginEvents {
  "app.ready": [Readonly<{ running: readonly string[] }>, void]
  "app.stopping": [Readonly<{ running: readonly string[] }>, void]
  "bot.message": [Received, void]
  "bot.send": [Outgoing, void]
  "model.generate": [ModelRequest, string]
  "chat.send": [ModelRequest & { conversation: string }, string]
}
export type Input<K extends string> = K extends keyof Events ? Events[K][0] : unknown
export type Output<K extends string> = K extends keyof Events ? Events[K][1] : unknown
export type Meta = { signal: AbortSignal; origin: string; id: string }
export type Maybe<T> = T | Promise<T>
export type Handler<K extends string> = (value: Input<K>, meta: Meta) => Maybe<Output<K>>
export type Middleware<K extends string> = (
  value: Input<K>,
  next: (replacement?: Input<K>) => Promise<Output<K>>,
  meta: Meta,
) => Maybe<Output<K>>
export type Field = { label: string; secret?: boolean; default?: string; required?: boolean }
export type Settings = Record<string, Field>
export type Manifest = {
  api: 1
  id: string
  name: string
  version: string
  description: string
  /** relative paths mapped to lowercase SHA-256 digests, including plugin.js */
  files: Record<string, string>
  settings?: Settings
}
export type Extension = {
  id: string
  title: string
  slot: "page" | "chat.header" | "chat.composer" | "chat.message"
}
export interface Context {
  readonly memory: Memory
  readonly plugins: PluginManager
  readonly id: string
  readonly signal: AbortSignal
  readonly config: Readonly<Record<string, string>>
  readonly dataPath: string
  get<T>(key: string): T | undefined
  set(key: string, value: unknown): void
  on<K extends string>(event: K, fn: (data: Input<K>, meta: Meta) => Maybe<void>): void
  handle<K extends string>(event: K, fn: Handler<K>, accepts?: (data: Input<K>) => boolean): void
  use<K extends string>(event: K, fn: Middleware<K>, priority?: number): void
  emit<K extends string>(event: K, data: Input<K>, signal?: AbortSignal): Promise<void>
  request<K extends string>(event: K, data: Input<K>, signal?: AbortSignal): Promise<Output<K>>
  models(): string[]
  provider(name: string, models: string[], generate: Handler<"model.generate">): void
  bot(id: string, send: Handler<"bot.send">): (message: Omit<Incoming, "bot">) => Promise<void>
  ui(extension: Extension): void
  action(name: string, fn: (body: unknown, signal: AbortSignal) => Maybe<unknown>): void
  dispose(fn: () => Maybe<void>): void
}
export type PluginInfo = {
  manifest: Manifest
  source?: string
  enabled: boolean
  running: boolean
  error?: string
  revision?: string
  values: Record<string, string>
  configured: string[]
  extensions: Extension[]
  providers: string[]
  bots: string[]
}
export interface PluginManager {
  list(): PluginInfo[]
  preview(url: string): Promise<{ manifest: Manifest; digest: string }>
  install(url: string, digest?: string): Promise<void>
  update(id: string, url?: string, digest?: string): Promise<void>
  enable(id: string): Promise<void>
  disable(id: string): Promise<void>
  reload(id: string): Promise<void>
  configure(id: string, values: Record<string, string>): Promise<void>
  uninstall(id: string): Promise<void>
}
export interface Plugin {
  setup?(ctx: Context): Maybe<void>
  mount?(root: HTMLElement, extension: Extension, api: BrowserAPI): void | (() => void)
}
export interface BrowserAPI {
  asset(path: string): string
  call<T>(action: string, payload?: unknown): Promise<T>
  conversation?: string
  message?: Message
  insert(text: string): void
}
