import { getCollection } from "astro:content"
import { llms, loader } from "fumadocs-core/source"
import { toFumadocsSource } from "@fumadocs/astro/source"
export const source = loader(
  toFumadocsSource(await getCollection("docs"), await getCollection("meta")),
  { baseUrl: "/docs" },
)
export const markdown = llms(source, {
  renderPage: async (page) =>
    ["# " + page.data.title, page.data.description, await page.data.getText("processed")]
      .filter(Boolean)
      .join("\n\n"),
})
