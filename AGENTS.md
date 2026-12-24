# Pi Bot 架构与维护指南

Pi Bot 是运行在 NanoJS 上的 TypeScript 单用户插件宿主。开发、验证和打包在 WSL 中进行。宿主负责稳定的协议、作用域、存储和调度。模型、平台接入、对话策略和业务逻辑用插件实现。修改架构时同步更新本文件、`src/sdk.ts` 和 `docs/content/docs/` 下的中文文档。

- `scripts/nano.ts` 使用 Node.js、esbuild 和 tar 预打包 WebUI、初始化器和宿主，再由 `njx build` 生成包含 NanoJS 0.1.6 Full 的 `dist-nano/pi-bot`。执行 `npm run test:nano` 验证独立部署、取消、插件重载、MCP 与模型调用。升级运行时须复测 WebAssembly SIMD 和多层 AbortSignal 的取消传播。
- `src/platform.ts`、`src/sqlite.ts` 使用 NanoJS 的 Node 兼容接口。模型引擎 `src/provider-engine.ts` 在宿主进程内直接加载 `@earendil-works/pi-ai` 各协议模块，`src/ollama.ts` 直接处理 Ollama 流。禁止将模型请求转交给外部运行时。附加兼容地址在 `src/model-presets.json` 中维护，变更时保留许可和鉴权边界。Node.js 只用于开发、打包、测试与文档。
- 独立 WebUI 宿主通过内置 `webui` 的 `update-status`、`check-update`、`install-update` 操作管理主程序更新。`src/update.ts` 通过 `ctx.fetch` 查询主仓库 GitHub Release，绑定确认过的版本和 SHA-256，只读取同平台 ZIP 中的主程序。后台下载随插件作用域取消。`src/executable.ts` 试运行 `--version`，保留同目录 `.previous` 后原子替换。`src/main.ts` 关闭服务和 Runtime，再用原参数和环境 execve，捕获到启动失败时尝试恢复上一版。不得接受客户端提供的下载地址、文件路径或命令。用 `scripts/test-update.ts` 在临时目录验证跨版本升级。

## 依赖方向

```text
服务端插件 setup(ctx) ── ctx.client ── localClient ───┐
                                                    ├─ Runtime / Chat / Settings / Plugins
WebUI 与 mount ── httpClient ── HTTP ── handleApi ──┘           │
                                                           Bus ⇄ 插件
```

- `src/sdk.ts` 定义插件、事件、配置推导、会话与异步 `Client` 契约。服务端插件拿到 `ctx.client`，浏览器插件拿到 `api.client`，WebUI 使用同一接口。插件还可用同步查询等进程内便捷方法。
- `src/client.ts` 绑定实际服务与调用者的取消信号。`src/http.ts` 将允许的请求委托给 Client，负责响应编码和取消。`src/remote.ts` 把 fetch 和 NDJSON 解码封装成 Client。新增业务能力先定义公共接口，再接入本地和 HTTP 两端，为两端跑同一份契约测试。
- `src/runtime.ts` 可以直接构造、启动和关闭，不依赖 HTTP、React 或构建后的页面。`src/main.ts` 解析参数，`src/server.ts` 组装默认实例、监听回环地址并提供静态资源。禁止在核心服务中构造 HTTP 响应、读取 DOM 或维护页面路由。
- `web/api.ts` 是前端接入点。组件通过 Client 调用业务操作。页面导航、主题、草稿、选中状态属于浏览器。插件通过 `ctx.ui` 声明扩展，`web/extensions.tsx` 按插件运行版本加载 `mount`，切换时清理挂载点。`src/server.ts` 给 `plugin.cjs` 加上局部 `module`、`exports` 和 ESM 默认导出后供浏览器导入。浏览器可调用插件的 `action`，服务端必须校验参数。
- `web/dashboard.tsx` 是工作台默认首页，对话与历史在「AI 对话」中。内置 `webui` 的 `monitor` 操作由 `src/monitor.ts` 提供，每 5 秒采集主机 CPU 和内存，作用域内最多保留 181 个样本，停止时清理定时器。进程指标按需读取。浏览器用 `client.state()` 的往返耗时显示接口延迟。
- `src/logs.ts` 为每个 Runtime 管理 `logs/pi-bot.log`，插件用作用域内的 `ctx.log.debug/info/warn/error` 写文本。禁止记录凭据、原始异常、请求体和聊天内容。按 `$app.logging` 过滤等级，按 UTF-8 字节数和主机本地日期轮换，按日期清理备份，关闭时清理定时器。内置 `webui` 的 `logs` 操作只接受主文件末尾条数，禁止传入路径或读取备份。`web/logs.tsx` 在最近 N 条中按等级和插件筛选，参见 `tests/logs.test.ts`。
- 插件可选的 `manifest.icon` 必须指向 `files` 声明的 `assets/` 图片。`pluginIcon` 同时校验旧清单。已登录用户可按图标文件摘要读取当前安装的图标，停用后仍可显示。其余资源仍要求对应运行版本。用 `img` 显示，禁止把插件 SVG 注入 DOM。

- `src/auth.ts` 在 HTTP 入口校验共享访问密钥，`PI_BOT_KEY` 优先，未配置时生成或读取数据目录的 `access.key`。禁止在日志、URL、快照和浏览器存储中写入访问密钥。WebUI 用密钥交换短期 HttpOnly 会话，独立 Client 用 Bearer。保留公开静态资源、初始化器和开发令牌独立鉴权的上传入口。
- `ctx.route(method, path, handler)` 在 setup 注册精确路径。仅就绪作用域参与匹配，宿主先鉴权、删除凭据头，再传入 Request、绑定请求和作用域的 Client 与取消信号。默认启用的 HTTP 插件 `src/mcp-server.ts` 在 `/mcp` 提供 Streamable HTTP，要求 Bearer，覆盖完整 Client。新增 Client 方法时同步工具、参数校验与 `tests/mcp-server.test.ts`。连接外部服务的 `src/mcp.ts` 独立运行。

## 事件与消息流

- `settings` 挂载点由两个配置入口共用，`position: "before"` 放在通用表单字段之前。仅同步尚未编辑的外部变更。账号授权等流程由插件在服务端保存密钥，WebUI 不依赖特定平台。

- `src/bus.ts` 为每个插件创建独立作用域。只有 setup 成功的监听器参与分发。`emit/on` 并行广播，所有监听器结束后汇总异常。`request/handle` 选择按注册顺序第一个接受数据的处理器。两者都先走 `use` 中间件，优先级高的在外层，`next(replacement?)` 最多调用一次。
- `ctx.events.register<T, R>(name)` 在当前作用域注册事件，返回绑定本插件身份和信号的接口，与按名称分发共用 Bus。`ctx.events.list()` 只列出本实例就绪插件显式注册的名称。多个插件可注册同名事件，最后一个作用域停止后移除。类型由开发者在各自代码中声明，宿主不加载插件类型文件。参见 `tests/bus.test.ts`。
- 事件通道的 `subscribers()` 只返回已就绪的 `on` 监听器所属插件 ID。`emitTo(id, ...)` 仅筛选最终接收者，保留原有中间件和取消机制。需要在插件启动时收集声明的服务可在自身 `plugin.started` 时遍历订阅方，其他插件启动时只联系新实例，停止时释放对应声明。
- `ctx.setMiddlewarePolicy` 设置插件发出事件时的默认规则。`src/middleware.ts` 校验按插件 ID 和事件名选择的 `middleware`，`src/bus.ts` 在分发前提取并快照规则，用每条 Bus 独立的 AsyncLocalStorage 在活动的嵌套调用间取交集，分发完成后清理。只过滤可选 `use`（含 `beforeModel` 和 `context`），保留 `on`、`handle`、上下文校验与 Agent 工具循环。仅宿主协议步骤使用 `protocolStage`，不得根据插件 ID 或优先级绕过筛选。Chat 和记忆须将同一规则用于媒体解析和生成。默认策略随插件作用域清理，不写入历史、模型参数或插件配置。
- 传播 `meta.signal` 给嵌套请求和外部 I/O。事件默认超时 180 秒。取消不会强制终止忽略信号的第三方代码。
- `ctx.bot(id, send)` 返回接收函数。适配器归一化外部消息后广播 `bot.message`。业务插件可请求 `model.generate` 后调用 `msg.reply(text, { quote: true })`。回复通过 `bot.send` 按 bot ID 路由，保留频道和话题。参见 `examples/telegram` 和 `examples/responder`。
- `src/chat.ts` 统一持久化会话、限制单会话并发、处理停止与重试。发送经 `chat.send` → 内置 Chat 插件 → `model.generate`。中间件可修改请求和结果。流式回调只传增量，最终返回完整文本。仅完成的消息进入后续上下文。
- 需要 JSON 对象的插件在单次 `model.generate` 或 `model.step` 的 `options.response_format` 传入 `{ type: "json_object" }`，同时在提示词中明确返回 JSON。模型服务仅为 Chat Completions 映射该字段，独立 OpenAI 兼容插件同样支持。修改时覆盖纯文本、多模态、工具循环与未设置该选项的请求，避免全局开启。
- Chat、Agent 和插件记忆通过 `userMessage(input)` 接收字符串、消息段数组或 Bot 消息。`src/multimodal.ts` 通过 `bot.media` 解析平台引用，Chat 和记忆保存解析后的消息段，重试与工具循环复用。模型调用前再次校验上下文。带段的消息以 `segments` 为准，`content` 是文本摘要。内置提供方只在 `src/model-content.ts` 中映射协议，禁止将原始事件、平台引用或未支持的附件占位符作为模型输入。新增格式时覆盖 `tests/multimodal.test.ts` 的真实请求体测试。
- `src/builtins.ts` 提供默认 Chat、本地回显和独立 OpenAI 兼容服务。`src/providers.ts` 与 `src/discovery.ts` 负责模型目录、自定义服务、模型发现和高级参数。模型 ID 按首个斜线拆分为 `provider/modelname`，提供方 ID 全局唯一。新增格式检查模型库的 KnownApi 覆盖和离线测试。

- `ctx.bot(id, send, options?)` 可选注册状态和联系人查询。按 ID 路由 `bot.status` 和 `bot.contacts`，旧适配器默认无通讯录。发送成功后 Runtime 广播 `bot.sent` 及可选的回执 ID，发送失败时不广播，观察者失败不改变发送结果。入站可提供 `authorName`、`channelName` 和 `quote`。位于相邻仓库的 OneBot v11 适配器仅依赖 SDK。
- `src/segments.ts` 定义消息段、`h` 构造函数、摘要及校验，通过 SDK 导出并随初始化器分发。富消息以有序 segments 为准，text 是纯文本回退，quote 独立。适配器通过 status 声明可发送类型、表情、贴纸、表单与媒体选项。`h.sticker(id, name, src)` 和 `h.sticker(src, name?)` 通过图片附件链路展示和传给模型，只有 ID 的贴纸使用文字摘要。QQ 的 `faceType=6` 和对应图片由相邻适配器合为一段。按 ID 路由 `bot.members`、`bot.media` 和 `bot.expand`。平台类型用带命名空间的 custom 段，由适配器校验与转换。
- 内置 `bot-inbox` 位于 `src/inbox.ts`，用 `bot.message` 和 `bot.sent` 记录本地消息。每个 Bot 最多 5000 条，按频道和话题分组，SQLite 位于插件的 dataPath。不存 raw，不进入 AI 聊天历史。内嵌媒体单独保存并级联清理，编码后总额 256 MiB，按会话、序号和段位置读取。单条内嵌附件总量最多 8 MiB，HTTP action JSON 上限 12 MiB。`web/extensions.tsx` 根据内置来源、插件 ID 和扩展 ID 挂载随 WebUI 编译的页面，按运行版本销毁。外部插件通过原生 `import()` 挂载。`web/inbox.tsx` 和 `web/segments.tsx` 使用共享 Client 操作。远程媒体由用户主动加载，卡片内容按文本显示，禁止在页面或宿主中添加平台协议分支。

## Skill、工具与上下文

- `src/capabilities.ts` 在作用域中注册 `ctx.skill` 和 `ctx.tool`，目录只包含就绪插件的元数据。完整 ID 为 `插件 ID/本地 ID`。通过 `client.capabilities()` 发现，执行通过 `skill.read` 和 `tool.call`。工具参数经 JSON Schema 校验。工具调用时校验运行版本，阻止重载后的工具接手旧调用。
- `src/skills.ts` 提供内联指令和 `storage/skills/<name>/SKILL.md` 加载。`src/mcp.ts` 通过 stdio 或 Streamable HTTP 将 MCP 工具映射为 `mcp/<服务>/<工具>`。两者都不导入 Chat 或 Agent，也不决定模型能使用哪些能力。stdio 进程与宿主同权限。
- `src/consumer.ts` 为 Chat 和 Agent 分别注册选择项。调用方通过 `skills` 和 `tools` 指定完整 ID，缺省继承当前消费者的默认值，空数组显式关闭。两者初始为空。直接请求 `model.generate` 不继承任何消费者偏好。Skill 只提供指令，无法隐式授予工具权限。
- `src/rounds.ts` 在普通 `model.generate` 中间件之后以优先级 -10000 保存请求基线。每次模型调用从基线复制消息、选项与能力选择，运行 `model.prepare`（`ctx.beforeModel`），按需加载 Skill，再运行 `context.prepare`（`ctx.context`），最后重新校验消息和附件。两个钩子都能修改 messages、tools、skills、model 和 options，按优先级串行合并。保留旧的消息数组返回值及 `context.prepare` 事件输出。修改只对本轮生效。独立 `model.step` 也执行准备流程，内置 Agent 已准备的步骤只执行一次。
- 优先级 -20000 的 `src/agent.ts` 中间件仅在首轮选中工具时进入循环。每轮按最终选择重建工具定义，整次生成固定工具别名与首次选择的 revision。按当前定义检查模型调用，再依次请求 `tool.call`。`StepRequest.history` 保存跨模型可用的调用与结果，切换模型不转交 `previous.state`。`src/provider-engine.ts` 每轮重建输入消息和参数，只复用原生工具交互记录。修改时覆盖 `tests/rounds.test.ts`、`tests/capabilities.test.ts` 和 `tests/multimodal.test.ts` 的组合、隔离、取消、热重载及实际请求体测试。

## 插件生命周期与数据

- `src/contexts.ts` 为各插件提供 `ctx.contexts`，管理可分叉的模型上下文，独立于 Chat 和 `ctx.memory`。显式保存到 `pi.sqlite` 的 `contexts(owner,name,snapshot)`，按插件 ID 隔离，使用 `node:v8` 序列化，单份最多 32 MiB。快照可能含敏感数据，不进入 Client 快照、日志或 WebUI。
- `src/checkpoint.ts` 定义进程内的 Agent 续跑控制。`ctx.beforeModel` 与 `ctx.context` 的 `draft.fork()` 绑定到注册钩子的插件，默认禁用可选中间件。仅在完整工具批次之间复制历史、别名、运行版本、调用预算及可克隆的提供方状态。`onCheckpoint` 在下一轮前接收独立分支。切换模型只传可移植记录。完成后用 `Message.toolRounds` 保存紧邻该消息之前的工具交互，活动检查点与归档不能重复发送。参见 `tests/contexts.test.ts` 的跨模型分支、重试、持久化和请求体测试。

- 开发插件使用同一个 `PluginManager` 的 `develop/rotateToken/revokeToken/push`。令牌绑定 ID，持久化仅存摘要。GitHub 和开发包共用路径及哈希校验、配置迁移与回滚。首次推送自动启用，后续保留启停状态。开发包只保留当前版本。不要将令牌放入公开快照或日志。
- `client.watchPlugins` 以取消信号控制订阅，初次连接和插件变更后通知调用方重新拉取状态，回滚时也要刷新运行版本。HTTP 只负责编码通知流和 multipart 上传。WebUI 依据运行版本重挂载组件。
- `src/scaffold.ts` 在 `/npm/` 仅提供 `create-pi-bot-plugin` 及本机配套 SDK。发布包与初始化器共用 `scaffoldFiles` 白名单。修改模板后验证 npm 创建、类型检查、Vite 首次同步、代码和资源变更及正式构建。`.env.local` 只由开发脚本读取，不进入构建或发布物。

- `marketplace/index.json` 是主仓库维护的市场索引，随发布包分发。`src/marketplace.ts` 按需从主仓库 main 读取，失败时回退到上次有效索引或内置副本。通过 `Packages.preview` 并发检查各插件的清单和 ID，缓存远程结果，每次查询重新比对本机来源、版本和摘要。`src/market-query.ts` 共享搜索和来源匹配规则。WebUI、插件和 MCP 通过 `plugins.marketplace` 查询，安装和更新仍使用已有管理器并绑定确认过的摘要。新增收录或修改索引格式时更新 `tests/marketplace.test.ts`。
- `src/packages.ts` 校验 GitHub Raw HTTPS 清单、文件路径、大小和 SHA-256。每个目录只有 `manifest.json`、一个入口（默认 `plugin.cjs`，兼容旧版 ESM `plugin.js`）和可选 `assets/`。`scripts/pack.ts` 和 Vite 模板默认生成单文件 CommonJS。Runtime 用 `createRequire` 加载 CJS，在 `setup` 前记录入口模块及其父模块。停用、重载、启动失败和卸载时，先执行插件清理，再按对象身份删除入口的 `require.cache` 项，解除与父模块 `children` 的双向引用。兼容未暴露 `module.parent` 的运行时，不清空其他插件或共享依赖。预览后绑定清单摘要，安装默认停用。插件与宿主同权限，只加载可信代码。
- Runtime 区分持久化定义与当前运行作用域。按插件 ID 互斥变更。启动发出 `plugin.starting` 和 `plugin.started`，启动批次结束发出 `app.ready`。热重载、配置或更新先停止旧作用域，再初始化新实例。失败发出 `plugin.failed` 并尝试恢复旧实例。外部副作用不随回滚撤销。
- 停止时触发 `plugin.stopping`，取消作用域、逆序执行 `ctx.dispose`，再发出 `plugin.stopped`。关机先发 `app.stopping`，终止聊天并逆序停止插件。生命周期观察者有独立超时，观察失败不阻断变更。
- `--data_path` 优先于 `DATA_PATH`，默认 `./data`。每实例独占该目录。`pi.sqlite` 使用 WAL，保存插件定义、KV、聊天、记忆和定时任务。`packages/` 放已验证的版本，`storage/<id>/` 提供给插件。密钥在数据库中明文保存，勿提交数据或在日志中输出凭据。
- `src/settings.ts` 统一处理应用组 `$app` 和插件组。静态字段在 `manifest.settings` 中声明，动态字段在 setup 中通过 `ctx.settings.register` 注册。`defineSettings` 与 `InferSettings` 保留递归类型。表单复用 `web/fields.tsx`。读写使用 `settings.list/get/update/reset`。保存携带 revision 防止覆盖并发修改。快照只返回密钥保留标记，绑定地址改变须重新输入。成功后发出 `settings.changed`。
- `src/proxy.ts` 为每个 Runtime 构造独立的 HTTP 或 SOCKS5 出站代理。`$app.proxy` 保存后对新请求生效，模型、市场下载、HTTP MCP 和服务端插件通过实例的 fetch 发送请求。插件按需读取 `ctx.fetch` 或 `ctx.proxyUrl`，后者可含凭据，禁止写入日志或返回浏览器。Client preferences 排除代理，设置快照对密码脱敏。不要修改全局 fetch、Agent 或进程环境变量。
- `src/memory.ts` 为业务插件隔离持久化上下文，同一会话串行变更。与工作台的聊天记录分开。`src/scheduler.ts` 的 after/at 随作用域取消，命名任务持久化，停用期间暂停，恢复时处理过期任务，执行前领取并删除，最多执行一次。卸载删除该插件的持久化任务。

## 开发与交付

```bash
npm ci
npm --prefix docs ci
npm run check
npm test
npm run build
npm start -- --data_path "$HOME/.local/share/pi-bot" --port 3210
```

- `npm start -- --headless --data_path ./data` 启动已构建的可执行文件，跳过 WebUI 检查和 HTTP 服务。直接嵌入 Runtime 时由调用方负责保持进程运行并在退出前 await close()。
- 修改页面后重建 WebUI。测试用临时数据目录、本地模拟服务和动态端口，覆盖热卸载清理、失败回滚、跨插件调用、密钥脱敏和取消。类型推导测试由 `npm run check` 覆盖。
- `npm run pack:plugin -- examples/notes dist-plugins/notes` 打包插件。示例与公开 SDK 保持一致。
- 文档用 Astro + Fumadocs。编辑 MDX 后在 `docs/` 执行 `npm run build` 和 `npm run serve`。检查 `/docs`、单页 Markdown、`/llms.txt` 和 `/llms-full.txt`。
- `.github/workflows/pages.yml` 将 main 上的文档部署到 GitHub Pages。通过 `DOCS_BASE=/pi-bot` 验证子路径下的页面、静态资源、导航和 Markdown 链接。发布包和本地服务使用默认根路径。
- 分阶段提交。发布时执行 `npm run release`，在 `release/` 用 `sha256sum -c *.sha256` 校验，解压到干净目录验证启动。包包含构建机平台的可执行文件，跨平台需重新构建。
