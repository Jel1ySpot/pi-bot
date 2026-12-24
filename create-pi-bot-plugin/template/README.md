# Pi Bot 插件

把开发插件弹窗提供的两行配置复制到本目录的 `.env.local`。在 Node.js 22.12+ 环境运行 `npm install` 和 `npm run dev`。在工作台侧栏打开插件页，修改 `src/index.ts` 或 `assets/tip.txt` 并保存。终端显示同步结果。改动 `.env.local`、`manifest.json` 或 Vite 配置也会重新构建。

开发模式通过 Vite 构建单个 CommonJS 包 `plugin.cjs` 并内嵌源码映射。服务端与浏览器分别运行 setup 和 mount。调试期间可用浏览器开发者工具设置断点。不要将令牌或其他凭据放入源码、清单、资源或 VITE_ 环境变量。

运行 `npm run check` 检查类型，`npm run build` 生成正式的 `dist/`。发布时只上传 dist 中的清单、JS 和资源目录。开发插件与宿主同权限，调试结束后请在工作台撤销令牌。
