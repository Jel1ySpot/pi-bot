import { compareVersions } from "./platform"
import bundled from "../marketplace/index.json"
import { marketFilter, sameSource } from "./market-query"
import { check, identifier, sourceURL, type Packages } from "./packages"
import type { MarketListing, MarketEntry, Marketplace } from "./sdk"

function field(value: unknown, limit: number): value is string {
  return (
    typeof value === "string" &&
    !!value.trim() &&
    value.length <= limit &&
    !/[\x00-\x1f]/.test(value)
  )
}
export function parseIndex(value: unknown): MarketListing[] {
  const index = value as { version: number; plugins: MarketListing[] }
  check(
    index?.version === 1 && Array.isArray(index.plugins) && index.plugins.length <= 512,
    "不支持的市场索引",
  )
  const ids = new Set<string>()
  return index.plugins.map((item) => {
    check(
      item && typeof item.id === "string" && identifier.test(item.id) && !ids.has(item.id),
      "市场插件 ID 无效或重复",
    )
    const { id, source, name, description, tags } = item
    ids.add(id)
    check(
      field(name, 80) &&
        field(description, 500) &&
        field(source, 512) &&
        sourceURL(source).href === source &&
        Array.isArray(tags) &&
        tags.length <= 12 &&
        tags.every((t) => field(t, 32)),
      "无效的市场条目",
    )
    return { id, source, name, description, tags: [...tags] }
  })
}
type Installed = { source?: string; digest?: string; manifest: { version: string } }
type Release = MarketListing & Pick<MarketEntry, "latest" | "error">
type Snapshot = Omit<Marketplace, "entries"> & { entries: Release[] }

function compare(entry: Release, current?: Installed): MarketEntry {
  const installedVersion = current?.manifest.version
  const row = { ...entry, installedVersion }
  if (current && !sameSource(current.source, entry.source)) return { ...row, status: "conflict" }
  if (!entry.latest) return { ...row, status: "unavailable" }
  if (!current) return { ...row, status: "available" }
  if (entry.latest.digest === current.digest) return { ...row, status: "installed" }
  const order = compareVersions(current.manifest.version, entry.latest.version)
  return { ...row, status: order > 0 ? "newer" : "update" }
}

export class Catalog {
  private cache?: Snapshot
  private pending?: Promise<Snapshot>
  private previous?: MarketListing[]
  constructor(
    private packages: Packages,
    private owner: AbortSignal,
  ) {}
  private async read(): Promise<Snapshot> {
    let index: Marketplace["index"] = "github"
    let items: MarketListing[]
    try {
      items = parseIndex(
        await this.packages.marketIndex(AbortSignal.any([this.owner, AbortSignal.timeout(4500)])),
      )
      this.previous = items
    } catch {
      this.owner.throwIfAborted()
      items = this.previous ?? parseIndex(bundled)
      index = this.previous ? "cached" : "bundled"
    }
    const entries: Release[] = items.map((item) => ({ ...item }))
    const signal = AbortSignal.any([this.owner, AbortSignal.timeout(12000)])
    let cursor = 0
    const worker = async () => {
      while (cursor < entries.length) {
        const entry = entries[cursor++]!
        try {
          signal.throwIfAborted()
          const { manifest, digest } = await this.packages.preview(entry.source, signal)
          check(entry.id === manifest.id, "清单 ID 与索引不匹配")
          entry.latest = { version: manifest.version, digest }
          entry.name = manifest.name
          if (manifest.description.trim()) entry.description = manifest.description
        } catch (e) {
          this.owner.throwIfAborted()
          entry.error = signal.aborted
            ? "检查超时，请重试"
            : e instanceof Error
              ? e.message
              : "清单不可用"
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(6, entries.length) }, worker))
    return (this.cache = { index, entries, checkedAt: Date.now() })
  }
  async search(
    lookup: (id: string) => Installed | undefined,
    { query = "", refresh = false } = {},
  ): Promise<Marketplace> {
    check(
      typeof query === "string" && query.length <= 120 && typeof refresh === "boolean",
      "无效的市场查询",
    )
    this.owner.throwIfAborted()
    const ttl =
      this.cache?.index === "github" && !this.cache.entries.some((e) => e.error) ? 300000 : 30000
    const snapshot =
      !refresh && this.cache && Date.now() - this.cache.checkedAt < ttl
        ? this.cache
        : await (this.pending ??= this.read().finally(() => {
            this.pending = undefined
          }))
    const entries = snapshot.entries
      .filter(marketFilter(query))
      .map((entry) => compare(entry, lookup(entry.id)))
    return structuredClone({ ...snapshot, entries })
  }
}
