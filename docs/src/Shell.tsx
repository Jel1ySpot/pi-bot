import { SiteProvider, links, nav, type SiteProps } from "./SiteProvider"
import { useFumadocsLoader, type SerializedPageTree } from "fumadocs-core/source/client"
import { DocsLayout } from "fumadocs-ui/layouts/docs"
import {
  DocsPage,
  DocsDescription,
  DocsTitle,
  MarkdownCopyButton,
} from "fumadocs-ui/layouts/docs/page"
import type { TOCItemType } from "fumadocs-core/toc"
type Props = SiteProps & {
  tree: SerializedPageTree
  title: string
  description?: string
  toc: TOCItemType[]
  url: string
}
export function Shell({ tree, title, description, toc, children, url, ...site }: Props) {
  const data = useFumadocsLoader({ tree })
  return (
    <SiteProvider {...site}>
      <DocsLayout tree={data.tree} nav={nav} links={links}>
        <DocsPage toc={toc}>
          <DocsTitle>{title}</DocsTitle>
          <DocsDescription>{description}</DocsDescription>
          <div className="flex gap-4 items-center pb-4 border-b text-sm">
            <MarkdownCopyButton markdownUrl={url + ".md"} />
            <a href={url + ".md"} data-astro-reload>
              Markdown ↗
            </a>
          </div>
          {children}
        </DocsPage>
      </DocsLayout>
    </SiteProvider>
  )
}
