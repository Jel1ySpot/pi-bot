import { defineCollection } from "astro:content"
import { pageLoader, metaLoader } from "@fumadocs/astro/loaders"

export const collections = {
  docs: defineCollection({ loader: pageLoader() }),
  meta: defineCollection({ loader: metaLoader() }),
}
