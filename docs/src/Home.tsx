import type { ReactNode } from "react"
import { HomeLayout } from "fumadocs-ui/layouts/home"
import { Card, Cards } from "fumadocs-ui/components/card"
import {
  CodeBlock,
  CodeBlockTab,
  CodeBlockTabs,
  CodeBlockTabsList,
  CodeBlockTabsTrigger,
} from "fumadocs-ui/components/codeblock"
import { SiteProvider, nav, links, type SiteProps } from "./SiteProvider"
import { siteLink } from "./links"

const repo = "https://github.com/Jel1ySpot/pi-bot"
const topics = [
  {
    event: "bot.message",
    title: "接入消息平台",
    slug: "bots",
    text: "用适配器收发消息，处理图片、语音、文件和引用回复。",
  },
  {
    event: "model.generate",
    title: "调用模型",
    slug: "models",
    text: "配置多个模型提供方，在每轮调用前调整提示词、上下文和参数。",
  },
  {
    event: "tool.call",
    title: "Skill 与 MCP",
    slug: "capabilities",
    text: "给 Chat 和 Agent 加载技能，指定每轮可以调用的工具。",
  },
]

type Examples = { reply: ReactNode; model: ReactNode; timer: ReactNode }
type Props = SiteProps & Examples & { version: string; description: string }

function Samples({ reply, model, timer }: Examples) {
  const tabs = [
    { label: "回复消息", code: reply },
    { label: "调用模型", code: model },
    { label: "定时任务", code: timer },
  ]
  return (
    <CodeBlockTabs defaultValue={tabs[0]!.label} className="samples">
      <CodeBlockTabsList aria-label="插件示例">
        {tabs.map(({ label }) => (
          <CodeBlockTabsTrigger key={label} value={label}>
            {label}
          </CodeBlockTabsTrigger>
        ))}
      </CodeBlockTabsList>
      {tabs.map(({ label, code }) => (
        <CodeBlockTab key={label} value={label}>
          <CodeBlock title="src/index.ts" data-line-numbers>
            {code}
          </CodeBlock>
        </CodeBlockTab>
      ))}
    </CodeBlockTabs>
  )
}

export function Home({ version, description, reply, model, timer, ...site }: Props) {
  return (
    <SiteProvider {...site}>
      <HomeLayout
        nav={nav}
        links={[{ text: "开发指南", url: siteLink("/docs") }, ...links]}
        githubUrl={repo}
        className="landing"
      >
        <div className="home-wrap">
          <section className="hero">
            <div>
              <div className="heading">
                <h1>Pi Bot</h1>
                <a className="version" href={repo + "/releases/latest"}>
                  v{version} ↗
                </a>
              </div>
              <p className="tagline">事件驱动的 AI 机器人框架</p>
              <p className="summary">{description}</p>
              <div className="buttons">
                <a href={siteLink("/docs/start")}>
                  快速开始 <span aria-hidden>→</span>
                </a>
                <a href={siteLink("/docs/first")}>开发插件</a>
              </div>
            </div>
            <Samples reply={reply} model={model} timer={timer} />
          </section>
          <Cards className="topics">
            {topics.map(({ event, title, slug, text }) => (
              <Card
                key={slug}
                href={siteLink("/docs/" + slug)}
                description={text}
                title={
                  <>
                    <span className="signature">
                      <code>{event}</code>
                      <span aria-hidden>→</span>
                    </span>
                    {title}
                  </>
                }
              />
            ))}
          </Cards>
          <footer>
            <span>Pi Bot 开发文档</span>
            <div>
              <a href={siteLink("/docs/development")}>本地调试</a>
              <a href={repo + "/releases/latest"}>下载发布包</a>
              <a href={siteLink("/llms-full.txt")}>llms-full.txt</a>
              <a href={repo + "/issues"}>反馈问题 ↗</a>
            </div>
          </footer>
        </div>
      </HomeLayout>
    </SiteProvider>
  )
}
