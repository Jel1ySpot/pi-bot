import type { Plugin } from "../pi-bot/sdk"

export default {
  setup(ctx) {
    const { greeting } = ctx.settings.register({
      greeting: { label: "问候语", default: "你好" },
    })
    ctx.action("hello", () => greeting + "，这里是 " + ctx.id)
    ctx.ui({ id: "demo", slot: "page", title: ctx.id })
  },
  mount(root, extension, api) {
    const heading = document.createElement("h2")
    heading.textContent = extension.title
    const result = document.createElement("p")
    const tip = document.createElement("p")
    root.append(heading, result, tip)
    const controller = new AbortController()
    api
      .call<string>("hello")
      .then((text) => {
        result.textContent = text
      })
      .catch(() => {
        result.textContent = "插件正在重载"
      })
    fetch(api.asset("tip.txt"), { signal: controller.signal })
      .then((response) => response.text())
      .then((text) => {
        tip.textContent = text
      })
      .catch(() => {})
    return () => controller.abort()
  },
} satisfies Plugin
