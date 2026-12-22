import { listen } from "../src/platform"
import { setTimeout as sleep } from "node:timers/promises"
import { test } from "node:test"
import { expect } from "expect"
import { mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { Runtime, type Builtin } from "../src/runtime"
import { builtins } from "../src/builtins"
import { h, type Context, type ModelContext, type ModelRequest } from "../src/sdk"

test("native fork keeps tool pairs before new input, then archives them once for the next turn", async () => {
  const dir = mkdtempSync(join(tmpdir(), "context-wire-"))
  let ctx!: Context,
    main!: ModelContext,
    effects = 0
  const bodies: any[] = []
  const mock = await listen({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const body = (await req.json()) as any
      bodies.push(body)
      const first = bodies.length === 1
      const delta = first
        ? {
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                type: "function",
                id: "one",
                function: { name: body.tools[0].function.name, arguments: "{}" },
              },
            ],
          }
        : { role: "assistant", content: "done" }
      const chunk = {
        id: "chatcmpl-test",
        created: 1,
        model: body.model,
        object: "chat.completion.chunk",
        choices: [{ index: 0, delta, finish_reason: first ? "tool_calls" : "stop" }],
      }
      return new Response("data: " + JSON.stringify(chunk) + "\n\ndata: [DONE]\n\n", {
        headers: { "content-type": "text/event-stream" },
      })
    },
  })
  const app = new Runtime(dir, [
    ...builtins,
    plugin("wire", (c) => {
      ctx = c
      c.tool({ id: "act", description: "act", inputSchema: { type: "object" } }, () => {
        effects++
        expect(() => main.fork()).toThrow("批次")
        return { text: "once" }
      })
      c.beforeModel((d) => {
        if (d.round === 2) d.fork({ tools: [] }).save("split")
      })
    }),
  ])
  try {
    await app.start()
    const base = mock.url.origin + "/v1"
    await ctx.settings.update("model-service", {
      providers: [{ provider: "native", api: "openai-completions", base, models: ["one", "two"] }],
    })
    main = ctx.contexts.create({ model: "native/one", tools: ["wire/act"] })
    expect(await main.run("question")).toBe("done")
    const child = ctx.contexts.load("split")!
    expect(await child.generate("more")).toBe("done")
    expect(await child.generate("last")).toBe("done")
    expect(await ctx.contexts.load("split")!.fork({ model: "native/two" }).run("change")).toBe(
      "done",
    )
    expect(bodies).toHaveLength(5)
    expect(effects).toBe(1)
    for (const body of bodies.slice(1)) {
      expect(body.messages[1].tool_calls[0].id).toBe("one")
      expect(body.messages[2]).toMatchObject({ role: "tool", tool_call_id: "one", content: "once" })
      expect(body.messages.filter((m: any) => m.role === "tool")).toHaveLength(1)
    }
    expect(bodies[2].messages.at(-1)).toMatchObject({ role: "user", content: "more" })
    expect(bodies[3].messages.map((m: any) => m.role)).toEqual([
      "user",
      "assistant",
      "tool",
      "user",
      "assistant",
      "user",
    ])
    expect(bodies[4].model).toBe("two")
    expect(bodies[4].messages[3].content).toBe("change")
  } finally {
    await app.close()
    await mock.stop(true)
    rmSync(dir, { recursive: true, force: true })
  }
})

test("retry after a failed model step resumes at the last completed batch", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ctx-retry-"))
  let ctx!: Context,
    attempts = 0,
    effects = 0
  const app = new Runtime(dir, [
    ...builtins,
    plugin("retry", (c) => {
      ctx = c
      c.tool({ id: "write", description: "write", inputSchema: { type: "object" } }, () => ({
        text: String(++effects),
      }))
      c.provider(
        "test",
        ["x"],
        () => "",
        (req) => {
          if (req.messages[0]?.content === "opaque")
            return {
              text: "",
              state: { callback() {} },
              calls: [{ id: "opaque", name: req.definitions[0]!.name, arguments: {} }],
            }
          if (!req.previous)
            return { text: "", calls: [{ id: "w", name: req.definitions[0]!.name, arguments: {} }] }
          if (!attempts++) throw Error("step failed")
          return { text: req.previous.results[0]!.text, calls: [] }
        },
      )
    }),
  ])
  try {
    await app.start()
    const session = ctx.contexts.create({
      model: "test/x",
      tools: ["retry/write"],
      middleware: false,
    })
    await expect(session.run("opaque")).rejects.toThrow("无法复制")
    expect(effects).toBe(0)
    expect(session.messages).toEqual([])
    await expect(
      session.run("write", {
        onCheckpoint: async (branch) => {
          await sleep(1)
          branch.system("other").save("retry")
        },
      }),
    ).rejects.toThrow("step failed")
    expect(session.snapshot().agent!.history.length).toBe(1)
    expect(session.messages[0]?.role).toBe("user")
    expect(ctx.contexts.load("retry")!.messages[0]?.content).toBe("other")
    expect(await ctx.contexts.load("retry")!.generate()).toBe("1")
    expect(await session.run()).toBe("1")
    expect(effects).toBe(1)
  } finally {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

function plugin(id: string, setup: (c: Context) => void): Builtin {
  return {
    enabled: true,
    manifest: { api: 1, id, name: id, version: "1.0.0", files: {}, description: "" },
    plugin: { setup },
  }
}

test("managed contexts isolate forks, snapshots, persistence, cancellation and edits", async () => {
  const dir = mkdtempSync(join(tmpdir(), "contexts-"))
  let ctx!: Context, other!: Context
  const entered = Promise.withResolvers<void>()
  const run = () =>
    new Runtime(dir, [
      ...builtins,
      plugin("builder", (c) => {
        ctx = c
        c.provider("fixture", ["small", "large"], async (req, meta) => {
          const text = req.messages.at(-1)!.content
          if (text === "wait") {
            entered.resolve()
            return new Promise((_, reject) =>
              meta.signal.addEventListener("abort", () => reject(Error("cancelled"))),
            )
          }
          if (text === "fail") throw Error("failed")
          const answer = req.model + ":" + text
          req.delta?.(answer)
          return answer
        })
      }),
      plugin("other", (c) => {
        other = c
        c.beforeModel((d) => {
          d.messages.at(-1)!.content += "!"
        })
      }),
    ])
  let app = run()
  try {
    await app.start()
    const config = { model: "fixture/small", middleware: false, options: { nested: { v: 1 } } }
    const main = ctx.contexts.create(config).system("rule").user("q").assistant("a")
    const snap = main.snapshot()
    const branch = main.fork({ model: "fixture/large", options: { temperature: 0.1 } })
    branch.user([h.text("image"), h.image("data:image/png;base64,AQID")])
    const chunks: string[] = []
    expect(await branch.generate(undefined, { delta: (t) => chunks.push(t) })).toBe(
      "fixture/large:image[图片]",
    )
    expect(chunks).toEqual(["fixture/large:image[图片]"])
    branch.messages[0]!.content = "detached"
    expect(branch.history()[0]?.content).toBe("rule")
    expect(main.snapshot()).toEqual(snap)
    main.save("test")
    expect(other.contexts.load("test")).toBeUndefined()
    expect(ctx.contexts.list()).toEqual(["test"])
    await expect(main.generate("fail")).rejects.toThrow("failed")
    expect(main.snapshot()).toEqual(snap)
    const stop = new AbortController()
    const pending = main.run("wait", { signal: stop.signal })
    await entered.promise
    expect(() => main.clear()).toThrow("fork")
    await expect(main.generate("racing")).rejects.toThrow("fork")
    stop.abort()
    await expect(pending).rejects.toThrow()
    expect(main.snapshot()).toEqual(snap)
    branch.trim({ maxMessages: 3 })
    expect(branch.messages.map((m) => m.role)).toEqual(["system", "user", "assistant"])
    await branch.summarize({ keep: 0 })
    expect(branch.messages.at(-1)?.content).toContain("历史摘要")
    expect(
      branch.restore(snap).clear().append({ role: "user", content: "go" }).history(),
    ).toHaveLength(1)
    await app.close()
    expect(() => main.save("late")).toThrow()
    app = run()
    await app.start()
    expect(ctx.contexts.load("test")!.snapshot()).toEqual(snap)
    expect(await ctx.contexts.restore(snap).generate("hello", { middleware: true })).toBe(
      "fixture/small:hello!",
    )
    ctx.contexts.delete("test")
    expect(ctx.contexts.list()).toEqual([])
  } finally {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("draft forks resume multiple batches with private state, alias pins, IDs and limits without replay", async () => {
  const dir = mkdtempSync(join(tmpdir(), "branch-"))
  let main!: ModelContext, consumer!: Context, observer!: Context, during!: ModelContext
  const effects: string[] = []
  const hooks: number[] = []
  const app = new Runtime(dir, [
    ...builtins,
    plugin("consumer", (c) => {
      consumer = c
    }),
    plugin("watcher", (c) => {
      observer = c
      c.beforeModel((d) => {
        hooks.push(d.round)
        if (d.round === 1) d.messages.unshift({ role: "user", content: "temporary" })
        if (d.round === 3) {
          during = main.fork({ middleware: false })
          d.fork().save("pre")
        }
      })
      c.context(async (d) => {
        if (d.round !== 3) return
        expect(d.results[0]?.text).toBe("b")
        const child = d.fork({ tools: [] })
        child.save("post")
        expect(await child.generate("branch")).toBe("branch:two")
        d.system("branch done")
        expect(d.messages[1]?.content).toBe("branch done")
        expect(d.messages.at(-1)?.content).toBe("start")
      })
    }),
    plugin("actions", (c) => {
      c.skill({ id: "s", description: "" }, () => "hint")
      for (const id of ["a", "b"])
        c.tool({ id, description: id, inputSchema: { type: "object" } }, () => {
          effects.push(id)
          return { text: id, isError: id === "b" }
        })
    }),
    plugin("service", (c) => {
      const last = (r: ModelRequest) => r.messages.at(-1)!.content
      c.provider(
        "svc",
        ["one", "alt"],
        () => {
          throw Error("lost history")
        },
        (r) => {
          const n = r.history?.length ?? 0
          expect(r.messages.filter((m) => m.content.includes("hint"))).toHaveLength(1)
          if (n < 2) {
            return {
              text: "work" + n,
              state: new Map([["key", n ? "two" : "one"]]),
              calls: [{ id: "id" + n, name: r.definitions[n]!.name, arguments: { n } }],
            }
          }
          expect(r.previous?.results[0]).toMatchObject({ text: "b", isError: true })
          if (r.model === "svc/alt") {
            expect(r.previous?.state).toBeUndefined()
            return { text: "portable", calls: [] }
          }
          const state = r.previous!.state as Map<string, string>
          const marker = state.get("key")
          state.set("key", "changed")
          if (last(r) === "again" || last(r) === "extra")
            return {
              text: "",
              calls: [
                {
                  id: last(r) === "again" ? "id0" : "new",
                  name: r.definitions[0]!.name,
                  arguments: {},
                },
              ],
            }
          return { text: last(r) + ":" + marker, calls: [] }
        },
      )
    }),
  ])
  try {
    await app.start()
    main = consumer.contexts.create({
      model: "svc/one",
      skills: ["actions/s"],
      tools: ["actions/a", "actions/b"],
    })
    expect(await main.run("start")).toBe("start:two")
    expect(hooks).toEqual([1, 2, 3])
    expect(consumer.contexts.list()).toEqual([])
    expect(observer.contexts.list()).toEqual(["post", "pre"])
    const resume = observer.contexts.load("pre")!
    const cp = resume.snapshot().agent!
    expect(cp.history.map((r) => r.results[0]!.call.id)).toEqual(["id0", "id1"])
    expect(cp.pins.map((t) => t.name)).toEqual(["t0_actions_a", "t1_actions_b"])
    expect(cp.state).toEqual(new Map([["key", "two"]]))
    expect(main.snapshot().agent).toBeUndefined()
    expect(during.snapshot().agent!.history.map((r) => r.after)).toEqual([1, 1])
    expect(main.fork().messages.at(-1)?.toolRounds).toHaveLength(2)
    expect(
      await Promise.all([
        during.generate(),
        resume.fork().run("left"),
        resume.fork().run("right"),
        observer.contexts.load("post")!.generate("restored"),
      ]),
    ).toEqual(["start:two", "left:two", "right:two", "restored:two"])
    expect(await resume.fork({ model: "svc/alt", tools: [] }).generate()).toBe("portable")
    await expect(resume.generate("again")).rejects.toThrow("重复")
    const limited = resume.snapshot()
    limited.agent!.maxCalls = 2
    await expect(observer.contexts.restore(limited).generate("extra")).rejects.toThrow("上限")
    await app.plugins.reload("actions")
    await expect(resume.generate()).rejects.toThrow("重载")
    expect(effects).toEqual(["a", "b"])
    expect(resume.snapshot().agent!.state).toEqual(new Map([["key", "two"]]))
  } finally {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
