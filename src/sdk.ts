import type {
  Segment,
  MediaSegment,
  Member,
  Face,
  Sticker,
  CustomSegment,
  SegmentForm,
  ExpandedMessage,
} from "./segments"
export * from "./segments"
import { isMedia, message as richMessage } from "./segments"
/** API v1. */
export type Message = {
  role: "system" | "user" | "assistant"
  content: string
  segments?: Segment[]
  /** Completed exchanges immediately preceding this message, in managed contexts. */
  toolRounds?: ToolRound[]
  /** Only used while resolving platform references, removed before inference. */
  source?: Address
}
export type ChatInput =
  string | readonly Segment[] | ({ text: string; segments?: readonly Segment[] } & Partial<Address>)
/** Pick only the model-facing fields, even when the input is a Received event. */
export function userMessage(input: ChatInput): Message {
  if (typeof input === "string") return { role: "user", content: input }
  if (!input || typeof input !== "object") throw Error("无效的消息输入")
  const event = "text" in input ? input : undefined
  if (event && event.segments === undefined && typeof event.text === "string")
    return { role: "user", content: event.text }
  const { segments, text } = richMessage(event ? event.segments! : (input as readonly Segment[]))
  const result: Message = { role: "user", content: text, segments }
  if (event?.bot && event.channel && segments.some((p) => isMedia(p) && p.ref))
    result.source = { bot: event.bot, channel: event.channel, thread: event.thread }
  return result
}
export type WindowOptions = { maxMessages?: number; maxChars?: number }
export type Generation = Omit<ModelRequest, "messages"> &
  WindowOptions & { system?: string; signal?: AbortSignal }
export interface Conversation {
  history(options?: WindowOptions): Message[]
  append(...messages: Message[]): Promise<void>
  replace(messages: Message[]): Promise<void>
  trim(options: WindowOptions): Promise<void>
  clear(): Promise<void>
  generate(input: ChatInput, options: Generation): Promise<string>
  summarize(options: Generation & { keep?: number }): Promise<void>
}
export interface Memory {
  open(key: string): Conversation
  forMessage(message: Incoming, scope?: "user" | "channel"): Conversation
  window(messages: Message[], options?: WindowOptions): Message[]
}
/** Lists contain the IDs of the plugins registering middleware. An empty allow list blocks all. */
export type MiddlewareFilter = { allow?: readonly string[]; deny?: readonly string[] }
export type MiddlewarePolicy =
  | boolean
  | (MiddlewareFilter & {
      events?: Readonly<Record<string, boolean | MiddlewareFilter>>
    })
export type DispatchOptions = { signal?: AbortSignal; middleware?: MiddlewarePolicy }
export type Selection = { skills?: string[]; tools?: string[]; middleware?: MiddlewarePolicy }
export type Skill = { id: string; description: string }
export type Tool = Skill & { inputSchema: Record<string, unknown> }
export type Registered<T> = T & { owner: string; revision: string }
export type Capabilities = { skills: Registered<Skill>[]; tools: Registered<Tool>[] }
export type ToolResult = { text: string; isError?: boolean; details?: unknown }
export type ToolCall = { id: string; name: string; arguments: Record<string, unknown> }
export type CallResult = ToolResult & { call: ToolCall; toolId?: string }
export type ToolRound = { model: string; text: string; results: CallResult[]; after?: number }
/** A checkpoint between tool batches, never an in-flight tool execution. */
export type AgentCheckpoint = {
  history: ToolRound[]
  pins: { id: string; name: string; revision: string }[]
  maxCalls: number
  state?: unknown
}
/** Provider options for a single model request, also available to round hooks. */
export type ModelOptions = Record<string, unknown> & {
  /** Chat Completions wire format. Use { type: "json_object" } and ask for JSON in the prompt. */
  response_format?: { type: string; [key: string]: unknown }
}
export type ContextConfig = Selection & {
  model: string
  conversation?: string
  messages?: Message[]
  options?: ModelOptions
}
export type ContextOverrides = Partial<Omit<ContextConfig, "messages">>
export type ContextInvocation = ContextOverrides & {
  signal?: AbortSignal
  delta?: (text: string) => void
  /** Receives an independent branch after each completed tool batch, before the next model round. */
  onCheckpoint?: (branch: ModelContext) => Maybe<void>
}
export type ContextSnapshot = ContextConfig & {
  version: 1
  messages: Message[]
  agent?: AgentCheckpoint
}
export interface ModelContext {
  readonly messages: Message[]
  readonly model: string
  history(options?: WindowOptions): Message[]
  system(content: string): this
  user(input: ChatInput): this
  assistant(content: string): this
  append(...messages: Message[]): this
  replace(messages: Message[]): this
  clear(): this
  trim(options: WindowOptions): this
  summarize(options?: ContextInvocation & { keep?: number; system?: string }): Promise<void>
  fork(overrides?: ContextOverrides): ModelContext
  snapshot(): ContextSnapshot
  restore(snapshot: ContextSnapshot): this
  save(name: string): void
  generate(input?: ChatInput, options?: ContextInvocation): Promise<string>
  run(input?: ChatInput, options?: ContextInvocation): Promise<string>
}
export interface ContextManager {
  create(config: ContextConfig): ModelContext
  restore(snapshot: ContextSnapshot): ModelContext
  load(name: string): ModelContext | undefined
  list(): string[]
  delete(name: string): void
}
export type StepRequest = ModelRequest & {
  definitions: (Tool & { name: string })[]
  previous?: { state: unknown; results: CallResult[] }
  /** Portable exchanges, including the last completed round, without provider-private state. */
  history?: ToolRound[]
}
export type StepResult = { text: string; calls: ToolCall[]; state?: unknown }
export type RoundDraft = {
  readonly origin: string
  readonly round: number
  readonly results: readonly CallResult[]
  model: string
  readonly conversation?: string
  messages: Message[]
  skills: string[]
  tools: string[]
  options: ModelOptions
}
export type ContextDraft = RoundDraft & {
  system(content: string): void
  /** Isolated branch owned by this hook's plugin. Middleware defaults to false. */
  fork(overrides?: ContextOverrides): ModelContext
}
export type SelectionPatch = string[] | { add?: string[]; remove?: string[] }
export type ContextPatch = {
  messages?: Message[]
  model?: string
  options?: ModelOptions
  skills?: SelectionPatch
  tools?: SelectionPatch
}
export type ContextTransform = (
  draft: ContextDraft,
  meta: Meta,
) => Maybe<void | Message[] | ContextPatch>
export type ModelRequest = Selection & {
  conversation?: string
  model: string
  messages: Message[]
  options?: ModelOptions
  delta?: (text: string) => void
}
export type Address = { bot: string; channel: string; thread?: string }
export type BotContact = Omit<Address, "bot"> & { name: string; kind?: "group" | "private" }
export type BotStatus = {
  online?: boolean
  name?: string
  detail?: string
  contacts: boolean
  segments?: Segment["type"][]
  faces?: Face[]
  stickers?: Sticker[]
  members?: boolean
  standalone?: Segment["type"][]
  forms?: SegmentForm[]
  mediaOptions?: Partial<Record<MediaSegment["type"], Record<string, string>>>
}
export type BotOptions = {
  status?: () => Omit<BotStatus, "contacts">
  contacts?: (signal: AbortSignal) => Maybe<BotContact[]>
  members?: (address: Address, signal: AbortSignal) => Maybe<Member[]>
  /** Resolve a platform reference to media data. Stickers require an image source. */
  media?: (part: MediaSegment, address: Address, signal: AbortSignal) => Maybe<string>
  expand?: (part: CustomSegment, address: Address, signal: AbortSignal) => Maybe<ExpandedMessage[]>
}
export type BotSender = (message: Outgoing, meta: Meta) => Maybe<void | { id: string }>
export type Incoming = Address & {
  id: string
  author: string
  authorName?: string
  channelName?: string
  quote?: string
  text: string
  segments?: Segment[]
  raw?: unknown
}
export type Outgoing = Address & { text: string; quote?: string; segments?: Segment[] }
export type Received = Incoming & {
  reply(content: string | readonly Segment[], options?: { quote?: boolean }): Promise<void>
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
  "settings.changed": [
    Readonly<{ id: string; operation: "update" | "reset"; revision: string }>,
    void,
  ]
  "app.ready": [Readonly<{ running: readonly string[] }>, void]
  /** Also emitted before a host update restarts the executable. Persist volatile state here. */
  "app.stopping": [Readonly<{ running: readonly string[] }>, void]
  "bot.message": [Received, void]
  "bot.send": [Outgoing, void]
  "bot.sent": [Outgoing & { id?: string }, void]
  "bot.status": [{ bot: string }, BotStatus]
  "bot.contacts": [{ bot: string }, BotContact[]]
  "bot.members": [Address, Member[]]
  "bot.expand": [Address & { part: CustomSegment }, ExpandedMessage[]]
  "bot.media": [Address & { part: MediaSegment }, string]
  "model.generate": [ModelRequest, string]
  "agent.run": [
    ModelRequest | (Omit<ModelRequest, "messages"> & { input: ChatInput; messages?: Message[] }),
    string,
  ]
  "model.step": [StepRequest, StepResult]
  "model.prepare": [RoundDraft, RoundDraft]
  "context.prepare": [RoundDraft, Message[]]
  "skill.read": [{ id: string }, string]
  "tool.call": [
    { id: string; arguments: Record<string, unknown>; revision?: string; callId?: string },
    ToolResult,
  ]
  "tool.started": [{ id: string; callId: string }, void]
  "tool.finished": [{ id: string; callId: string; isError: boolean }, void]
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
/** A named Bus endpoint bound to the registering plugin's lifetime and identity. */
export interface PluginEventChannel<T, R = void> {
  readonly name: string
  on(fn: (value: T, meta: Meta) => Maybe<void>): void
  emit(value: T, options?: AbortSignal | DispatchOptions): Promise<void>
  /** Ready owners with at least one on() listener for this event. */
  subscribers(): string[]
  /** Only restrict the final on() listeners. Middleware still wraps the dispatch. */
  emitTo(plugin: string, value: T, options?: AbortSignal | DispatchOptions): Promise<void>
  handle(fn: (value: T, meta: Meta) => Maybe<R>, accepts?: (value: T) => boolean): void
  request(value: T, options?: AbortSignal | DispatchOptions): Promise<R>
  use(
    fn: (value: T, next: (replacement?: T) => Promise<R>, meta: Meta) => Maybe<R>,
    priority?: number,
  ): void
}
export interface EventRegistry {
  /** Types are local declarations. Participants agree on the payload and result by name. */
  register<T = unknown, R = void>(name: string): PluginEventChannel<T, R>
  /** Names explicitly registered by ready plugins on this Runtime. */
  list(): string[]
}
export type Field = {
  label: string
  description?: string
  secret?: boolean
  required?: boolean
  type?: "text" | "textarea" | "number" | "boolean" | "select" | "object" | "array"
  properties?: Settings
  items?: Field
  when?: { key: string; equals: string | number | boolean }
  bind?: readonly string[]
  placeholder?: string
  presets?: Readonly<Record<string, Values>>
  suggestions?: string
  discover?: { action: string; depends: readonly string[] }
  default?: string | number | boolean
  min?: number
  max?: number
  options?: readonly string[]
}
export type Settings = Record<string, Field>
export function defineSettings<const S extends Settings>(fields: S): S {
  return fields
}
export type InferSettings<S extends Settings> = SettingValues<S>
export type SettingData = string | number | boolean | SettingData[] | { [key: string]: SettingData }
export type Values = Record<string, SettingData>
export type FieldValue<F extends Field> = F extends {
  type: "select"
  options: readonly (infer V extends string)[]
}
  ? V
  : F extends { type: "array"; items: infer I extends Field }
    ? FieldValue<I>[]
    : F extends { type: "object"; properties: infer P extends Settings }
      ? SettingValues<P>
      : F extends { type: "boolean" }
        ? boolean
        : F extends { type: "number" }
          ? number
          : string
export type SettingValues<S extends Settings> = { readonly [K in keyof S]: FieldValue<S[K]> }
export type Manifest = {
  api: 1
  id: string
  name: string
  version: string
  description: string
  /** Optional image in files, e.g. "assets/icon.svg". */
  icon?: string
  /** Relative paths to lowercase SHA-256 digests. Bundles have one entry: plugin.cjs or legacy plugin.js (ESM). */
  files: Record<string, string>
  settings?: Settings
  modelProvider?: "single" | "multi"
}
export function pluginEntry(manifest: Manifest) {
  return Object.hasOwn(manifest.files, "plugin.cjs") ? "plugin.cjs" : "plugin.js"
}
/** Also check persisted manifests installed before icon validation was introduced. */
export function pluginIcon({ icon, files }: Manifest) {
  if (
    typeof icon === "string" &&
    /^assets\/(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.(?:svg|png|jpe?g|webp|gif)$/i.test(icon) &&
    Object.hasOwn(files, icon)
  )
    return icon
}
export type Extension = {
  position?: "before" | "after"
  id: string
  title: string
  slot: "page" | "chat.header" | "chat.composer" | "chat.message" | "settings"
}
export type ScheduledJob = { id: string; name: string; at: number }
export type TimerCallback = (signal: AbortSignal) => Maybe<void>
export type JobHandler = (payload: unknown, signal: AbortSignal) => Maybe<void>
export interface Scheduler {
  after(delayMs: number, fn: TimerCallback): () => boolean
  at(when: Date | number, fn: TimerCallback): () => boolean
  register(name: string, fn: JobHandler): void
  schedule(name: string, when: Date | number, payload?: unknown): string
  list(): ScheduledJob[]
  cancel(id: string): boolean
}
export type SettingsSnapshot = {
  id: string
  name: string
  schema: Settings
  values: Values
  revision: string
}
export interface SettingsManager {
  list(): SettingsSnapshot[]
  get(id: string): SettingsSnapshot
  update(id: string, changes: Values, revision?: string): Promise<void>
  reset(id: string, revision?: string): Promise<void>
}
export type Thread = { id: string; title: string; updated: number }
export type Turn = Message & {
  id: string
  model: string
  status: "complete" | "pending" | "stopped" | "error"
  created: number
}
export type ChatOptions = Selection & {
  conversation?: string
  model?: string
  signal?: AbortSignal
  started?: () => void
  delta?: (text: string) => void
}
export type Reply = { conversation: string; turn: Turn }
export interface ChatManager {
  list(): Thread[]
  history(id: string): Turn[]
  rename(id: string, title: string): void
  delete(id: string): void
  stop(id: string): void
  send(input: ChatInput, options?: ChatOptions): Promise<Reply>
  retry(id: string, options?: ChatOptions): Promise<Reply>
}
type AsyncMethods<S> = {
  [K in keyof S]: S[K] extends (...args: infer A) => infer R
    ? (...args: A) => Promise<Awaited<R>>
    : never
}
export type Snapshot = {
  plugins: PluginInfo[]
  models: string[]
  threads: Thread[]
  preferences: Omit<InferSettings<typeof import("./settings").appSchema>, "proxy">
}
export const logLevels = ["debug", "info", "warn", "error"] as const
export type LogLevel = (typeof logLevels)[number]
export type Logger = { readonly [K in LogLevel]: (message: string) => void }
export type LogEntry = {
  time: number
  level: LogLevel
  source: string
  message: string
}
/** webui/logs accepts { limit?: number } (1–1000). Only the active file, newest first. */
export type HostLogs = {
  entries: LogEntry[]
  settings: InferSettings<typeof import("./settings").appSchema>["logging"]
  failure?: string
}
/** webui/monitor via Client.call. CPU and memory are host percentages, sizes are bytes. */
export type HostMonitor = {
  version: string
  runtime: string
  platform: string
  uptime: number // seconds
  cores: number
  total: number
  rss: number
  heap: number
  samples: { time: number; cpu: number | null; memory: number }[]
}
/** Built-in webui actions via Client.call. Only the standalone WebUI host can install updates. */
export type HostUpdate = {
  current: string
  phase: "idle" | "downloading" | "restarting" | "failed"
  error?: string
  release?: { version: string; digest: string; size: number; tag: string }
}
/** The same asynchronous contract is available in-process and over a transport. */
export interface Client {
  watchPlugins(onChange: () => void, signal: AbortSignal): Promise<void>
  capabilities(): Promise<Capabilities>
  state(): Promise<Snapshot>
  models(): Promise<string[]>
  readonly plugins: AsyncMethods<PluginManager>
  readonly settings: AsyncMethods<SettingsManager>
  readonly chat: AsyncMethods<ChatManager>
  call<T = unknown>(plugin: string, action: string, payload?: unknown): Promise<T>
}
export type WebMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS"
/** request.signal tracks the transport. The client and signal also stop on plugin unload. */
export type WebHandler = (request: Request, client: Client, signal: AbortSignal) => Maybe<Response>
export interface Context {
  /** Scoped to this plugin instance. Never include credentials or private message content. */
  readonly log: Logger
  readonly events: EventRegistry
  readonly client: Client
  /** Server-side HTTP requests using this runtime's current proxy. Pass the caller's signal. */
  readonly fetch: typeof globalThis.fetch
  /** Current proxy URL including credentials, or undefined for direct access. Never log or expose it. */
  readonly proxyUrl: string | undefined
  readonly chat: ChatManager
  call<T = unknown>(plugin: string, action: string, payload?: unknown): Promise<T>
  readonly scheduler: Scheduler
  readonly settings: SettingsManager & {
    register<const S extends Settings>(
      schema: S,
      validate?: (values: SettingValues<S>) => void,
    ): SettingValues<S>
  }
  readonly values: Readonly<Values>
  readonly memory: Memory
  readonly contexts: ContextManager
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
  /** Default for outbound events in this plugin instance. Nested calls cannot relax inherited limits. */
  setMiddlewarePolicy(policy: MiddlewarePolicy): void
  emit<K extends string>(
    event: K,
    data: Input<K>,
    options?: AbortSignal | DispatchOptions,
  ): Promise<void>
  request<K extends string>(
    event: K,
    data: Input<K>,
    options?: AbortSignal | DispatchOptions,
  ): Promise<Output<K>>
  models(): string[]
  provider(
    name: string,
    models: string[],
    generate: Handler<"model.generate">,
    step?: Handler<"model.step">,
  ): void
  tool(
    tool: Tool,
    execute: (args: Record<string, unknown>, meta: Meta & { callId: string }) => Maybe<ToolResult>,
  ): void
  skill(skill: Skill, read: (signal: AbortSignal) => Maybe<string>): void
  /** Every model round, before Skill instructions are loaded. */
  beforeModel(transform: ContextTransform, priority?: number): void
  /** Every model round, after Skill injection. Message-array returns remain supported. */
  context(transform: ContextTransform, priority?: number): void
  bot(
    id: string,
    send: BotSender,
    options?: BotOptions,
  ): (message: Omit<Incoming, "bot">) => Promise<void>
  ui(extension: Extension): void
  route(method: WebMethod, path: string, handler: WebHandler): void
  action(name: string, fn: (body: unknown, signal: AbortSignal) => Maybe<unknown>): void
  /** Runs in reverse registration order before the host removes the CJS entry from its cache and parent. */
  dispose(fn: () => Maybe<void>): void
}
export type PluginInfo = {
  development?: { authorized: boolean; updatedAt?: number }
  manifest: Manifest
  source?: string
  enabled: boolean
  running: boolean
  error?: string
  revision?: string
  settingsRevision: string
  values: Values
  configured: string[]
  extensions: Extension[]
  providers: string[]
  bots: string[]
}
export type DevelopmentKey = { id: string; token: string }
export type DevelopmentBuild = { manifest: Manifest; files: Record<string, Uint8Array> }
export type SyncResult = { id: string; digest: string; running: boolean }
export type MarketListing = {
  id: string
  source: string
  name: string
  description: string
  tags: string[]
}
export type MarketEntry = MarketListing & {
  status: "available" | "installed" | "update" | "newer" | "conflict" | "unavailable"
  installedVersion?: string
  latest?: { version: string; digest: string }
  error?: string
}
export type Marketplace = {
  entries: MarketEntry[]
  index: "github" | "cached" | "bundled"
  checkedAt: number
}
export interface PluginManager {
  marketplace(options?: { query?: string; refresh?: boolean }): Promise<Marketplace>
  develop(name: string): Promise<DevelopmentKey>
  rotateToken(id: string): Promise<DevelopmentKey>
  revokeToken(id: string): Promise<void>
  push(token: string, build: DevelopmentBuild): Promise<SyncResult>
  list(): PluginInfo[]
  preview(url: string): Promise<{ manifest: Manifest; digest: string }>
  install(url: string, digest?: string): Promise<void>
  update(id: string, url?: string, digest?: string): Promise<void>
  enable(id: string): Promise<void>
  disable(id: string): Promise<void>
  reload(id: string): Promise<void>
  configure(id: string, values: Values): Promise<void>
  uninstall(id: string): Promise<void>
}
export interface Plugin {
  /** Runs in the NanoJS host. Use the SDK and Web APIs for portable plugins. */
  setup?(ctx: Context): Maybe<void>
  mount?(root: HTMLElement, extension: Extension, api: BrowserAPI): void | (() => void)
}
export interface BrowserAPI {
  readonly client: Client
  settings?: { get(key: string): SettingData; set(key: string, value: SettingData): void }
  asset(path: string): string
  call<T>(action: string, payload?: unknown): Promise<T>
  conversation?: string
  message?: Message
  insert(text: string): void
}
