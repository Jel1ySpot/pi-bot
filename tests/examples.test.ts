import { readFile } from "node:fs/promises"
import { setTimeout as sleep } from "node:timers/promises"
import { test } from "node:test"
import { expect } from "expect"
import { tmpdir } from "node:os"
import { mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { pack } from "../scripts/pack"
import { Runtime } from "../src/runtime"
import { builtins } from "../src/builtins"
import { Packages, validate } from "../src/packages"

test("published Telegram and Ask bundles route only allowed users to a model", async () => {
  const dir = mkdtempSync(join(tmpdir(), "packages-"))
  const original = globalThis.fetch
  const packages = new Packages(join(dir, "packages"), (url) => readFile(join(dir, url.pathname)))
  const runtime = new Runtime(dir, builtins, packages)
  const p = runtime.plugins
  const sent: Record<string, unknown>[] = []
  let polled = false
  try {
    await runtime.start()
    for (const name of ["telegram", "responder", "notes"]) {
      const bundle = await pack("examples/" + name, join(dir, "org/repo/main", name))
      expect(bundle.files["plugin.cjs"]).toBeDefined()
      expect(bundle.files["plugin.js"]).toBeUndefined()
      await p.install("https://raw.githubusercontent.com/org/repo/main/" + name + "/manifest.json")
    }
    const notes = p.list().find((p) => p.manifest.id === "notes")!.manifest
    expect(notes.icon).toBe("assets/icon.svg")
    const digest = notes.files[notes.icon!]!
    expect(runtime.asset("notes", digest, notes.icon!).type).toBe("image/svg+xml")
    expect(() => runtime.asset("notes", digest, "plugin.cjs")).toThrow()
    expect(() =>
      runtime.asset("notes", notes.files["assets/help.txt"]!, "assets/help.txt"),
    ).toThrow()
    expect(() => runtime.asset("notes", "old", notes.icon!)).toThrow()
    for (const icon of [
      "https://example.org/icon.png",
      "assets/missing.svg",
      "assets/help.txt",
      "plugin.cjs",
      "assets/../icon.png",
    ]) {
      expect(() => validate({ ...notes, icon })).toThrow("图标")
    }
    await p.enable("responder")
    await p.enable("notes")
    const rev = p.list().find((p) => p.manifest.id === "notes")!.revision!
    expect(await runtime.asset("notes", rev, "assets/help.txt").text()).toContain("插入便签")
    await p.reload("notes")
    expect(() => runtime.asset("notes", rev, "plugin.cjs")).toThrow()
    await p.configure("telegram", { token: "100:TEST", allow: "42" })
    const done = Promise.withResolvers<void>()
    globalThis.fetch = (async (url: string, options: RequestInit) => {
      if (url.endsWith("/getMe")) return Response.json({ ok: true, result: { id: 100 } })
      if (url.endsWith("/sendMessage")) {
        sent.push(JSON.parse(options.body as string))
        return Response.json({ ok: true, result: {} })
      }
      if (polled) {
        done.resolve()
        return new Promise((_, reject) =>
          options.signal?.addEventListener("abort", () => reject(Error("stop"))),
        )
      }
      polled = true
      await sleep(10)
      const updates = [10, 42].map((n) => ({
        update_id: n,
        message: { message_id: n, from: { id: n }, chat: { id: 7 }, text: "/ask Hi" },
      }))
      return Response.json({ ok: true, result: updates })
    }) as unknown as typeof fetch
    await p.enable("telegram")
    await done.promise
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ chat_id: "7", reply_parameters: { message_id: 42 } })
    expect(sent[0]?.text).toContain("Hi")
  } finally {
    await runtime.close()
    globalThis.fetch = original
    rmSync(dir, { recursive: true, force: true })
  }
})
