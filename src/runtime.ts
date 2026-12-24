import { file as assetFile } from "./platform"
import { setTimeout as sleep } from "node:timers/promises"
import { localClient } from "./client"
import { Catalog } from "./marketplace"
import { message as rich, mediaSource } from "./segments"
import { extensions } from "./capabilities"
import { contextPipeline } from "./rounds"
import { continuation, type ControlledRequest } from "./checkpoint"
import type { Settings, Values, SettingsManager, WebHandler, Logger } from "./sdk"
import { appSchema, secretValues } from "./settings"
import { Logs } from "./logs"
import { createProxy } from "./proxy"
import { validateSettings, parseSettings, publicValues, configure, migrateValues } from "./settings"
import { pluginEntry, pluginIcon } from "./sdk"
import type { Context, Extension, PluginManager, PluginInfo, Manifest, Plugin, Maybe } from "./sdk"
import type { LifecycleReason, PluginEvent } from "./sdk"
import { Bus, untilAbort } from "./bus"
import { createMemory } from "./memory"
import { createContexts } from "./contexts"
import { PluginScheduler } from "./scheduler"
import { Chat } from "./chat"
import { Packages, identifier, check, sha, validate, download } from "./packages"
import { randomBytes, timingSafeEqual } from "node:crypto"
import { Database } from "./sqlite"
import { join, resolve } from "node:path"
import { mkdirSync } from "node:fs"
import { readFile, rm } from "node:fs/promises"
import { pathToFileURL } from "node:url"
import { createRequire } from "node:module"

const requirePlugin = createRequire(import.meta.url)

type Definition = {
  development?: { hash?: string; updatedAt?: number; name?: string }
  dynamic?: Settings
  manifest: Manifest
  source?: string
  digest?: string
  enabled: boolean
  config: Values
  salt?: string
}
type Action = Parameters<Context["action"]>[1]
class Scope {
  constructor(readonly log: Logger) {}
  capabilities: import("./sdk").Capabilities = { tools: [], skills: [] }
  scheduler?: PluginScheduler
  stop = new AbortController()
  actions = new Map<string, Action>()
  routes = new Map<string, WebHandler>()
  extensions: Extension[] = []
  providers = new Map<string, string[]>()
  bots = new Set<string>()
  cleanup: (() => Maybe<void>)[] = []
  revision = crypto.randomUUID()
  ready = false
  async close() {
    this.stop.abort()
    for (const fn of this.cleanup.reverse()) {
      try {
        await untilAbort(Promise.resolve(fn()), AbortSignal.timeout(5000))
      } catch {
        this.log.error("插件清理失败")
      }
    }
  }
}
export type Builtin = { previousId?: string; manifest: Manifest; plugin: Plugin; enabled: boolean }
export class Runtime {
  readonly logs: Logs
  readonly log: Logger
  readonly chat: Chat
  readonly bus = new Bus()
  readonly db: Database
  readonly packages: Packages
  private catalog: Catalog
  private definitions = new Map<string, Definition>()
  private live = new Map<string, Scope>()
  private errors = new Map<string, string>()
  private builtins = new Map<string, Plugin>()
  private busy = new Set<string>()
  private watchers = new Set<() => void>()
  private shutdown = new AbortController()
  readonly root: string
  private closing = false
  private started = false
  private preferences: Values = {}
  private appRevision = "initial"
  private proxy: ReturnType<typeof createProxy>
  get preferencesView() {
    const { proxy, ...preferences } = parseSettings(appSchema, this.preferences)
    return preferences
  }
  private lifecycle = this.bus.scope("$runtime", new AbortController().signal)
  private async notify(event: PluginEvent, def: Definition, reason: LifecycleReason) {
    const { id, version } = def.manifest
    const level =
      event === "plugin.failed"
        ? "error"
        : event === "plugin.starting" || event === "plugin.stopping"
          ? "debug"
          : "info"
    this.logs.logger(id)[level](event + " · " + version + " · " + reason)
    try {
      await this.lifecycle.emit(
        event,
        Object.freeze({ id, version, reason }),
        AbortSignal.timeout(5000),
      )
    } catch {
      this.logs.logger(id).warn("生命周期监听器失败 · " + event)
    }
    if (event === "plugin.started" && this.started) this.live.get(id)?.scheduler?.start()
  }
  private async appEvent(event: "app.ready" | "app.stopping") {
    const running = Object.freeze([...this.live.keys()])
    this.log.info(
      event === "app.ready" ? "宿主已就绪，" + running.length + " 个插件正在运行" : "宿主正在停止",
    )
    try {
      await this.lifecycle.emit(event, Object.freeze({ running }), AbortSignal.timeout(5000))
    } catch {
      this.log.warn("生命周期监听器失败 · " + event)
    }
  }
  constructor(
    path: string,
    builtins: Builtin[] = [],
    packages?: Packages,
    redact?: (message: string) => string,
  ) {
    contextPipeline(this.bus, () => this.capabilities().tools)
    this.root = resolve(path)
    mkdirSync(this.root, { recursive: true, mode: 0o700 })
    this.packages =
      packages ??
      new Packages(join(this.root, "packages"), (url, limit, signal) =>
        download(url, limit, signal, this.proxy?.fetch),
      )
    this.catalog = new Catalog(this.packages, this.shutdown.signal)
    this.db = new Database(join(this.root, "pi.sqlite"))
    this.db.exec(`PRAGMA locking_mode=EXCLUSIVE; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=1000;
   CREATE TABLE IF NOT EXISTS plugins(id TEXT PRIMARY KEY, definition TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS scheduled(owner TEXT,id TEXT,name TEXT,at INTEGER,payload TEXT,PRIMARY KEY(owner,id));
   CREATE TABLE IF NOT EXISTS kv(owner TEXT,key TEXT,value TEXT,PRIMARY KEY(owner,key));`)
    this.logs = new Logs(join(this.root, "logs"), redact)
    this.log = this.logs.logger("$runtime")
    this.chat = new Chat(this)
    const prefs = this.db
      .query<{ value: string }, []>("SELECT value FROM kv WHERE owner='$app' AND key='settings'")
      .get()
    if (prefs) {
      const saved = JSON.parse(prefs.value)
      this.preferences = saved.values
      this.appRevision = saved.revision
    }
    const parsed = parseSettings(appSchema, this.preferences)
    this.proxy = createProxy(parsed.proxy)
    this.logs.configure(parsed.logging, [parsed.proxy.password, this.proxy?.url ?? ""])
    for (const row of this.db
      .query<{ definition: string }, []>("SELECT definition FROM plugins")
      .all()) {
      const def: Definition = JSON.parse(row.definition)
      if (def.source || def.development) this.definitions.set(def.manifest.id, def)
    }
    for (const { manifest, plugin, enabled, previousId } of builtins) {
      check(!this.definitions.has(manifest.id), "内置插件 ID 与现有插件冲突：" + manifest.id)
      if (previousId) {
        const legacy = this.db
          .query<{ definition: string }, [string]>("SELECT definition FROM plugins WHERE id=?")
          .get(previousId)
        if (legacy) {
          const old: Definition = JSON.parse(legacy.definition)
          if (!old.source && !old.development) {
            const migrated: Definition = {
              manifest,
              enabled: old.enabled,
              config: old.config,
              salt: crypto.randomUUID(),
            }
            this.db.run("UPDATE OR IGNORE plugins SET id=?,definition=? WHERE id=?", [
              manifest.id,
              JSON.stringify(migrated),
              previousId,
            ])
          }
        }
      }
      const row = this.db
        .query<{ definition: string }, [string]>("SELECT definition FROM plugins WHERE id=?")
        .get(manifest.id)
      const saved = row ? JSON.parse(row.definition) : null
      this.builtins.set(manifest.id, plugin)
      this.definitions.set(manifest.id, {
        manifest,
        enabled: saved?.enabled ?? enabled,
        dynamic: saved?.dynamic,
        salt: saved?.salt,
        config: saved?.config ?? {},
      })
    }
  }
  async start() {
    for (const [id, def] of [...this.definitions])
      if (def.enabled && !this.live.has(id) && this.definitions.get(id) === def) {
        try {
          await this.lock(id, async () => {
            await this.load(def, "boot")
            await this.notify("plugin.started", def, "boot")
          })
        } catch (e) {
          this.errors.set(id, String(e))
        }
      }
    await this.appEvent("app.ready")
    this.started = true
    for (const s of this.live.values()) s.scheduler?.start()
  }
  async close() {
    this.closing = true
    this.shutdown.abort()
    while (this.busy.size) await sleep(10)
    await this.appEvent("app.stopping")
    await this.chat.close()
    for (const id of [...this.live.keys()].reverse()) await this.stop(id, "shutdown")
    this.logs.close()
    this.db.close()
  }
  models = () =>
    [...this.live.values()]
      .filter((s) => s.ready)
      .flatMap((s) => [...s.providers].flatMap(([p, ms]) => ms.map((m) => p + "/" + m)))
  private capabilities = () => {
    const active = [...this.live.values()].filter((s) => s.ready)
    return structuredClone({
      skills: active.flatMap((s) => s.capabilities.skills),
      tools: active.flatMap((s) => s.capabilities.tools),
    })
  }
  client(origin: string, signal: AbortSignal) {
    return localClient(
      {
        watchPlugins: (notify, signal) =>
          new Promise<void>((resolve, reject) => {
            if (signal.aborted || this.closing) return resolve()
            signal = AbortSignal.any([signal, this.shutdown.signal])
            const listener = () => {
              try {
                notify()
              } catch (e) {
                this.watchers.delete(listener)
                reject(e)
              }
            }
            this.watchers.add(listener)
            signal.addEventListener(
              "abort",
              () => {
                this.watchers.delete(listener)
                resolve()
              },
              { once: true },
            )
            listener()
          }),
        capabilities: this.capabilities,
        plugins: this.plugins,
        settings: this.settings,
        models: this.models,
        chat: this.chat.scope(origin, signal),
        preferences: () => this.preferencesView,
        call: <T>(plugin: string, name: string, payload?: unknown) =>
          this.action(plugin, name, payload, signal) as Promise<T>,
      },
      signal,
    )
  }
  webRoute(method: string, path: string) {
    for (const [id, scope] of this.live) {
      const handler = scope.routes.get(method + " " + path)
      if (scope.ready && handler && !this.closing) return { handler, signal: scope.stop.signal, id }
    }
  }
  private context(def: Definition, scope: Scope): Context {
    const id = def.manifest.id,
      signal = scope.stop.signal
    const events = this.bus.scope(id, signal, () => scope.ready)
    scope.scheduler = new PluginScheduler(this.db, id, signal, scope.log)
    const dataPath = join(this.root, "storage", id)
    mkdirSync(dataPath, { recursive: true })
    const dynamic: Settings = {}
    const previous = def.dynamic
    def.dynamic = dynamic
    const values = parseSettings(def.manifest.settings ?? {}, def.config)
    const secrets = secretValues(def.manifest.settings ?? {}, values)
    const config = Object.fromEntries(
      Object.entries(values).map(([key, v]) => [
        key,
        typeof v === "string" ? v : JSON.stringify(v),
      ]),
    )
    const client = this.client(id, signal)
    const contexts = createContexts(this.db, id, signal, events.request)
    const runtime = this
    return {
      ...events,
      log: this.logs.logger(id, signal, secrets),
      ...extensions(events, id, scope.revision, scope.capabilities, contexts),
      contexts,
      client,
      get fetch() {
        return runtime.proxy?.fetch ?? globalThis.fetch
      },
      get proxyUrl() {
        return runtime.proxy?.url
      },
      chat: this.chat.scope(id, signal),
      call: client.call,
      scheduler: scope.scheduler,
      values,
      settings: {
        ...this.settings,
        register(schema, validate) {
          signal.throwIfAborted()
          check(!scope.ready, "请在 setup 中注册设置")
          validateSettings(schema)
          for (const key of Object.keys(schema))
            check(
              !Object.hasOwn(def.manifest.settings ?? {}, key) && !Object.hasOwn(dynamic, key),
              "设置字段重复：" + key,
            )
          if (previous) {
            const migrated = migrateValues(previous, schema, def.config)
            def.config = { ...def.config, ...migrated }
          }
          Object.assign(dynamic, structuredClone(schema))
          const result = parseSettings(schema, def.config)
          secrets.push(...secretValues(schema, result))
          validate?.(result)
          return result
        },
      },
      memory: createMemory(this.db, id, signal, events.request),
      id,
      signal,
      dataPath,
      config: Object.freeze(config),
      models: this.models,
      plugins: this.plugins,
      get: <T>(key: string) => {
        const row = this.db
          .query<{ value: string }, [string, string]>(
            "SELECT value FROM kv WHERE owner=? AND key=?",
          )
          .get(id, key)
        return row ? (JSON.parse(row.value) as T) : undefined
      },
      set: (key, value) => {
        signal.throwIfAborted()
        this.db.run("INSERT OR REPLACE INTO kv VALUES(?,?,?)", [id, key, JSON.stringify(value)])
      },
      dispose: (fn) => {
        signal.throwIfAborted()
        scope.cleanup.push(fn)
      },
      ui: (extension) => {
        check(
          identifier.test(extension.id) && !scope.extensions.some((e) => e.id === extension.id),
          "无效或重复的组件 ID",
        )
        scope.extensions.push(extension)
      },
      route: (method, path, handler) => {
        signal.throwIfAborted()
        check(!scope.ready, "请在 setup 中注册路由")
        check(
          /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(method) &&
            typeof handler === "function" &&
            typeof path === "string" &&
            /^\/[\w-]+(?:\/[\w-][\w.-]*)*$/.test(path) &&
            !/^\/(api|auth|npm|plugin)(\/|$)/.test(path) &&
            (path !== "/mcp" || id === "mcp-server"),
          "无效或保留的 Web 路由",
        )
        const key = method + " " + path
        check(![...this.live.values()].some((s) => s.routes.has(key)), "Web 路由重复：" + key)
        scope.routes.set(key, handler)
      },
      action: (name, fn) => {
        check(identifier.test(name) && !scope.actions.has(name), "无效或重复的操作")
        scope.actions.set(name, fn)
      },
      provider: (name, models, generate, step) => {
        check(
          identifier.test(name) && ![...this.live.values()].some((s) => s.providers.has(name)),
          "无效或重复的 provider",
        )
        const names = [...new Set(models)]
        check(
          names.length && names.every((m) => m.length > 0 && m.length <= 200 && !/\s/.test(m)),
          "模型名无效",
        )
        scope.providers.set(name, names)
        const accepts = (r: { model: string }) =>
          scope.ready &&
          r.model.startsWith(name + "/") &&
          names.includes(r.model.slice(name.length + 1))
        events.handle(
          "model.generate",
          (req, meta) => {
            check(
              !req.tools?.length && !(req as ControlledRequest)[continuation]?.resume,
              "请先启用 Agent 工具执行插件",
            )
            return generate(req, meta)
          },
          accepts,
        )
        if (step) events.handle("model.step", step, accepts)
      },
      bot: (bot, send, options) => {
        check(
          identifier.test(bot) && ![...this.live.values()].some((s) => s.bots.has(bot)),
          "无效或重复的 bot ID",
        )
        scope.bots.add(bot)
        const accepts = (v: { bot: string }) => v.bot === bot
        events.handle(
          "bot.status",
          () => ({
            ...options?.status?.(),
            contacts: !!options?.contacts,
            ...(options?.members ? { members: true } : {}),
          }),
          accepts,
        )
        events.handle("bot.contacts", (_, meta) => options?.contacts?.(meta.signal) ?? [], accepts)
        events.handle(
          "bot.expand",
          ({ part, ...address }, meta) => {
            check(options?.expand && part.expandable, "无法展开此消息")
            return options.expand(part, address, meta.signal)
          },
          accepts,
        )
        events.handle(
          "bot.members",
          (address, meta) => options?.members?.(address, meta.signal) ?? [],
          accepts,
        )
        events.handle(
          "bot.media",
          async ({ part, ...address }, meta) => {
            const src =
              options?.media && part.ref
                ? await options.media(part, address, meta.signal)
                : part.src
            return mediaSource(src, part.type)
          },
          accepts,
        )
        events.handle(
          "bot.send",
          async (message, meta) => {
            if (message.segments) message = { ...message, ...rich(message.segments) }
            const receipt = await send(message, meta)
            // Observers must never turn an acknowledged send into a retry.
            void events.emit("bot.sent", { ...message, id: receipt?.id }).catch(() => {
              if (!signal.aborted) scope.log.warn("bot.sent 监听器失败 · " + bot)
            })
          },
          accepts,
        )
        return async (message) => {
          const { channel, thread, id } = message
          return events.emit("bot.message", {
            ...message,
            ...(message.segments ? rich(message.segments) : {}),
            bot,
            reply: (content, options) =>
              events.request("bot.send", {
                bot,
                channel,
                thread,
                ...(typeof content === "string" ? { text: content } : rich(content)),
                quote: options?.quote ? id : undefined,
              }),
          })
        }
      },
    }
  }
  private async load(def: Definition, reason: LifecycleReason) {
    const {
      manifest: { id },
      digest,
    } = def
    check(!def.development || digest, "请先通过 Vite 同步插件")
    const scope = new Scope(this.logs.logger(id))
    await this.notify("plugin.starting", def, reason)
    this.live.set(id, scope)
    try {
      let plugin = this.builtins.get(id)
      if (!plugin) {
        const entry = pluginEntry(def.manifest)
        const file = resolve(this.packages.path(id, digest!), entry)
        check(sha(await readFile(file)) === def.manifest.files[entry], "插件包已损坏")
        if (entry === "plugin.cjs") {
          const key = requirePlugin.resolve(file)
          const loaded = requirePlugin(key)
          const cached = requirePlugin.cache[key]
          const parent = cached?.parent
          // Run after plugin disposers. Node also retains the entry in createRequire's parent.
          scope.cleanup.push(() => {
            if (requirePlugin.cache[key] === cached) delete requirePlugin.cache[key]
            if (!cached || !parent) return
            const index = parent.children.indexOf(cached)
            if (index !== -1) parent.children.splice(index, 1)
            if (cached.parent === parent) cached.parent = null
          })
          plugin = loaded?.default ?? loaded
        } else {
          plugin = (await import(pathToFileURL(file).href + "?v=" + scope.revision)).default
        }
      }
      check(plugin && typeof plugin.setup === "function", "缺少 setup")
      await untilAbort(
        Promise.resolve(plugin.setup(this.context(def, scope))),
        AbortSignal.timeout(30000),
      )
      scope.ready = true
      this.errors.delete(id)
    } catch (e) {
      this.live.delete(id)
      await scope.close()
      await this.notify("plugin.failed", def, reason)
      throw e
    }
  }
  private async stop(id: string, reason: LifecycleReason) {
    const old = this.live.get(id)
    if (!old) return
    const def = this.find(id)
    await this.notify("plugin.stopping", def, reason)
    this.live.delete(id)
    await old.close()
    await this.notify("plugin.stopped", def, reason)
  }
  private async lock<T>(id: string, fn: () => Promise<T>) {
    check(!this.closing && !this.busy.has(id), "插件正在变更，请稍后重试")
    this.busy.add(id)
    const previous = this.live.get(id)
    let changed = false
    try {
      const result = await fn()
      changed = true
      return result
    } finally {
      this.busy.delete(id)
      // A rollback can also give the previous plugin a fresh runtime revision.
      if (this.started && (changed || this.live.get(id) !== previous))
        for (const notify of [...this.watchers]) notify()
    }
  }
  private find(id: string) {
    const def = this.definitions.get(id)
    check(def, "插件不存在")
    return def
  }
  private async replace(def: Definition, reason: LifecycleReason) {
    const id = def.manifest.id,
      old = this.definitions.get(id)
    const running = this.live.has(id)
    await this.stop(id, reason)
    try {
      if (def.enabled) await this.load(def, reason)
      this.db.run("INSERT OR REPLACE INTO plugins VALUES(?,?)", [id, JSON.stringify(def)])
      this.definitions.set(id, def)
      this.errors.delete(id)
      if (def.enabled) await this.notify("plugin.started", def, reason)
      if (reason === "configure") await this.notify("plugin.configured", def, reason)
      if (reason === "reload") await this.notify("plugin.reloaded", def, reason)
      if (reason === "install") await this.notify("plugin.installed", def, reason)
      if (reason === "update") await this.notify("plugin.updated", def, reason)
    } catch (e) {
      const failed = this.live.get(id)
      this.live.delete(id)
      await failed?.close()
      if (old && running) {
        try {
          await this.load(old, "rollback")
          await this.notify("plugin.started", old, "rollback")
        } catch (err) {
          this.errors.set(id, String(err))
        }
      } else if (old) {
        if (old.enabled) this.errors.set(id, String(e))
        if (def.dynamic && reason === "enable") {
          old.dynamic = def.dynamic
          old.config = def.config
          this.db.run("INSERT OR REPLACE INTO plugins VALUES(?,?)", [id, JSON.stringify(old)])
        }
      }
      throw e
    }
  }
  private async fetchPackage(source: string, expected?: string, update?: string) {
    const before = update ? this.definitions.get(update) : undefined
    const { manifest, digest } = await this.packages.preview(source)
    check(expected === undefined || expected === digest, "清单已变化，请重新确认")
    const id = manifest.id
    check(update === undefined || update === id, "更新的插件 ID 不匹配")
    await this.lock(id, async () => {
      const old = this.definitions.get(id)
      check(update ? old?.source : !old, "插件已存在或不支持更新")
      check(!update || before === old, "插件已变化，请重新确认")
      await this.packages.stage(source, manifest, digest)
      await this.applyBundle(manifest, digest, old, { source })
    })
  }
  private async applyBundle(
    manifest: Manifest,
    digest: string,
    old: Definition | undefined,
    origin: Pick<Definition, "development" | "source">,
  ) {
    const dynamic = Object.fromEntries(
      Object.entries(old?.dynamic ?? {}).filter(
        ([key]) => !Object.hasOwn(manifest.settings ?? {}, key),
      ),
    )
    const config = migrateValues(
      { ...old?.manifest.settings, ...old?.dynamic },
      { ...manifest.settings, ...dynamic },
      old?.config ?? {},
    )
    await this.replace(
      {
        manifest,
        digest,
        ...origin,
        enabled: old?.development && !old.digest ? true : (old?.enabled ?? false),
        config,
        dynamic,
        salt: crypto.randomUUID(),
      },
      old ? "update" : "install",
    )
  }
  private async changeSettings(id: string, values: Values | null, expected?: string) {
    await this.lock(id, async () => {
      const current = this.settings.get(id)
      check(
        expected === undefined || expected === current.revision,
        "配置已更改，请重新打开后再保存",
      )
      const revision = crypto.randomUUID()
      if (id === "$app") {
        const updated =
          values === null ? {} : configure(appSchema, this.preferences, values, this.appRevision)
        const parsed = parseSettings(appSchema, updated)
        check(
          Number.isInteger(parsed.logging.days) && Number.isInteger(parsed.logging.maxFileMB),
          "日志文件上限和备份天数必须是整数",
        )
        const proxy = createProxy(parsed.proxy)
        check(
          Number.isInteger(parsed.historyLimit) && Number.isInteger(parsed.timeout),
          "历史条数和超时必须是整数",
        )
        check(
          !parsed.defaultModel || /^[a-z][a-z0-9_-]*\/\S+$/.test(parsed.defaultModel),
          "默认模型应为 provider/modelname",
        )
        this.db.run("INSERT OR REPLACE INTO kv VALUES('$app','settings',?)", [
          JSON.stringify({ revision, values: updated }),
        ])
        this.preferences = updated
        this.proxy = proxy
        this.logs.configure(parsed.logging, [parsed.proxy.password, proxy?.url ?? ""])
        this.log.info(values === null ? "应用设置已重置" : "应用设置已更新")
        this.appRevision = revision
      } else {
        const d = this.find(id)
        const config =
          values === null ? {} : configure(current.schema, d.config, values, d.salt ?? id)
        await this.replace({ ...d, config, salt: revision }, "configure")
      }
      try {
        await this.lifecycle.emit(
          "settings.changed",
          Object.freeze({
            id,
            operation: values === null ? ("reset" as const) : ("update" as const),
            revision,
          }),
          AbortSignal.timeout(5000),
        )
      } catch {
        this.log.warn("设置监听器失败 · " + id)
      }
    })
  }
  settings: SettingsManager = {
    list: () => ["$app", ...this.definitions.keys()].map((id) => this.settings.get(id)),
    get: (id) => {
      if (id === "$app")
        return structuredClone({
          id,
          name: "应用设置",
          schema: appSchema,
          values: publicValues(appSchema, this.preferences, this.appRevision),
          revision: this.appRevision,
        })
      const d = this.find(id),
        schema = { ...d.manifest.settings, ...d.dynamic }
      return structuredClone({
        id,
        name: d.manifest.name,
        schema,
        values: publicValues(schema, d.config, d.salt ?? id),
        revision: d.salt ?? id,
      })
    },
    update: async (id, changes, revision) => {
      check(changes != null, "缺少设置")
      await this.changeSettings(id, changes, revision)
    },
    reset: (id, revision) => this.changeSettings(id, null, revision),
  }
  private async issue(id: string, name?: string) {
    return this.lock(id, async () => {
      const old = this.definitions.get(id)
      check(identifier.test(id) && !this.builtins.has(id), "插件 ID 不可用")
      const token = randomBytes(32).toString("base64url")
      const hash = sha(Buffer.from(token))
      if (name !== undefined) {
        check(!old, "插件 ID 已存在：" + id)
        await this.replace(
          {
            manifest: {
              id,
              name,
              api: 1,
              version: "0.0.0",
              description: "等待 Vite 首次同步",
              files: {},
            },
            development: { hash, name },
            enabled: false,
            config: {},
          },
          "install",
        )
      } else {
        check(old?.development, "仅支持开发插件")
        this.saveKey(old, hash)
      }
      return { id, token }
    })
  }
  private saveKey(old: Definition, hash?: string) {
    const def = { ...old, development: { ...old.development, hash } }
    this.db.run("UPDATE plugins SET definition=? WHERE id=?", [
      JSON.stringify(def),
      old.manifest.id,
    ])
    this.definitions.set(old.manifest.id, def)
  }
  plugins: PluginManager = {
    develop: async (name) => {
      check(
        typeof name === "string" && name.trim() && name.trim().length <= 80,
        "请输入 1 至 80 个字符的插件名",
      )
      const slug = name.trim().toLowerCase().replace(/\s+/g, "-")
      return this.issue(
        identifier.test(slug) ? slug : "dev-" + crypto.randomUUID().slice(0, 10),
        name.trim(),
      )
    },
    rotateToken: (id) => this.issue(id),
    revokeToken: (id) =>
      this.lock(id, async () => {
        const def = this.find(id)
        check(def.development, "仅支持开发插件")
        this.saveKey(def)
      }),
    push: async (token, build) => {
      check(typeof token === "string" && /^[A-Za-z0-9_-]{43}$/.test(token), "开发令牌无效")
      const { manifest, files } = structuredClone(build)
      validate(manifest)
      const id = manifest.id
      return this.lock(id, async () => {
        const old = this.definitions.get(id)
        const hash = old?.development?.hash
        check(
          old &&
            hash &&
            timingSafeEqual(Buffer.from(hash, "hex"), Buffer.from(sha(Buffer.from(token)), "hex")),
          "开发令牌无效或与插件不匹配",
        )
        if (manifest.name === id && old.development?.name) manifest.name = old.development.name
        const encoded = Buffer.from(JSON.stringify(manifest))
        check(
          encoded.length <= 65536 &&
            files &&
            Object.keys(files).length === Object.keys(manifest.files).length,
          "开发包大小或文件数无效",
        )
        const digest = sha(encoded)
        await this.packages.store(manifest, digest, async (file) => {
          const data = files[file]
          check(data instanceof Uint8Array, "开发包缺少文件：" + file)
          return data
        })
        try {
          await this.applyBundle(manifest, digest, old, {
            development: { ...old.development, hash, updatedAt: Date.now() },
          })
        } finally {
          // Keep only the active build, including the previous one after a failed reload.
          const unused = this.definitions.get(id)?.digest === digest ? old.digest : digest
          if (unused && unused !== this.definitions.get(id)?.digest)
            await rm(this.packages.path(id, unused), { recursive: true, force: true }).catch(() =>
              this.logs.logger(id).warn("开发版本清理失败"),
            )
        }
        return { id, digest, running: !!this.live.get(id)?.ready }
      })
    },
    list: () =>
      structuredClone(
        [...this.definitions.values()].map(
          ({ manifest: raw, source, enabled, config, dynamic, salt, development }): PluginInfo => {
            const manifest =
              dynamic && Object.keys(dynamic).length
                ? { ...raw, settings: { ...raw.settings, ...dynamic } }
                : raw
            const id = manifest.id,
              s = this.live.get(id)
            const values = publicValues(manifest.settings ?? {}, config, salt ?? id)
            return {
              manifest,
              source,
              development: development
                ? { authorized: !!development.hash, updatedAt: development.updatedAt }
                : undefined,
              enabled,
              running: s?.ready ?? false,
              error: this.errors.get(id),
              revision: s?.revision,
              settingsRevision: salt ?? id,
              values,
              configured: Object.keys(config).filter((k) => !!config[k]),
              extensions: s?.ready ? s.extensions : [],
              providers: [...(s?.providers.keys() ?? [])],
              bots: [...(s?.bots ?? [])],
            }
          },
        ),
      ),
    marketplace: (options) => this.catalog.search((id) => this.definitions.get(id), options),
    preview: (url) => this.packages.preview(url),
    install: (url, digest) => this.fetchPackage(url, digest),
    update: (id, url, digest) => this.fetchPackage(url ?? this.find(id).source ?? "", digest, id),
    enable: (id) =>
      this.lock(id, () =>
        this.live.get(id)?.ready
          ? Promise.resolve()
          : this.replace({ ...this.find(id), enabled: true }, "enable"),
      ),
    disable: (id) =>
      this.lock(id, () => this.replace({ ...this.find(id), enabled: false }, "disable")),
    reload: (id) =>
      this.lock(id, () => {
        const d = this.find(id)
        check(d.enabled, "请先启用插件")
        return this.replace(d, "reload")
      }),
    configure: (id, values) => this.settings.update(id, values),
    uninstall: (id) =>
      this.lock(id, async () => {
        const def = this.find(id)
        check(def.source || def.development, "内置插件只能停用")
        await this.stop(id, "uninstall")
        this.db.transaction(() => {
          this.db.run("DELETE FROM plugins WHERE id=?", [id])
          this.db.run("DELETE FROM scheduled WHERE owner=?", [id])
        })()
        this.definitions.delete(id)
        this.errors.delete(id)
        await rm(join(this.packages.root, id), { recursive: true, force: true })
        await this.notify("plugin.uninstalled", def, "uninstall")
      }),
  }
  asset(id: string, revision: string, path: string) {
    const d = this.find(id)
    // Installed icons remain visible in the manager when the plugin is stopped.
    const icon = path === pluginIcon(d.manifest) && revision === d.manifest.files[path]
    check(
      d.digest &&
        Object.hasOwn(d.manifest.files, path) &&
        (icon || this.live.get(id)?.revision === revision),
      "资源不存在",
    )
    return assetFile(join(this.packages.path(id, d.digest), path))
  }
  async action(id: string, name: string, body: unknown, signal: AbortSignal) {
    const s = this.live.get(id),
      fn = s?.actions.get(name)
    check(s?.ready && fn, "插件操作不可用")
    const combined = AbortSignal.any([s.stop.signal, signal, AbortSignal.timeout(30000)])
    return untilAbort(Promise.resolve(fn(body, combined)), combined)
  }
}
