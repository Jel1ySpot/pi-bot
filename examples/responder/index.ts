import type { Plugin } from "../../src/sdk"
export default {
  setup(ctx) {
    ctx.on("bot.message", async (message, { signal }) => {
      const match = /^\/ask\s+(.+)$/s.exec(message.text)
      if (!match) return
      const answer = await ctx.request(
        "model.generate",
        {
          model: ctx.config.model!,
          messages: [{ role: "user", content: match[1]! }],
        },
        signal,
      )
      await message.reply(answer, { quote: ctx.config.quote === "yes" })
    })
  },
} satisfies Plugin
