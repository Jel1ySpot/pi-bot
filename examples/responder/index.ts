import type { Plugin } from "../../src/sdk"
export default {
  setup(ctx) {
    const settings = ctx.settings.register(
      {
        history: { type: "number", label: "上下文消息上限", min: 2, max: 80, default: 24 },
        prompt: { type: "textarea", label: "系统提示词", default: "" },
        quoteReply: { type: "boolean", label: "引用原消息", default: true },
      },
      (values) => {
        if (!Number.isInteger(values.history)) throw Error("消息上限必须是整数")
      },
    )
    ctx.on("bot.message", async (message, { signal }) => {
      const chat = ctx.memory.forMessage(message)
      if (message.text === "/reset") {
        await chat.clear()
        return message.reply("已清空上下文")
      }
      const match = /^\/ask\s+(.+)$/s.exec(message.text)
      if (!match) return
      const answer = await chat.generate(match[1]!, {
        model: ctx.config.model!,
        signal,
        system: settings.prompt,
        maxMessages: settings.history,
      })
      await chat.trim({ maxMessages: settings.history })
      await message.reply(answer, { quote: settings.quoteReply })
    })
  },
} satisfies Plugin
