import { RootProvider } from "fumadocs-ui/provider/astro"
import { navigate } from "astro:transitions/client"
import { useFumadocsLoader, type SerializedPageTree } from "fumadocs-core/source/client"
import { DocsLayout } from "fumadocs-ui/layouts/docs"
import {
  DocsPage,
  DocsDescription,
  DocsTitle,
  MarkdownCopyButton,
} from "fumadocs-ui/layouts/docs/page"
import type { TOCItemType } from "fumadocs-core/toc"
import type { ReactNode } from "react"
import {siteLink} from "./links"
type Props = {
  tree: SerializedPageTree
  pathname: string
  params: Record<string, string | undefined>
  title: string
  description?: string
  toc: TOCItemType[]
  children?: ReactNode
  url: string
}
export function Shell({ tree, pathname, params, title, description, toc, children, url }: Props) {
  const data = useFumadocsLoader({ tree })
  return (
    <RootProvider
      pathname={pathname}
      params={params}
      navigate={navigate}
      search={{ enabled: false }}
    >
      <DocsLayout
        tree={data.tree}
        nav={{ title: "Pi Bot · 开发文档", url: siteLink("/docs") }}
        links={[
          { text: "插件 API", url: siteLink("/docs/context") },
          { text: "LLMs", url: siteLink("/llms.txt"), external: true },
        ]}
      >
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
    </RootProvider>
  )
}
