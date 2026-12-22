import { setTimeout as sleep } from "node:timers/promises"
import { test } from "node:test"
import { expect } from "expect"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Runtime, type Builtin } from "../src/runtime"
import { builtins } from "../src/builtins"
import type { Context, ModelRequest, StepRequest } from "../src/sdk"

function plugin(id: string, setup: (ctx: Context) => void): Builtin {
  return {
    enabled: true,
    manifest: { api: 1, id, name: id, description: "", version: "1.0.0", files: {} },
    plugin: { setup },
  }
}
const tool = (id: string) => ({ id, description: id, inputSchema: { type: "object" } })
const prompt: ModelRequest = { model: "demo/start", messages: [{ role: "user", content: "hi" }] }

test("caller policies isolate every tool round, preserve explicit Skills and leave other consumers untouched", async () => {
  const root = mkdtempSync(join(tmpdir(), "policy-"))
  let caller!: Context
  const intercepted: string[] = []
  const app = new Runtime(root, [
    ...builtins,
    plugin("caller", (c) => {
      caller = c
      c.setMiddlewarePolicy(false)
    }),
    plugin("noise", (c) => {
      for (const event of [
        "agent.run",
        "model.generate",
        "model.prepare",
        "context.prepare",
        "skill.read",
        "model.step",
        "tool.call",
        "bot.media",
        "chat.send",
      ] as const) {
        c.use(
          event,
          (_, next) => {
            intercepted.push(event)
            return next()
          },
          -10000,
        )
      }
      c.beforeModel((d) => {
        d.messages.unshift({ role: "system", content: "noise" })
      })
    }),
    plugin("trusted", (c) => {
      c.beforeModel((d) => {
        d.messages.unshift({ role: "system", content: "before" + d.round })
      })
      c.context((d) => {
        d.messages.unshift({ role: "system", content: "after" + d.round })
      })
    }),
    plugin("demo", (c) => {
      c.skill({ id: "rule", description: "" }, () => "rule")
      c.tool(tool("a"), async () => {
        await sleep(1)
        return { text: "result" }
      })
      c.bot("demo", () => {}, { media: () => "data:image/png;base64,AQID" })
      const dump = (r: ModelRequest) => {
        expect(r).not.toHaveProperty("middleware")
        return r.messages.map((m) => m.content).join("|")
      }
      c.provider("demo", ["start"], dump, (r) =>
        r.previous
          ? { text: dump(r) + "|" + r.previous.results[0]!.text, calls: [] }
          : { text: dump(r), calls: [{ id: "call", name: r.definitions[0]!.name, arguments: {} }] },
      )
    }),
  ])
  try {
    await app.start()
    const req = { ...prompt, skills: ["demo/rule"], tools: ["demo/a"] }
    const answer = "[Skill demo/rule]\nrule|hi|result"
    expect(await caller.request("agent.run", req)).toBe(answer)
    expect(
      await caller.request("model.generate", { ...req, middleware: { allow: ["trusted"] } }),
    ).toBe("after2|before2|" + answer)
    expect((await caller.client.chat.send("hi", req)).turn.content).toBe(answer)
    const memory = caller.memory.open("policy")
    const input = {
      bot: "demo",
      channel: "1",
      text: "",
      segments: [{ type: "image" as const, ref: "image" }],
    }
    expect(await memory.generate(input, { model: req.model })).toBe("[图片]")
    expect(intercepted).toEqual([])
    caller.setMiddlewarePolicy(true)
    await memory.summarize({ model: req.model, keep: 0, middleware: false })
    expect(
      (await caller.chat.send(input, { model: req.model, middleware: false })).turn.content,
    ).toBe("[图片]")
    expect(intercepted).toEqual([])
    await expect(
      caller.request("model.generate", {
        ...prompt,
        messages: [{ role: "assistant", content: "bad", segments: input.segments }],
        middleware: false,
      }),
    ).rejects.toThrow("只有用户消息")
    expect(
      await caller.request("agent.run", {
        ...req,
        middleware: {
          allow: [],
          events: { "model.prepare": { allow: ["trusted"] }, "tool.call": true },
        },
      }),
    ).toBe("before2|" + answer)
    expect(intercepted).toEqual(["tool.call"])
    expect(await caller.request("model.generate", prompt)).toContain("noise")
  } finally {
    await app.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test("concurrent drafts isolate nested options, reject invalid edits and preserve registration order", async () => {
  const root = mkdtempSync(join(tmpdir(), "drafts-"))
  const ready = Promise.withResolvers<void>()
  const input = { ...prompt, options: { nested: { name: "base" } } }
  let calls = 0
  const app = new Runtime(root, [
    plugin("first", (c) => {
      c.beforeModel(async (d) => {
        const nested = d.options.nested as { name: string }
        nested.name = d.conversation!
        if (d.conversation === "a") await ready.promise
        else ready.resolve()
        d.messages[0]!.content += " first"
      })
    }),
    plugin("second", (c) => {
      c.beforeModel((d) => {
        if (d.conversation === "bad") return { model: "invalid" }
        d.messages[0]!.content += " second"
      })
      c.provider("demo", ["start"], (r) => {
        calls++
        return (r.options!.nested as { name: string }).name + " " + r.messages[0]!.content
      })
    }),
  ])
  try {
    await app.start()
    const bus = app.bus.scope("test", AbortSignal.timeout(4000))
    const run = (conversation: string) => bus.request("model.generate", { ...input, conversation })
    expect(await Promise.all([run("a"), run("b")])).toEqual([
      "a hi first second",
      "b hi first second",
    ])
    expect(input.options.nested.name).toBe("base")
    await expect(run("bad")).rejects.toThrow("模型 ID 无效")
    expect(calls).toBe(2)
  } finally {
    await app.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test("round hooks compose across plugins without repeating injected context or leaking provider state", async () => {
  const root = mkdtempSync(join(tmpdir(), "rounds-"))
  const steps: StepRequest[] = []
  const seen: string[] = []
  const app = new Runtime(root, [
    ...builtins,
    plugin("policy", (c) => {
      c.beforeModel(async (d) => {
        seen.push([d.origin, d.round, d.results[0]?.toolId, d.results[0]?.text].join(":"))
        expect(d.options.temperature).toBeUndefined()
        expect(d.messages).toEqual(prompt.messages)
        expect(d.model).toBe(prompt.model)
        const nested = d.options.nested as { count: number }
        expect(nested.count++).toBe(0)
        d.messages.unshift({ role: "system", content: "rule" + d.round })
        return {
          tools: { add: ["demo/a", "demo/a"] },
          skills: ["demo/one"],
          options: { temperature: 0.1, topP: 0.7 },
        }
      }, 50)
      c.context((d) => d.messages.map((m) => ({ ...m })), 20)
    }),
    plugin("chooser", (c) => {
      c.use(
        "context.prepare",
        (draft, next) => next({ ...draft, options: { ...draft.options, extra: true } }),
        30,
      )
      c.beforeModel((d) => {
        expect(d.tools).toEqual(["demo/a"])
        expect(d.messages[0]?.content).toBe("rule" + d.round)
        return { tools: { add: ["demo/b", "demo/a"] }, options: { temperature: d.round / 10 } }
      })
      c.context((d) => {
        expect(d.messages[1]?.content).toContain("first")
        d.messages.at(-1)!.content += "!"
        if (d.round === 2)
          return {
            tools: { remove: ["demo/a"] },
            skills: { remove: ["demo/one"], add: ["demo/two"] },
          }
        if (d.round === 3)
          return { model: "demo/end", options: { maxTokens: 10 }, tools: [], skills: [] }
      })
    }),
    plugin("demo", (c) => {
      c.context((d) => {
        if (d.round === 2) {
          expect(d.messages.map((m) => m.content)).toEqual([
            "rule2",
            "[Skill demo/two]\nsecond",
            "hi!",
          ])
          expect(d.tools).toEqual(["demo/b"])
        }
      }, -10)
      c.skill({ id: "one", description: "" }, () => "first")
      c.skill({ id: "two", description: "" }, () => "second")
      for (const id of ["a", "b"]) c.tool(tool(id), () => ({ text: id }))
      c.provider(
        "demo",
        ["start", "end"],
        () => "unexpected",
        (req) => {
          steps.push(req)
          return {
            text: steps.length === 3 ? "done" : "",
            state: "private",
            calls: req.definitions.length
              ? [{ name: req.definitions[0]!.name, id: "c" + steps.length, arguments: {} }]
              : [],
          }
        },
      )
    }),
  ])
  try {
    await app.start()
    const input = { ...prompt, skills: ["missing/ignored"], options: { nested: { count: 0 } } }
    const result = await app.bus
      .scope("test", AbortSignal.timeout(4000))
      .request("agent.run", input)
    expect(result).toBe("done")
    expect(seen).toEqual(["agent:1::", "agent:2:demo/a:a", "agent:3:demo/b:b"])
    expect(steps.map((s) => s.messages.map((m) => m.content))).toEqual([
      ["rule1", "[Skill demo/one]\nfirst", "hi!"],
      ["rule2", "[Skill demo/two]\nsecond", "hi!"],
      ["rule3", "hi!"],
    ])
    expect(steps[1]!.definitions[0]!.name).toBe(steps[0]!.definitions[1]!.name)
    expect(steps[1]!.previous?.state).toBe("private")
    expect(steps[2]!.previous?.state).toBeUndefined()
    expect(steps[2]!.history?.map((h) => h.results[0]!.text)).toEqual(["a", "b"])
    expect(steps[2]).toMatchObject({
      model: "demo/end",
      definitions: [],
      options: { temperature: 0.3, topP: 0.7, maxTokens: 10, nested: { count: 1 }, extra: true },
    })
    expect(input.options.nested.count).toBe(0)
    expect(input.messages).toEqual([{ role: "user", content: "hi" }])
    expect(input.skills).toEqual(["missing/ignored"])
  } finally {
    await app.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test("direct model.step preserves custom definitions and model.generate supports tool-free rerouting and hot unload", async () => {
  const root = mkdtempSync(join(tmpdir(), "direct-"))
  const app = new Runtime(root, [
    ...builtins,
    plugin("demo", (c) => {
      c.tool(tool("a"), () => ({ text: "a" }))
      c.provider(
        "demo",
        ["start", "end"],
        (r) => r.model + " " + r.messages[0]!.content,
        (r) => ({ text: r.definitions.map((t) => t.name).join(","), calls: [] }),
      )
    }),
    plugin("route", (c) => {
      c.beforeModel((d) => {
        if (d.origin === "direct") {
          expect(d.round).toBe(2)
          expect(d.results[0]?.text).toBe("answer")
          return { tools: { add: ["demo/a"] } }
        }
        return { model: "demo/end", messages: [{ role: "user", content: "rerouted" }] }
      })
    }),
  ])
  try {
    await app.start()
    const direct = app.bus.scope("direct", AbortSignal.timeout(4000))
    const step = await direct.request("model.step", {
      ...prompt,
      history: [
        {
          model: prompt.model,
          text: "",
          results: [{ call: { id: "call", name: "t0_demo_a", arguments: {} }, text: "answer" }],
        },
      ],
      definitions: [{ ...tool("external"), name: "t0_demo_a" }],
    })
    expect(step.text).toBe("t0_demo_a,t1_demo_a")
    const chat = await app.chat
      .scope("test", AbortSignal.timeout(4000))
      .send("hi", { model: prompt.model })
    expect(chat.turn.content).toBe("demo/end rerouted")
    expect(
      app.chat.scope("test", AbortSignal.timeout(4000)).history(chat.conversation)[0]?.content,
    ).toBe("hi")
    await app.plugins.disable("route")
    expect(await direct.request("model.generate", prompt)).toBe("demo/start hi")
  } finally {
    await app.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test("cancellation during prepare and a reloaded tool both stop a pending second round", async () => {
  const root = mkdtempSync(join(tmpdir(), "hook-cancel-"))
  const gate = Promise.withResolvers<AbortSignal>()
  let hits = 0
  const app = new Runtime(root, [
    ...builtins,
    plugin("actions", (c) => {
      c.tool(tool("a"), () => ({ text: "ok" }))
    }),
    plugin("demo", (c) => {
      c.provider(
        "demo",
        ["start"],
        () => "",
        (req) => {
          hits++
          return { text: "", calls: [{ id: "one", name: req.definitions[0]!.name, arguments: {} }] }
        },
      )
      c.beforeModel(async (d, meta) => {
        if (d.round !== 2) return
        if (d.conversation === "reload") await c.plugins.reload("actions")
        else {
          gate.resolve(meta.signal)
          await new Promise<void>((resolve) =>
            meta.signal.addEventListener("abort", () => resolve(), { once: true }),
          )
        }
      })
    }),
  ])
  try {
    await app.start()
    const ac = new AbortController()
    const req = { ...prompt, tools: ["actions/a"] }
    const run = app.bus.scope("test", AbortSignal.timeout(4000))
    const pending = run.request("model.generate", req, ac.signal)
    const signal = await gate.promise
    ac.abort()
    await expect(pending).rejects.toThrow()
    expect(signal.aborted).toBe(true)
    await expect(run.request("model.generate", { ...req, conversation: "reload" })).rejects.toThrow(
      "重载",
    )
    expect(hits).toBe(2)
  } finally {
    await app.close()
    rmSync(root, { recursive: true, force: true })
  }
})
