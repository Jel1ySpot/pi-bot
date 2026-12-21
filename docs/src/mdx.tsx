import components from "fumadocs-ui/mdx"
import { DocsBody } from "fumadocs-ui/layouts/docs/page"
import type { ComponentProps } from "react"
import { siteLink } from "./links"
function Link({href, ...props}: ComponentProps<typeof components.a>) {
  return <components.a {...props} href={href && siteLink(href)} />
}
export default { ...components, a: Link, wrapper: DocsBody }
