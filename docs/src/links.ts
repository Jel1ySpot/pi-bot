export const base = import.meta.env.BASE_URL.replace(/\/$/, "")

export function siteLink(href: string) {
  return href === "/" || /^\/(?:docs(?:[/.#?]|$)|llms(?:-full)?\.txt)/.test(href)
    ? base + href
    : href
}
