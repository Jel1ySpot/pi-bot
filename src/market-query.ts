import type { MarketListing } from "./sdk"

export function marketFilter(query: string) {
  const words = query.trim().toLowerCase().split(/\s+/)
  return (item: MarketListing) => {
    const text = [item.id, item.name, item.description, ...item.tags, item.source.split("/")[3]]
      .join(" ")
      .toLowerCase()
    return words.every((word) => text.includes(word))
  }
}

// GitHub owner and repository names ignore case. Branches and file paths do not.
export function sameSource(a: string | undefined, b: string) {
  const key = (s: string) =>
    s
      .split("/")
      .map((part, i) => (i === 3 || i === 4 ? part.toLowerCase() : part))
      .join("/")
  return a !== undefined && key(a) === key(b)
}
