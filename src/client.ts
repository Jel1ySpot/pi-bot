import type { ChatManager, Client, PluginManager, SettingsManager, Snapshot } from "./sdk"

type Services = {
  watchPlugins: Client["watchPlugins"]
  capabilities(): import("./sdk").Capabilities
  chat: ChatManager
  plugins: PluginManager
  settings: SettingsManager
  models(): string[]
  preferences(): Snapshot["preferences"]
  call: Client["call"]
}

/** Bind exactly the public operations. Never pass the runtime or its database to consumers. */
export function localClient(services: Services, signal: AbortSignal): Client {
  function bind<A extends unknown[], T>(fn: (...args: A) => T) {
    return async (...args: A): Promise<Awaited<T>> => {
      signal.throwIfAborted()
      return await fn(...args)
    }
  }
  const { chat, plugins, settings } = services
  return {
    watchPlugins: (onChange, caller) =>
      services.watchPlugins(onChange, AbortSignal.any([signal, caller])),
    capabilities: bind(services.capabilities),
    state: bind(() => ({
      plugins: plugins.list(),
      models: services.models(),
      threads: chat.list(),
      preferences: services.preferences(),
    })),
    models: bind(services.models),
    call: async <T>(plugin: string, action: string, payload?: unknown) => {
      signal.throwIfAborted()
      return services.call<T>(plugin, action, payload)
    },
    chat: {
      list: bind(chat.list),
      history: bind(chat.history),
      send: bind(chat.send),
      retry: bind(chat.retry),
      stop: bind(chat.stop),
      rename: bind(chat.rename),
      delete: bind(chat.delete),
    },
    plugins: {
      marketplace: bind(plugins.marketplace),
      develop: bind(plugins.develop),
      rotateToken: bind(plugins.rotateToken),
      revokeToken: bind(plugins.revokeToken),
      push: bind(plugins.push),
      list: bind(plugins.list),
      preview: bind(plugins.preview),
      install: bind(plugins.install),
      update: bind(plugins.update),
      enable: bind(plugins.enable),
      disable: bind(plugins.disable),
      configure: bind(plugins.configure),
      reload: bind(plugins.reload),
      uninstall: bind(plugins.uninstall),
    },
    settings: {
      list: bind(settings.list),
      get: bind(settings.get),
      update: bind(settings.update),
      reset: bind(settings.reset),
    },
  }
}
