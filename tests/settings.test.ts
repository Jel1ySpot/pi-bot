import { test, expect } from "bun:test"
import { defineSettings, type InferSettings, type Context } from "../src/sdk"
import { configure, parseSettings, publicValues, validateSettings } from "../src/settings"
const schema = defineSettings({
  providers: {
    label: "提供方",
    type: "array",
    items: {
      type: "object",
      label: "服务",
      properties: {
        mode: { type: "select", options: ["hosted", "local"], label: "方式" },
        enabled: { type: "boolean", default: true, label: "启用" },
        key: { label: "API Key", secret: true, bind: ["url"] },
        url: { label: "服务地址", when: { key: "mode", equals: "hosted" }, required: true },
        models: { label: "模型", type: "array", items: { type: "number", label: "编号", min: 1 } },
      },
    },
  },
})
function checkTypes(ctx: Context) {
  const value: InferSettings<typeof schema> = ctx.settings.register(schema)
  const first = value.providers[0]!
  const mode: "hosted" | "local" = first.mode
  const enabled: boolean = first.enabled
  const n: number = first.models[0]!
  // @ts-expect-error unknown field
  first.notAField
  // @ts-expect-error enum contains only two literals
  const other: "nope" = first.mode
  // @ts-expect-error inferred array item is a number
  const text: string = n
  return [mode, enabled, other, text]
}
test("recursive settings, conditional validation, secret identity after removal and nested bounds", () => {
  validateSettings(schema)
  const data = configure(
    schema,
    {},
    {
      providers: [
        { url: "one", key: "secret1", models: [2] },
        { url: "two", key: "secret2", models: [3] },
        { mode: "local" },
      ],
    },
    "revision",
  )
  const view = publicValues(schema, data, "revision")
  expect(JSON.stringify(view)).not.toContain("secret")
  const second = (view.providers as any[])[1]
  const changed = configure(schema, data, { providers: [second] }, "revision")
  const row = parseSettings(schema, changed).providers[0]!
  expect(row.key).toBe("secret2")
  expect(row.enabled).toBe(true)
  expect(() =>
    configure(schema, data, { providers: [{ ...second, url: "three" }] }, "revision"),
  ).toThrow("密钥")
  expect(() =>
    configure(schema, data, { providers: [{ ...second, models: [0] }] }, "revision"),
  ).toThrow("编号")
  expect(() => configure(schema, data, { providers: [{ mode: "hosted" }] }, "revision")).toThrow(
    "服务地址",
  )
  expect(() => configure(schema, data, { providers: [{ mode: "unknown" }] }, "revision")).toThrow(
    "方式",
  )
})
