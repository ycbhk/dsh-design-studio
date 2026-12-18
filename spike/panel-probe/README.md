# 视界探针（local.vision-probe）

验证 PI-Desktop 插件进程能否承担原项目的本地预览服务。

## 验证内容

1. 仓库根 `package.json` 为 `"type": "module"` 时，插件入口用 ESM 导出 `onLoad` / `onUnload` / `onPanelInvoke` 能否加载（CommonJS 模板会报 `module is not defined in ES module scope`）。
2. 插件主进程用 `node:http` 监听 `127.0.0.1` 随机端口。
3. 面板窗口用 `fetch` 与 `iframe` 访问该端口（需要在 `manifest.json` 的 `net.domains` 声明 `127.0.0.1`）。
4. 面板 → `onPanelInvoke` 自定义通道。

**已验证结论（2026-12-18）**：PI-Desktop 面板里 `fetch` 与 `iframe` 访问本机服务均成功，`onPanelInvoke` 正常。

## 使用

1. 插件页 →「加载开发插件」（或对已加载的开发插件点「重载插件」）→ 选择本目录。
2. 从命令面板执行「视界探针: Open Panel」（不会自动弹窗）。
3. 面板里列出每项 PASS / FAIL；结果另写到插件数据目录：

   `~/.pi-desktop/plugins/data/local.vision-probe/probe.log`

关键事件：`onLoad-enter` → `server-listening` → 面板侧 `panel-fetch` / `iframe-load` / `frame-message`。

## 两条硬约束（踩过的坑）

- **运行时不要往插件目录写任何文件**。PI-Desktop 的开发插件监视器盯着插件目录，写入 → 重载 → 再写入会形成死循环（实测约 300ms 一轮，窗口反复闪）。日志走 `pi.plugin.getDataPath()`。
- **不要在 `onLoad` 里自动开面板**。每次重载都会弹新窗口；改由命令或插件页的「打开面板」触发。

## 离线自测

不需要 PI-Desktop；用假 `pi` 导入 `main.js`，验证服务与通道逻辑：

```bash
node <会话临时目录>/probe-selftest.mjs .
```

当前结果：14/14 通过。

## 注意

- `net.domains` 里的 `127.0.0.1` / `localhost` 会让 `PluginCheck` 给出 `net.local-domain` 警告（本机预览必须如此，属于预期）。
- 本探针仅开发验证用，正式插件另建根目录（计划用 `contributes.views` 右侧视图）。
