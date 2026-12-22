import { createContext, useContext, useState, type ReactNode } from "react"
import { navigate } from "astro:transitions/client"
import { RootProvider } from "fumadocs-ui/provider/astro"
import {
  SearchDialog,
  SearchDialogClose,
  SearchDialogContent,
  SearchDialogHeader,
  SearchDialogIcon,
  SearchDialogInput,
  SearchDialogList,
  SearchDialogOverlay,
  type SharedProps,
} from "fumadocs-ui/components/dialog/search"
import { siteLink } from "./links"
import type { searchIndex } from "./source"

export const nav = { title: "Pi Bot", url: siteLink("/") }
export const links = [
  { text: "插件 API", url: siteLink("/docs/context") },
  { text: "LLMs", url: siteLink("/llms.txt"), external: true },
]

const translations = {
  "Search(search trigger)": "搜索文档",
  "Search(search dialog)": "搜索文档",
  "Close Search(search dialog)(aria-label)": "关闭搜索",
  "Open Search(search trigger)(aria-label)": "搜索文档",
  "No results found(search dialog)": "没有找到相关文档",
  "Toggle Menu(home layout header)(aria-label)": "导航菜单",
  "Toggle Theme(theme switcher)(aria-label)": "切换主题",
  "Light(theme switcher)(aria-label)": "浅色",
  "Dark(theme switcher)(aria-label)": "深色",
  "System(theme switcher)(aria-label)": "跟随系统",
  "Copy Text(code block)(aria-label)": "复制代码",
  "Copied Text(code block)(aria-label)": "已复制",
  "Copy Markdown(page actions)": "复制 Markdown",
  "Copied Markdown(page actions)": "已复制 Markdown",
  "On this page(table of contents)": "本页目录",
}

const Pages = createContext<typeof searchIndex>([])

// The static site and the offline release have no search server.
function PageSearch(props: SharedProps) {
  const [search, setSearch] = useState("")
  const query = search.trim().toLowerCase()
  const words = query.split(/\s+/)
  const items = useContext(Pages)
    .filter(({ title, description, url }) => {
      const text = [title, description, url].join(" ").toLowerCase()
      return words.every((word) => text.includes(word))
    })
    .sort(
      (a, b) =>
        Number(b.title.toLowerCase().includes(query)) -
        Number(a.title.toLowerCase().includes(query)),
    )
    .map(({ title, url }) => ({ id: url, type: "page" as const, url, content: title }))
  return (
    <SearchDialog {...props} search={search} onSearchChange={setSearch}>
      <SearchDialogOverlay />
      <SearchDialogContent>
        <SearchDialogHeader>
          <SearchDialogIcon />
          <SearchDialogInput placeholder="搜索文档标题或简介…" />
          <SearchDialogClose />
        </SearchDialogHeader>
        <SearchDialogList items={items} />
      </SearchDialogContent>
    </SearchDialog>
  )
}

export type SiteProps = {
  pathname: string
  params: Record<string, string | undefined>
  index: typeof searchIndex
  children?: ReactNode
}

export function SiteProvider({ index, ...props }: SiteProps) {
  return (
    <Pages.Provider value={index}>
      <RootProvider
        {...props}
        navigate={navigate}
        i18n={{ translations }}
        search={{ SearchDialog: PageSearch }}
      />
    </Pages.Provider>
  )
}
