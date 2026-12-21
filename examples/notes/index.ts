import type { Plugin } from "../../src/sdk"
export default {
  setup(ctx) {
    ctx.action("read", () => ctx.get<string>("note") ?? "请用中文分步骤解释。")
    ctx.action("save", (value) => {
      if (typeof value !== "string" || value.length > 2000) throw Error("便签最长 2000 字")
      ctx.set("note", value)
      return true
    })
    ctx.ui({ id: "editor", title: "提示词便签", slot: "page" })
    ctx.ui({ id: "insert", title: "插入便签", slot: "chat.composer" })
  },
  mount(root, ext, api) {
    const button = document.createElement("button")
    const status = document.createElement("small")
    const read = () => api.call<string>("read")
    const fail = (e: Error) => {
      status.textContent = e.message
    }
    if (ext.id === "insert") {
      button.textContent = ext.title
      button.onclick = () => read().then(api.insert).catch(fail)
      root.append(button, status)
    } else {
      const heading = document.createElement("h1")
      heading.textContent = ext.title
      const input = document.createElement("textarea")
      input.maxLength = 2000
      input.disabled = true
      button.disabled = true
      read()
        .then((v) => {
          input.value = v
          input.disabled = false
          button.disabled = false
        })
        .catch(fail)
      button.className = "primary"
      button.textContent = "保存"
      button.onclick = () =>
        api
          .call("save", input.value)
          .then(() => {
            status.textContent = "已保存"
          })
          .catch(fail)
      const help = document.createElement("p")
      fetch(api.asset("help.txt"))
        .then((r) => r.text())
        .then((t) => {
          help.textContent = t
        })
        .catch(fail)
      root.append(heading, help, input, button, status)
    }
    return () => root.replaceChildren()
  },
} satisfies Plugin
