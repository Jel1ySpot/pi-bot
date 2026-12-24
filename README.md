# Pi Bot

基于 TypeScript 的单用户本地机器人工作台。宿主和模型调用都在 NanoJS 进程中运行。聊天、模型提供方、平台接入和业务逻辑通过事件通信。

[文档主页](https://jel1yspot.github.io/pi-bot/) · [开发指南](https://jel1yspot.github.io/pi-bot/docs/) · [插件 API](https://jel1yspot.github.io/pi-bot/docs/context/) · [LLM 文档](https://jel1yspot.github.io/pi-bot/llms-full.txt) · [下载发布包](https://github.com/Jel1ySpot/pi-bot/releases/latest)

## 构建 NanoJS 可执行文件

在 WSL 或 Linux 中准备 Node.js 26、npm 和 [njx](https://jel1yspot.github.io/nanojs/docs/)。首次构建会下载固定版本的 NanoJS 0.1.6 Full 和构建工具。插件可使用 WebAssembly SIMD。

```bash
npm ci
npm run build
./dist-nano/pi-bot --data_path "$HOME/.local/share/pi-bot-nano" --port 3210
```

可执行文件包含 NanoJS、模型引擎、WebUI 和插件初始化器。运行时无需另装 JavaScript 环境。模型推理请求直接发送给配置的服务。执行 `npm run test:nano` 可在空 PATH 下验证独立运行。迁移旧数据前请先备份并查看[启动指南](docs/content/docs/start.mdx)。

## 从发布包运行

解压匹配 CPU 架构的 Linux 发布包，在解压目录执行以下命令。附带的静态文档也可用 Node.js 26 本地预览。

```bash
./pi-bot --data_path "$HOME/.local/share/pi-bot-nano" --port 3210
# 可选，在另一终端预览文档
node docs/serve.ts
```

访问 [Pi Bot](http://127.0.0.1:3210)，输入数据目录中首次启动生成的 `access.key`。如已设置 `PI_BOT_KEY`，使用该环境变量的值。默认的 `local/echo` 只回显消息。打开「模型 → 配置服务 → 添加提供方」，选择提供方预设或自定义地址和 API 格式。确认目标服务后填写密钥，选择模型并保存。支持并用多个提供方、自动获取模型列表和高级生成参数。专用平台的授权或外部运行时需要另行准备。

内置 `mcp-server` 默认在 `http://127.0.0.1:3210/mcp` 提供 Streamable HTTP。用 `Authorization: Bearer <访问密钥>` 调用 [Client 的全部操作](docs/content/docs/client.mdx)，包括安装和运行插件。不使用时可在插件页停用「MCP 服务端」。插件可通过 [ctx.route](docs/content/docs/context.mdx) 注册受保护的 Web 路由。

**信任边界**。仅监听 IPv4 回环地址，所有持有访问密钥的客户端都有完整管理权限。请勿直接对公网开放。插件代码和宿主拥有相同的文件、网络及插件管理权限。清单摘要和文件校验不能代替代码审查。插件配置密钥在 SQLite 中明文保存，请限制数据目录权限，停机后整体备份。每个目录同时只能由一个实例使用。

## 通过适配器聊天

内置「消息中心」默认启用。安装并配置 Bot 适配器后，在侧栏选择消息中心、Bot 和联系人即可直接聊天。支持图片、语音录制与上传、视频、文件、表情、@、引用和适配器声明的扩展消息。每个 Bot 在本机保留最近 5000 条消息，内嵌附件共享 256 MiB 编码数据配额。停用消息中心会停止记录。详情见[通用消息段](docs/content/docs/bots.mdx)。

打开「插件 → 插件市场」，搜索 [OneBot v11](https://github.com/Jel1ySpot/pi-bot-onebot) 或 [QQ 官方机器人](https://github.com/Jel1ySpot/pi-bot-qbot)。确认来源与摘要后安装，点「管理」配置并启用。点「检查更新 → 可更新」可查看并逐个确认升级。市场收录信息见[主仓库索引](marketplace/index.json)。

使用 Pi Bot v0.7.0 或更高版本时，可在插件市场搜索并安装[指令前置](https://github.com/Jel1ySpot/pi-bot-command)。启用后，向已连接的 Bot 发送 `/help` 查看业务插件注册的指令。

也可以在「安装插件 → GitHub 安装」中粘贴 [OneBot v11 安装清单](https://raw.githubusercontent.com/Jel1ySpot/pi-bot-onebot/main/dist/manifest.json)或其他可信清单地址。

## Skill 和 MCP

「设置 → Skills」可填写内联指令，也可以使用 `<data_path>/storage/skills/<name>/SKILL.md`。MCP 支持 stdio 和 Streamable HTTP，默认停用。在「设置 → MCP」添加可信服务后从插件页启用。stdio 命令会以当前用户权限运行。

在「设置 → Chat」和「设置 → Agent」分别选择要使用的技能及工具，两组默认都为空。每次请求可用 `skills` 和 `tools` 覆盖，传空数组即可关闭。模型可自动调用选中的工具，结果会发送给模型。详见[能力选择与上下文注入](docs/content/docs/capabilities.mdx)。

## 更新主程序

在「设置 → 应用设置 → Pi Bot 主程序」点「检查更新」。查看 GitHub 发布说明，备份数据后点「更新并重启」。服务会校验匹配当前 Linux 架构的发布包，保留上一版可执行文件，沿用原端口和数据目录重启。重启会中断进行中的任务，需要重新登录。早期版本需先手动部署一次带更新入口的版本。详见[更新与恢复](docs/content/docs/start.mdx)。

## 从源码开发

```bash
npm ci
npm run check
npm test
npm run dev -- --data_path "$HOME/.local/share/pi-bot"
```

开发命令会构建可执行文件并监听 src 和 web 变更。修改代码后会自动重建并重启。常规启动用 `npm run start`。也可通过 `DATA_PATH` 和 `PORT` 设置目录与端口，默认使用 `./data`、3210。命令行参数优先。

首次发布前执行 `npm --prefix docs ci` 安装文档依赖。`npm run release` 先做类型检查和测试，再生成带校验文件的 ZIP。压缩包包含 NanoJS 可执行文件、SDK 源码、构建好的前端与文档、说明、依赖许可、插件打包脚本和示例插件。

## 开发插件

打开「插件 → 安装插件 → 开发调试」，输入 `my-plugin`，复制弹窗里的命令和配置。在 WSL 使用 Node.js 22.12+ 和 npm 执行以下步骤。

```bash
npm create --registry=http://127.0.0.1:3210/npm/ pi-bot-plugin@latest -- my-plugin
cd my-plugin
# 将弹窗里的 PI_BOT_URL 和 PI_BOT_TOKEN 写入 .env.local
npm install
npm run dev
```

当前 Pi Bot 实例提供模板和 SDK。保存源码或资源后，Vite 会将新版本发送到宿主，工作台自动重载扩展。插件拥有宿主权限，请保护令牌。调试、撤销令牌和正式打包见 [Vite 开发指南](docs/content/docs/development.mdx)。

参考[架构与维护指南](AGENTS.md)和[共享 Client API](docs/content/docs/client.mdx)。服务端插件的 `ctx.client`、浏览器组件的 `api.client` 和 WebUI 使用同一个异步接口，覆盖聊天、模型、插件管理、统一配置与插件操作。`await ctx.client.settings.list()` 列出应用及所有插件的脱敏配置。只运行机器人时执行 `./dist-nano/pi-bot --headless --data_path "$HOME/.local/share/pi-bot"`，不需要前端资源或 HTTP 服务。

[SDK](src/sdk.ts) 定义接口。每个插件默认导出一个对象，在 `setup(ctx)` 注册事件、模型、适配器和 UI。可选的 `mount` 在浏览器挂载页面或组件。用 `ctx.signal` 和 `ctx.dispose` 清理外部资源。

```ts
ctx.on("bot.message", async (msg, { signal }) => {
  if (!msg.text.startsWith("/ask ")) return
  const answer = await ctx.request("model.generate", {
    model: "local/echo",
    messages: [{ role: "user", content: msg.text.slice(5) }],
  }, signal)
  await msg.reply(answer, { quote: true })
})
```

`ctx.on` 与 `ctx.emit` 用于广播，`ctx.handle` 与 `ctx.request` 用于单一响应，`ctx.use` 可拦截两种分发。`ctx.plugins` 与管理页共用安装、配置、热更新、启停和卸载逻辑。生命周期事件包括 `app.ready`、`app.stopping` 和 `plugin.*`。

```bash
npm run pack:plugin -- examples/notes dist-plugins/notes
```

发布包内的 `plugins/` 已包含打包好的 Telegram、Ask 和便签插件。把单个插件目录内的 `manifest.json`、`plugin.cjs` 及可选的 `assets/` 发布到 GitHub。将 GitHub Raw 的 HTTPS 清单链接粘贴到「插件 → 安装插件」，确认摘要后配置并启用。

## 文档站

```bash
cd docs
npm ci
npm run build
npm run serve
```

打开[开发指南](http://127.0.0.1:4321/docs)。Fumadocs + Astro 同时构建 HTML、每页 Markdown、`/llms.txt` 和 `/llms-full.txt`。附带的文档服务还支持发送 `Accept: text/markdown` 获取同地址的 Markdown。静态托管时直接访问 `.md` 文件。

- [开发起步](docs/content/docs/first.mdx) · [GitHub 发布](docs/content/docs/publish.mdx)
- [适配器与消息](docs/content/docs/bots.mdx) · [事件与中间件](docs/content/docs/events.mdx)
- [生命周期](docs/content/docs/lifecycle.mdx) · [WebUI 扩展](docs/content/docs/webui.mdx)
- [递归配置和类型推导](docs/content/docs/settings.mdx) · [会话上下文](docs/content/docs/memory.mdx) · [定时任务](docs/content/docs/schedule.mdx)
- [Context](docs/content/docs/context.mdx) · [PluginManager](docs/content/docs/manager.mdx) · [Manifest](docs/content/docs/manifest.mdx)
