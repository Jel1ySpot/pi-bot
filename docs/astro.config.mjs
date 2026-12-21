import { defineConfig } from "astro/config"
import tailwindcss from "@tailwindcss/vite"
import fumadocs from "@fumadocs/astro"

export default defineConfig({
  base: process.env.DOCS_BASE || "/",
  integrations: [fumadocs({ components: "./src/mdx.tsx" })],
  vite: { plugins: [tailwindcss()] },
})
