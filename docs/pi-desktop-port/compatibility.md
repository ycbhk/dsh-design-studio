# 视界 × PI-Desktop 移植：兼容性对照与基线

更新时间：2026-12-18（本机 PI-Desktop 0.24.0 / Electron 43.6.0 / Node v24.14.0）

## 1. 基线

- 上游：`OrderG-X/dsh-design-studio`，commit `a66f5f9`（v2.10.0），MIT。
- 本地 Fork：`G:\开发项目\插件\视界设计工作台`（保留上游 git 历史，origin 仍指向上游，创建自己的远端 Fork 后再改）。
- 上游定位：DeepSeek Harness（DSH）右侧栏里的 AI 设计工作台插件，不是独立应用。

## 2. 结论摘要

1. **可以移植，但不能直接安装。** 上游是 Cordis/DSH 插件（`lib/index.js:104-105`：`export const name` / `inject = ['webServer']`，`lib/index.js:479` `apply(ctx)`）；PI-Desktop 插件是独立 Node 进程 + 注入的全局 `pi` + 独立面板/视图窗口（见 `resources/skills/plugin-development.md`）。两者插件模型不同，需要一层适配。
2. **本地预览服务可行。** PI-Desktop 插件主进程就是 Node 进程（内置 `pi.file-manager` 直接用 `node:fs` / `node:child_process`），可用 `node:http` 监听 `127.0.0.1`。探针逻辑用假 `pi` 自测 11/11 通过（见 §4）。
3. **面板访问本机服务要先声明域名。** PI-Desktop 主进程对面板会话装了 `webRequest.onBeforeRequest` 出站策略：除 `file:`/`data:`/`blob:` 等本地 scheme 外，只放行 `manifest.net.domains` 里的主机（精确匹配主机名，接受 IP 字面量）。所以 `http://127.0.0.1:<port>` 必须写进 `net.domains`；清单校验会给出 `net.local-domain` 警告（不是错误）。
4. **最大工作量在 UI 壳。** `lib/client.js` 约 2.18 MB，入口 `window.__ModuleLoader__.load`（`lib/client.js:20`），注入 `['slots','locale','sidebarRight','sidebarRightTabs']`（`lib/client.js:28`），靠宿主提供 React 与侧栏插槽（`lib/client.js:29491-29606`）。PI-Desktop 不提供这些对象，需要写适配壳（建议用 `contributes.views` 右侧视图，或 `ui.panel` 独立窗口）。
5. **14 个设计工具可适配。** 上游工具定义在 `lib/tools/*.js`，通过 `ctx.tools.register/include` 挂载（`lib/tool.js:8-10`）；执行期依赖 `exec.agent.session.id` 和 `ctx.get('attachments')`。PI-Desktop 对应 `pi.agent.registerTool` + 清单 `contributes.agentTools`（`agent.tool.register` 权限），工具上下文提供 `sessionId`、`turnId`、`signal`。
6. **技能可迁移。** `skills/ui-design/` 是 Markdown 文件，可改为 PI-Desktop `contributes.skills`（需 `agent.prompt.inject`，最多 32 个、每个 ≤128 KiB）。
7. **会话事件注入没有对等物。** 上游 `session/event`（`lib/index.js:2981`）、`agent/pre-step`（`lib/index.js:3013`）、`agent/assistant-stream`（`lib/index.js:3051`）和 `lib/auto.js` 的自动打开预览，在 PI-Desktop 只能部分替代（有 `session:turnEnded`、`session:activated`、`composer.suggest` 等）。
8. **不需要自建云端服务器。** 需要的是插件进程内的本机回环 HTTP 服务（原项目已有 `lib/serve.js` 的 `createHub`，`:507`）。云端只在账号、同步、协作、分享、统一 AI 网关时才有必要。

## 3. 逐项对照

| 能力 | 上游（DSH）实现 | PI-Desktop 对应 | 判定 |
|---|---|---|---|
| 插件入口 | Cordis：`lib/index.js:104-105`、`:479`；多行开关见 `cordis.patch.yml` | `main.js` 导出 `onLoad` / `onUnload` / `onPanelInvoke`；可用 ESM（见 §4 事实 2） | 写适配入口 |
| 插件清单 | `package.json` 的 `dsh` / `exports` 字段 + Cordis patch | `manifest.json`（`schemaVersion`、`id`、`name`、`version`、`main`、`contributes`、`permissions`、`net.domains`、`ui` 等） | 重写 |
| HTTP API 路由 | `ctx.webServer.register`（`lib/index.js:2962`），65 条 `/dsh-design-studio/api/*` | 宿主不提供路由 API；插件进程自建 `node:http` 服务 | 改造为本地 HTTP |
| 预览服务器 | `lib/serve.js:507` `createHub`，每屏独立端口给 iframe | 同上，需 `net.domains: ["127.0.0.1", ...]` | 可复用，小改 |
| 侧栏 UI（工作台主体） | `lib/client.js:20` `window.__ModuleLoader__.load`；`:28` 注入 `slots/locale/sidebarRight/sidebarRightTabs`；`:29500`、`:29508` 注册侧栏标签 | `contributes.views`（右侧 WebContentsView，`pi.file-manager` 用法）或 `ui.panel`（独立 BrowserWindow，`file://`、`sandbox: true`、preload 暴露 `window.pluginBridge`） | 需适配壳（主要工作量） |
| 标题栏按钮 / 消息内嵌 UI | `lib/client.js:29592`、`:29598`、`:29606` 注册 `conversation.*` 插槽 | `renderer.extension` + renderer slots（`composerControl`、`userAction`、`assistantAction`、`entryExtra` 等，React 组件） | 部分对等，需改写 |
| 主题 / 语言 | `ctx.locale.register`（`lib/client.js:29475`），`ctx.slots` | `app.getAppearance` + `appearance:changed`；插件自带 i18n；`ui.theme` 可选 | 可适配 |
| 工具（14 个） | `lib/tool.js`：`inject = ['tools']`，`ctx.tools.register/include`；定义在 `lib/tools/*.js` | `pi.agent.registerTool` + `contributes.agentTools`；`execute(args, ctx)`，`ctx` 有 `sessionId` / `turnId` / `signal` | 写适配包装 |
| 技能 `ui-design` | `lib/skill.js`：`ctx.inject(['skills']).registerProvider`，资源在 `skills/ui-design/` | `contributes.skills` + `agent.prompt.inject`（Markdown front matter：`name`、`description`） | 可迁移 |
| 自动打开预览 | `lib/auto.js` + `session/event` | 无 pre-step / 流事件；可用 `session:turnEnded` 近似 | 降级或重做 |
| 设计模式（preset） | `cordis.patch.yml` 里的 `preset-design` | PI-Desktop 无 preset 概念 | 舍弃 |
| 文件读写 | 上游大量 `node:fs`（如 `lib/core.js:17-21`） | 插件进程是 Node，可直接 `node:fs`（`pi.file-manager` 即如此），宿主网关管不到 | 可直接复用 |
| 无头浏览器 | `lib/browser.js` 查找本机 Chrome/Edge，`--remote-debugging-pipe` | 插件进程可 `spawn`/`execFile`（同上） | 可复用，待实测 |
| 出站网络（素材市场、字体/照片下载） | 插件服务端直接 fetch | 主进程 Node 不受宿主出站策略限制；**面板页内** `fetch` 被 `net.domains` 拦截 | 面板请求需声明域名或走主进程代理 |
| AI 生成 | 由 DSH 里的模型调用 `preview_page` 等工具 | PI agent 调我们注册的工具；或 `pi.agent.complete`（`agent.complete` 权限，90s、8 次/分钟） | 可适配 |
| 持久化路径 | `~/.dsh/cache/...` 等 | `pi.plugin.getDataPath()` / `pi.plugin.getSettings()`（`pi.file-manager` 用法） | 改路径 |
| 插件打包 | npm 包 + DSH bundle patch | `PluginPack` 生成 `.piplug`（store-only zip，<2000 文件、<50 MB，不含 `.git`/`node_modules`/`dist`） | 新流水线 |
| 许可 | `LICENSE`（MIT）+ `THIRD_PARTY_NOTICES.md` | 保留 MIT 与第三方声明，并在清单补 `safetyNotes` | 合规保留 |

## 4. 实验记录

### 4.1 探针插件 `spike/panel-probe`（`local.vision-probe`）

目的：验证原项目最核心的链路——**插件进程里的本机 HTTP 服务 + 面板里的 iframe / fetch**。

- **事实 1**：`PluginScaffold` 的 `panel-basic` 模板生成 CommonJS `module.exports` 入口，在本仓库根 `package.json` 为 `"type": "module"` 的情况下加载失败：
  `module is not defined in ES module scope ... because 'package.json' contains "type": "module"`。
  → 插件目录位于该仓库内时，入口必须用 ESM 导出；或者把插件做成独立目录并单独带 `package.json`（`"type": "commonjs"`）。本方案选 ESM。
- **事实 2**：改为 `export async function onLoad()/onUnload()/onPanelInvoke(channel, payload)` 后，插件注册表条目状态为 `ready`（`enabled: true`, `source: dev`）。
- **事实 3（静态）**：PI-Desktop 插件主进程是独立 Node 进程（`resources/skills/plugin-development.md`；内置文件管理器直接用 `node:fs` / `node:child_process`），不存在禁止监听本地端口的宿主限制。
- **事实 4（自测，假 `pi`）**：14/14 通过——服务监听 `127.0.0.1:<随机端口>`、`GET /ping` 返回 JSON、`GET /frame` 返回带 `/ping` 探测的 HTML、响应带 `Access-Control-Allow-Origin: *`、`onPanelInvoke('probe.port')` / `('probe.logpath')` / `('probe.report')` 正常、未知通道被拒、命令能打开面板、`onUnload` 关闭服务并注销命令；日志只写到插件数据目录，插件目录不产生文件。
- **事实 5（静态，app.asar）**：面板是 `BrowserWindow`，`webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, preload: plugin-panel.js }`，加载 `file://<plugin>/<ui.panel>`。
- **事实 6（静态，app.asar）**：面板会话安装 `applyPluginEgressPolicy`：`webRequest.onBeforeRequest({urls:["<all_urls>"]})` 放行 `PANEL_LOCAL_SCHEMES`（`file:`、`data:`、`blob:`、`devtools:`、`chrome-extension:`、`plugin-asset:`）和 `manifest.net.domains` 里的主机，其余取消。`matchesDomain` 为精确主机名匹配（`*.` 后缀通配）；`parseNetDomains` 的正则接受 `127.0.0.1`；清单校验对本地/元数据地址给出 `net.local-domain` 警告。
- **事实 7（`PluginCheck`）**：`permissions: ["ui.panel"]` + `net.domains: ["127.0.0.1", "localhost"]` 通过；唯一警告为 `net.local-domain`（声明了本机地址）。`net.fetch` 权限对本链路不必要（面板 `fetch` 由 `net.domains` 放行；主进程不调用 `pi.net.fetch`），已去掉。

- **事实 8（真实运行，2026-12-18T04:26:12Z）**：在 PI-Desktop 面板中完整走通：`panel-fetch {ok:true}` → `iframe-src-set` → `iframe-load` → `frame-message {kind:"loaded"}` → `frame-message {kind:"fetch",ok:true}`。结论：面板可以 `fetch` / `iframe` 访问插件进程里的 `127.0.0.1` 服务，`onPanelInvoke` 通道正常，`net.domains: ["127.0.0.1", ...]` 生效。
- **事实 9（踩坑与修正）**：探针最初把 `probe.log` 写在插件目录并在 `onLoad` 里自动打开面板。开发插件监视器对插件目录的任何写入都会触发重载，于是「写日志 → 重载 → 再写日志」形成约 300ms 一轮的循环（循环日志 924 行：155 次 `onLoad`、144 次 `openPanel`），面板反复闪窗、界面卡顿，只能卸载。修正：日志改写到 `pi.plugin.getDataPath()`（`~/.pi-desktop/plugins/data/<id>/probe.log`），并去掉 `onLoad` 自动开面板。**教训：开发插件运行时不能往插件目录写任何文件（日志、缓存、临时文件、截图都会触发重载）。**

### 4.2 上游基线测试（未改代码）

`npm test`（Windows，Node v24.14.0）：`tests 248 / pass 245 / fail 2 / skipped 1`，耗时约 313 s。

| 文件 | 结果 | 说明 |
|---|---|---|
| `test/test-gallery-library.mjs` | 进程异常终止 `0xC0000409` | 无 JS 断言失败输出，单独运行可复现；疑似 Node 24 / Windows 退出期原生问题，与本次改动无关 |
| `test/test-gallery-strict.mjs` | 41 通过 / 1 失败 | `别人做的：样式、图片、字体、@import、iframe、object、预取都没连外网 ["/__dsh_design__/picker.js"]` |

结论：改动前基线已存在 2 个环境相关失败，后续回归按“不新增失败”判断。

## 5. 下一步

1. 探针已在真实面板验证通过（§4 事实 8），修正后的探针 14/14 离线自测通过。如需复验：插件页「加载开发插件」指向 `spike/panel-probe`，再从命令面板执行「视界探针: Open Panel」；日志在 `~/.pi-desktop/plugins/data/local.vision-probe/probe.log`。
2. 探针通过后，搭真实适配骨架：`manifest.json` + ESM `main.js`（`node:http` 本地 API 服务）+ `contributes.views` 右侧视图。
3. V0.1 验收：视图里能打开一个本地设计 HTML 并看到原工作台 UI 的基本布局；随后接工具注册与 `ui-design` 技能。

## 6. V0.1 适配骨架（已落地）

文件（仓库根）：

- `manifest.json`：id `local.vision-studio`；`contributes.views` → `views/index.html`；`permissions: ["ui.view"]`；`net.domains: ["127.0.0.1", "localhost"]`
- `main.js`（ESM 入口）：复用上游 `lib/serve.js` 的 `createHub` 作本地预览服务器；复用 `lib/core.js` 的 `parseTarget` / `urlFor`；控制通道走 `pluginBridge.invoke → onPanelInvoke`
- `views/index.html`：右侧视图 UI（路径输入、打开、刷新、iframe 预览，浅/深色跟随宿主 `app.getAppearance`）

控制通道：

| 通道 | 入参 | 返回 |
|---|---|---|
| `vision.state` | — | `{ ok, url, file, origin, error }` |
| `vision.open` | `{ path }`（HTML 文件 / 目录 / 本地端口，相对路径按 workspace 解析） | 同上；失败 `{ ok: false, error }` |
| `vision.close` | — | 清空当前预览 |

验证：

- 离线自测（假 `pi`，`studio-selftest.mjs`）：11/11 —— 相对路径按 workspace 解析、打开目录取 `index.html`、`127.0.0.1:<port>` 返回设计 HTML 且注入 picker、`vision.state/close`、卸载后服务关闭。
- `PluginCheck .`：通过，697 个文件可打包（上限 2000），唯一警告 `net.local-domain`。

待真机验证（需在插件页操作）：插件页 →「加载开发插件」指向仓库根（含 `manifest.json`）→ 工作面板打开「视界设计工作台」视图 → 输入一个本地设计 HTML 路径 → 应显示预览，改文件自动刷新。

## 7. V0.2：Agent 工具 + 技能（已落地）

宿主侧事实（app.asar `out/main/chunks/index-*.js`、`out/main/plugin-host-process.js`、`out/preload/plugin-panel.js`）：

- `pi.agent.registerTool({ name, description, risk, schema, execute })`：`execute(args, ctx)` 的 `ctx` 为 `{ sessionId, turnId, mode, modelKey, thinkingLevel, signal, log }`；插件进程侧只保留 `execute` 并按 `name` 索引，宿主侧工具名被加上前缀 `plugin_<插件id去符号>_<name>` → `plugin_local_vision_studio_preview_page`（`pluginToolName`）。
- `plan` / `goal` 模式下插件工具默认被拒（需 `planSafeActions` 白名单 + `args.action`），本工具未开白名单：计划模式不可用，属预期。
- `pi.ui.revealView({ viewId?, location?, sessionId? })` 需 `ui.view`、只对**当前可见会话**生效，`location` ≤ 8 KiB 字符串；送达视图页的方式是 URL 参数 `piViewOpen`（首次加载）或事件 `pi:plugin-panel-event:view:open`，payload `{ path }`（视图已加载后）。`pluginBridge.on("view:open", h)` 拿到的就是 `{ path }`。
- `contributes.skills` 需要 `agent.prompt.inject`；文件需 `---` front matter 带 `name` / `description`（否则 `skill.no-frontmatter` 警告，模型拿不到摘要）。

文件（仓库根）：

- `manifest.json`：版本 `0.2.0`；新增 `contributes.agentTools`（`preview_page`，`risk: "low"`，schema `{ target: string 必填, reveal?: boolean }`）、`contributes.skills: ["skills/vision-studio.md"]`；权限 `["ui.view", "agent.tool.register", "agent.prompt.inject"]`
- `main.js`：`onLoad` 注册 `preview_page`，`onUnload` 注销；`execute` = `parseTarget` → `hub.open` → `pi.ui.revealView({ viewId: "studio", location: JSON.stringify({ url, file }) })`；返回 `{ ok, url, file, revealed, revealError? }`。`revealView` 失败（无活动会话等）不视为打开失败，仍返回 `url`。`args.reveal === false` 时跳过唤起；`ctx.signal` 已 abort 时抛 `code: "TOOL_ABORTED"`。
- `views/index.html`：新增 `applyLocation()`，解析 `{ url, file }` JSON 或裸 URL（只接受 `http://127.0.0.1|localhost|[::1]:<端口>/` 开头的地址），初始化读 `piViewOpen` 参数，运行期监听 `pluginBridge.on("view:open")`；`location` 与 `vision.state` 同址时不重复加载。
- `skills/vision-studio.md`：带 front matter 的视界技能（说明 `plugin_local_vision_studio_preview_page` 的用法与边界，指向未移植的上游 `skills/ui-design/`）。未改动上游 `skills/ui-design/SKILL.md`。

验证：

- 离线自测 `studio-selftest.mjs`：26/26 —— 含工具注册/注销、manifest 描述符与运行时一致、权限齐全、技能 front matter、工具打开预览并 `revealView({ viewId: "studio", location })` 载荷为 `{url,file}`、`reveal:false`、`revealView` 抛错仍返回 `url`、abort 信号、`vision.*` 通道、卸载关服。
- `views/index.html` 内联脚本 `vm.Script` 语法检查通过。
- `PluginCheck .`：通过，698 个文件可打包，警告 2 条：`net.local-domain`（声明了本机地址）、`permission.high-risk`（`agent.tool.register` / `agent.prompt.inject` 安装时需用户授权）。

待真机验证：插件页重载开发插件 → 装/授权新增权限 → 在会话里让 Agent 调用 `plugin_local_vision_studio_preview_page`（或直接问"预览 xxx.html"）→ 右侧工作面板应自动切到「视界设计工作台」并显示预览。

## 8. 修正：右侧视图是 file:// 源（V0.1 记错了一处）

查 `out/main/chunks/index-*.js` 的 `viewEntryUrl(htmlPath, location, context)`：视图 HTML 是 `pathToFileURL(join(plugin.path, view.entry))` 加载的，附加查询参数 `piViewOpen`（location）、`piViewSession`、`piViewProject`、`piViewStandby`（预热门户视图）。`plugin-renderer://<pluginId>/<path>` 只服务 `manifest.renderer`（renderer 入口模块），不服务 `contributes.views`。

由此产生两条结论：

1. 视图页 `window.location.origin` 是 `"null"`。`lib/picker.js:26` 的父窗口白名单会滤掉 `'null'`（`o !== 'null'`），`lib/picker.js:7050` 又要求 `e.source === parent && parentOrigins.includes(e.origin)`。**所以预览页里的 picker 不会把点选/框选消息回传给视图页**——V0.1 里 `parents: () => ["plugin-renderer://local.vision-studio"]` 是无效配置，已改为 `parents: () => []` 并留注释。点选回传要另做通道（V0.3）：例如视图页把 picker 需要的 origin 换成自定义协议，或在视图里把 getSelection 结果自己读出来（跨源读不到 DOM），或在预览 server 侧加一条 SSE/HTTP 回调把选中的元素信息推到视图。
2. 视图的 WebContentsView 用插件自己的 session 分区，并装了 `applyPluginEgressPolicy`（`out/main/chunks/index-*.js` `createView`）。放行 `file:/data:/blob:/devtools:/chrome-extension:/theme-asset:` + `manifest.net.domains`，其余 `webRequest.onBeforeRequest` 取消。**预览页自己引的外网资源（CDN 字体/CSS/图片）会被取消**，只有同源 `127.0.0.1` 正常。上游的 strict（设计库/他人设计）本来就要拦外网，行为一致；自建设计若用了 CDN 需要把域名加进 `manifest.net.domains`（会带 `net.local-domain` 以外的新警告，且用户安装时看到更多授权）。

## 9. 真机验证（开发插件，2026-12-18）

宿主日志 `~/.pi-desktop/logs/app/plugin.log` 记录：

- 加载：`[vision-studio] tool registered preview_page` → `plugin.skills.register ok=true count=1` → `plugin.load.success` → `[vision-studio] loaded`。
- 视图手动打开：`[vision-studio] opened http://127.0.0.1:61024/index.html`，右侧视图渲染出 `demo-design/index.html`，无重载循环。
- 工具唤起（会话里让 Agent 调 `plugin_local_vision_studio_preview_page { target: "G:\\开发项目\\插件\\demo-design" }`）：返回 `{ ok: true, file: "G:\\开发项目\\插件\\demo-design\\index.html", revealed: true, url: "http://127.0.0.1:59259/index.html" }`，右侧自动切到视界视图。
- 热重载：改仓库文件后宿主触发一次 `development plugin reloaded`，没有循环（`.git` / `node_modules` / `dist` 在 `IGNORED_WATCH_DIRS` 里，`git commit` 不触发）。

真机踩到的点与 V0.2.1 修正：

- 传相对路径 `demo-design/index.html` 时按工作区（仓库根）解析，找不到稿子。`openTarget` 现在会在相对路径解析失败时把「相对路径按当前工作区 <cwd> 解析；稿件在工作区外请给绝对路径」拼进错误；工具 schema 与技能都改成「优先绝对路径」。
- 宿主重载插件会关掉预览服务并清空 `current`，已经开着的视图 iframe 指向旧端口失效。现在打开稿件时把文件路径记到 `pi.plugin.getDataPath()/last-preview.json`，视图第一次来问 `vision.state` 时接回上次的稿件（`vision.close` 会清掉记录）。**仍然不写插件目录。**
- 终端里一句 `demo-design/index.html` 被 PI-Desktop 转成文件引用，解析不到时会弹「没有匹配 … 的文件」toast（`fileRefMissing`）——那是宿主的文件引用解析，跟插件无关。

自测 30/30（新增：相对路径失败提示、`last-preview.json` 落在数据目录、新进程 import 后 `vision.state` 能恢复上次预览）。`PluginCheck` 仍只报 `net.local-domain` 与 `permission.high-risk` 两条警告。

补丁（V0.2.2）：宿主热重载会换端口，已经开着的视图 iframe 就指向死端口，`vision.state` 也不会再被调用。视图现在每 4 秒（`document.hidden` 时跳过）问一次 `vision.state`：插件进程里还有 `current` 就对齐地址，没有就把 `last-preview.json` 里的稿件接回来（每轮进程只恢复一次）；插件重载瞬间的调用失败直接忽略，下一轮重试。

## 10. V0.3：点选元素回传（已落地）

为什么不能直接复用上游的 `postMessage`：见 §8——视图页是 `file://`（源 `"null"`），`lib/picker.js` 的父窗口白名单明确滤掉 `'null'`，预览页里的 picker 拿不到视图页这个「父窗口」。跨源又读不到预览页的 DOM。

方案：把回传挂到预览服务器上的一条 HTTP 桥 `/__dsh_design__/bridge`（与预览页同源，不受视图 egress 策略影响），插件进程在中间转发给视图（`vision.state`）和 Agent（`read_selection`）。

- `lib/serve.js`：`createHub` 新增 `onPageMessage = () => {}`。
  - `postToPage(key, msg)`：给该 entry 排一条下行指令（`seq` 自增，队列上限 50，TTL 15s）。
  - `pageBridge(req, res, entry)`：`GET ?since=N` → `{ next, messages }`；`POST` 收 `{ dshDesign: 1, batch: [...] }`（≤ 256 KiB），逐条丢掉 `dshDesign !== 1` 的，其余调 `onPageMessage(entry.key, raw)`，回 204。
  - 路由：`pathname === INTERNAL + 'bridge'` 走 `pageBridge`；hub 返回对象多一个 `postToPage`。
- `lib/picker.js`：注入 cfg 加 `bridge: 'server'`（`lib/serve.js` 的 `picker()` 注入器里配）。
  - `BRIDGE = cfg.bridge === 'server' ? '/__dsh_design__/bridge' : ''`。
  - `post(msg)` 在桥模式下走 `bridgePost(msg)`：补上 `dshDesign: 1`，攒 100ms 批量 POST 一次。
  - 下行：400ms 轮询 `GET ?since=`，取到的指令交给 `dispatchPageMessage(d)`（从原 `message` 监听器里抽出来的同一个函数），所以 `pick` / `cancel` / `selAct` … 行为与上游一致；原来的 `message` 监听器保留（DSH 里照旧）。
- `main.js`：
  - `onPageMessage(key, msg)`：只认当前 entry。`picked` 存 `selection`（`kind/name/selector/text/html/rect/styles/source/elements/href/title/viewport`）并置 `picking=false`，同时给页面补一条 `cancel` 让 picker 退出选择态——PI 这边没有上游的元素操作条，点一次就收工，预览页恢复可交互；`selNone` 清 `selection`；`cancelled` 清 `picking`。
  - `vision.state` 多了 `picking` 与 `selection`；`vision.open`、`vision.close`、`onUnload` 都清空它们。
  - 新面板通道：`vision.pick`（`postToPage({ dshDesign: 1, type: 'pick', select: true, hint: true })`）、`vision.pickCancel`（`{ type: 'cancel' }`）、`vision.selClear`。
  - 新工具 `read_selection`（`risk: low`，schema `{ clear?: boolean }`，宿主名 `plugin_local_vision_studio_read_selection`）：返回 `{ ok, url, selection }`；没有选中时返回中文提示让用户先点视图里的「点选」；`clear: true` 读完清掉。
- `views/index.html`：header 多一个「点选 / 取消点选」按钮（没有预览时禁用）；选中时在工具条下方显示 `name + selector + 文本` 和「清除」；`syncState` 轮询 4s → 1.5s，顺带同步 `picking` / `selection`。

限制与注意：

- 只真机验证了本地 `http://127.0.0.1` 预览；远程开发服务器/设计库走同一套桥也应成立，但没验证。
- 拖框区域会回 `kind: 'region'` + `elements`（只留前 10 个）。
- `read_selection` 与 `preview_page` 一样在 `plan` / `goal` 模式被宿主拒绝（未开 `planSafeActions`）。

验证：`studio-selftest.mjs` 47/47 —— 新增两工具注册/注销、manifest 对**全部**工具逐字比对、桥 POST/GET 与 `since` 游标、`vision.pick`/`pickCancel` 排队、`picked` 落到 `vision.state`、`read_selection` 返回与 `clear`、`selNone`、缺 `dshDesign` 标记被丢弃、`vision.close` 清 `selection`/`picking`。`PluginCheck` 仍只有 `net.local-domain` 与 `permission.high-risk` 两条警告。

真机验证（2026-12-18）：视图里点「点选」→ 在预览里点「主按钮」→ 视图工具条显示 `button` + `main.page > section.hero:nth-of-type(1) > button` + 「主按钮」；`~/.pi-desktop/logs/app/plugin.log` 记到 `[vision-studio] picked button`；随后在会话里 `ToolSearch("read_selection")` 激活并调用 `plugin_local_vision_studio_read_selection`，返回 `{ ok: true, selection: { kind: "element", name: "button", selector: "main.page > section.hero:nth-of-type(1) > button", text: "主按钮", html: "<button type=\"button\">主按钮</button>", rect: { x: 86, y: 148, w: 81, h: 42 }, styles: { background-color: "rgb(79, 124, 255)", border-radius: "9px", color: "rgb(255, 255, 255)", display: "inline-block", font-family: "-apple-system", font-size: "15px", font-weight: "400", line-height: "24px", padding: "9px 18px" }, source: null, href, title, viewport }, url }`。页面→插件方向另外单独确认过：真实浏览器打开预览地址，picker 的桥 POST 送达 `ready`。

注意：`selection.source`（组件名/源码位置）只对框架调试信息可用（React 开发版 `_debugSource`、Vue、Svelte），纯静态 HTML 就是 `null`，不是 bug。

宿主工具目录按轮次快照：插件热重载新注册的工具（这里是 `read_selection`）在同一条回复里还激活不了（`ToolSearch` 报没有该工具、直接调用提示 not found），下一轮/新会话才出现。

## 11. V0.4：就地改字写回（已落地）

上游的「直接改字」是在页面里点文字就地编辑，picker 收尾发 `{ type: 'edited', sig, before, nth, href, after }`；把这段改动写回源文件的那一层在 DSH 宿主里，这个仓库里没有，所以这版自己实现。

- `lib/text-edit.js`（新增，纯函数，可单测）：
  - `textRuns(html)`：把 HTML 切成文字片段，跳过标签、注释，以及 NO_TEXT 标签（SCRIPT/STYLE/TEXTAREA/NOSCRIPT/TEMPLATE/TITLE）里的内容——和 `lib/picker.js` 的 `NO_TEXT` 一致。
  - `normWs`：空白（含 `\u00a0`）折叠成一个空格并 trim，对齐 picker 里的 `normWs`。
  - `replaceNthText(html, want, nth, after)`：先解实体（`&amp;`、`&lt;`、`&gt;`、`&quot;`、`&apos;`、`&nbsp;`、`&#…;`、`&#x…;`），按文档顺序数 `want` 的非重叠出现次数，第 `nth` 次（0 起）就是目标；返回替换后的整篇文本和原文区间。替换文字做 HTML 转义（`&` `<` `>`）。找不到返回 `{ ok: false, error: '没找到要改的文字「…」第 N 处（全文只数到 M 处）' }`，**不写文件**。
- `main.js`：`handlePageMessage` 新增 `editing`（页面进了改字态）、`editDone`（Esc 退出）、`edited`（写回）；`ready`（页面重载）时 `picking`/`textEditing` 一并复位。写回目标文件：优先用消息里的 `href` 按预览根（`parseTarget` 的 `root`）解析，退回当前打开的稿件——目录预览也能定位到具体那一屏。结果放 `vision.state.lastEdit = { at, ok, file?, before?, after?, error? }`；插件日志只写 `text written <文件名>` / `text edit skipped …`。
- 新面板通道：`vision.editText`（`postToPage({ type: 'edit', on: true, hint: true })`，进点选或改字会先把另一种模式关掉）、`vision.editTextCancel`。
- `views/index.html`：header 多一个「改字 / 退出改字」按钮；状态条报 `已写回：旧 → 新`，失败进错误条。

限制：

- 只能改**本地 HTML 文件**里的文字。`localhost` 开发服务器（proxy 目标）没有源文件可写，返回「没有可写回的本地文件」。
- 只改文字节点、且改的是整段文字（picker 的 `before` 就是那个文字节点的全文）；同名文字靠 `nth`（文档顺序第几次）区分，对不上就报错，不乱改。
- 属性、CSS、增删元素都还写不回去（V0.4 只做文字）。
- 没有并发保护：写回前不比对 `sig`，靠「第 `nth` 处文字还在」兜底；同名文字被同时改掉时可能写到另一处。

验证：`studio-selftest.mjs` 65/65 —— 新增 `replaceNthText` 单测（第 n 次命中、越界报错、跳过 script/style、实体解码后匹配并再转义、空白折叠、替换文字转义、`textRuns` 跳过注释与 NO_TEXT 标签），以及 `edited` 经桥写进 HTML 文件、`lastEdit` 上报、找不到文字不写文件、`editing`/`editDone`/`vision.editText`/`vision.editTextCancel`/`ready` 复位。`PluginCheck` 仍只有 `net.local-domain` 与 `permission.high-risk` 两条警告（新增文件不需要新权限）。

## 12. V0.5：样式写回（已落地）

上游「调样式」是把改后的 CSS 写进元素原来的规则里，那一层（连同拖拽面板）在 DSH 宿主与它的侧栏里，这个仓库只有 picker 的预览应用端（`style` / `styleApply` / `styleMode` / `styleSel` 那批消息）。PI-Desktop 这边换一个思路：**覆盖层**。

- `lib/style-edit.js`（新增，纯函数）：
  - 文件 `<head>` 末尾维护一段 `<style data-vision-edits>`，每个选择器一条规则；只有这一段归插件管，原样式一个字节不动。
  - `upsertStyleRule(html, selector, styles, { important = true })`：同选择器再次写回是合并（同名属性覆盖）；值为 `null` / `""` 删掉该属性；属性删空去掉整条规则，规则都没了就去掉整段样式块（等于恢复原样）。选「写块的位置」优先 `</head>` 之前，没有 `</head>` 就放到文件开头。注释行只在块内，解析时先去掉注释。
  - 默认给值加 `!important`（覆盖层要压过设计稿自己的规则）；`important: false` 可关；值里已有 `!important` 不会重复加。
  - 校验：属性名 `^(--[\w-]+|[a-z][\w-]*)$`；值里不许有 `; { } < >` 或换行（防止拼出任意规则）；选择器不许有 `{ } < ;`、换行与注释符，但 **`>` 必须放行**（picker 的 `cssPath` 就是 `main.page > section.hero:nth-of-type(1) > button` 这种带子选择器的形式），`<` 能提前关掉 `<style>` 所以继续拦；长度上限。
  - `readStyleRule(html, selector)` 读回某个选择器的覆盖（没写过返回 `null`）。
- `main.js`：
  - 新工具 `style_selection`（`risk: low`，宿主名 `plugin_local_vision_studio_style_selection`，schema `{ styles: object 必填, important?: boolean }`）：用当前 `selection.selector` 写回，返回 `{ ok, file, selector, styles(合并后), url }`；没选中时返回中文提示；非法输入返回原因且**不写文件**。结果记 `vision.state.lastStyle`。
  - 点选（`picked`）时顺带把该元素已有的覆盖读进 `selection.override`（`read_selection` 的返回里就能看到当前写了哪些属性），并把源文件路径放进 `selection.file`。
  - `fileForHref(href)` 从 `editedFile` 抽出来，改字与改样式共用：`href` 按预览根定位，兜底当前打开的稿件。
- `views/index.html`：选中条末尾显示「已改 N 项样式」；Agent 调完 `style_selection` 后状态条报「已写回样式：<选择器> 共 N 项」，失败进错误条。

限制与注意：

- 只能改**本地 HTML 文件**；`localhost` 开发服务器（proxy 目标）没有源文件可写。
- 是覆盖层不是原位改：设计稿自己的规则里看不到这些属性，但浏览器里效果是这些覆盖生效（带 `!important`、且块在 `<head>` 末尾）。把那段 `<style data-vision-edits>` 整段删掉即恢复原样。
- 选择器来自 picker 的 `cssPath`（例如 `main.page > section.hero:nth-of-type(1) > button`），对结构变化敏感：改了 DOM 结构后旧规则可能不再命中。
- 还没有视图侧的调样式面板（拖拽/取色）；`style_selection` 目前由 Agent 调用。上游 `styleMode` / `styleSel` / `style`（页面内实时预览）这批指令桥已经能下发，要做面板时直接接上即可。
- 样式块不写进 `id` 选择器以外的伪类/媒体查询，也不支持一个选择器多条规则。

验证：`studio-selftest.mjs` 83/83 —— 新增 `style_selection` 注册、无选中提示、写回后文件里 `<style data-vision-edits>` 位于 `</head>` 之前且带 `!important`、`lastStyle` 与 `selection.override` 上报、二次写回是合并不是叠加、`null`/`""` 删属性、删空后整段块消失且文件与原文一致、非法属性名/值/空对象被拒且文件不变；以及 `lib/style-edit.js` 的 8 组单测（建块、合并、已有 `!important` 不重复、删除、清空去块、读回、非法输入、无 `</head>` 时前置、第二个选择器加第二条规则）。`PluginCheck` 仍只有两条警告。

### V0.5 真机验证（2026-12-18）

第一次 `style_selection({ styles: { color: "#2563eb", "letter-spacing": "2px" } })` 被拒：`{"error":"选择器里有 CSS / HTML 结构字符，拒绝写回"}`。根因是 `checkSelector` 把 picker `cssPath` 里的 `>` 一起拦了。修法：放行 `>`、继续拦 `<`（`<` 能提前关掉 `<style>` 块，`>` 只是组合符）。`studio-selftest.mjs` 补两条回归（`s12` 带 `>` 的选择器通过、`s13` 带 `<` 的选择器被拒），共 85/85。

修后同一条调用写回成功：文件里出现位于 `</head>` 之前的 `<style data-vision-edits>` 块（`color: #2563eb !important; letter-spacing: 2px !important`），`read_selection` 的 `selection.override` 读回同样两项；再传 `{ color: null, "letter-spacing": null }` 后整段样式块消失，文件 SHA256 与备份逐字节一致（`E235CEFC…DEA88`）。日志：`style written index.html main.page > section.hero:nth-of-type(1) > button`。

（这轮测试中插件热重载清掉了内存里的 `selection`，所以点选那一步是 scratch 里的 `sim-pick.mjs` 直接往桥 POST 一条 `picked` 顶替的；点选本身已在 V0.3 真机验证过。）

## 13. 精简打包（`scripts/package.mjs`）

为什么：插件根 = 上游仓库根，在 PI-Desktop 里直接包会带进 `test/`(139)、`assets/`(273)、`gallery-seed/`(98)、`locale/`(24) 等运行期用不到的东西——701 个文件、20 MB。宿主限制是 `MAX_PACKAGE_FILES=2000`、`MAX_PACKAGE_BYTES=50MB`；`walkPluginDir` 只忽略 `.git`、`node_modules`，`isPackageOutputPath` 会把相对被打包根的 `dist/**` 排除，`SECRET_FILE_PATTERNS` 跳过 `.env`/`*.pem` 之类。

做法：

- 从 `main.js` 出发按相对说明符算导入闭包（`from '…'` / `import(…)` / `require(…)`，候选补 `.js`/`.mjs`/`.json`/`index.js`；缺文件直接报错）。
- 再扫运行期用 `import.meta.url` 拼出来的资源（`new URL('./x', import.meta.url)`、`fileURLToPath(import.meta.url)), 'x'`），并用 `REQUIRED_ASSETS` 兜底校验 `lib/picker.js`、`lib/draft-page.js`、`lib/fonts-index.json`、`lib/fonts-preview.json`——这四个不被 `import` 引用，漏了要到运行期才炸。
- 加上 `manifest.json` 声明的 `views[].entry`、`skills[]`、`main`，以及 `manifest.json`/`package.json`/`LICENSE`/`THIRD_PARTY_NOTICES.md`。`package.json` 必须带：它声明 `"type": "module"`，缺了 ESM 入口加载不了。
- 铺到 `dist/stage/`（`dist` 被宿主 DevPluginWatcher 忽略，铺文件不会触发热重载；也已进 `.gitignore`）。重新铺会清掉 stage 里除 `dist` 以外的一切，**保留 `stage/dist`**：PluginPack 的默认输出目录是 `<被包目录>/dist`，打好的 `.piplug` 就在那里。
- 冒烟（默认开，`--no-smoke` 关）：用假 `pi` 从 `dist/stage/main.js` 导入并 `onLoad`，校验注册的工具正好是 `preview_page, read_selection, style_selection`；`vision.open` 一个临时 HTML，`fetch` 预览页确认注入了 `/__dsh_design__/picker.js`；桥 `GET ?since=0` 返回 `messages` 数组；`vision.close` + `onUnload` 后工具清空。

结果（v0.5.0）：35 个文件、1,270 KB（最大的是 `lib/picker.js` 415 KB、`lib/core.js` 138 KB、`lib/system.js` 109 KB、`lib/fonts-preview.json` 103 KB、`lib/serve.js` 63 KB）；`PluginPack dist/stage` 产出 `local.vision-studio-0.5.0.piplug`，1,304,386 字节、35 个文件、sha256 `ed626877…c635fa`，警告仍是 `permission.high-risk` 与 `net.local-domain` 两条。全量 701 文件 / 20 MB → 精简后 35 文件 / 1.3 MB。

用法：

```bash
node scripts/package.mjs            # 铺 dist/stage + 冒烟
node scripts/package.mjs --no-smoke # 只铺文件
# 然后在 PI-Desktop 里对 dist/stage 跑 PluginPack → dist/stage/dist/<id>-<version>.piplug
```

不自己拼 `.piplug`：安装器只收未压缩的包结构，最后一步只能交给宿主的 PluginPack。
