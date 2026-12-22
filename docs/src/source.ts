import { getCollection } from "astro:content"
import { llms, loader } from "fumadocs-core/source"
import { toFumadocsSource } from "@fumadocs/astro/source"
import { siteLink } from "./links"
export const source = loader(
  toFumadocsSource(await getCollection("docs"), await getCollection("meta")),
  { baseUrl: siteLink("/docs") },
)
export const searchIndex = source.getPages().map(({ url, data }) => ({
  url,
  title: data.title,
  description: data.description ?? "",
}))
export const markdown = llms(source, {
  renderPage: async (page) =>
    ["# " + page.data.title, page.data.description, await page.data.getText("processed")]
      .filter(Boolean)
      .join("\n\n")
      .replace(/\]\((\/[^)\s]+)\)/g, (_, href) => "](" + siteLink(href) + ")"),
})
