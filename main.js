/**
 * 视界设计工作台 — PI-Desktop 插件入口（V0.2）
 *
 * 定位：上游 dsh-design-studio 是 DSH（Cordis）插件，本文件是它在 PI-Desktop 里的适配入口。
 *
 *   - 预览服务器：直接复用上游 lib/serve.js 的 createHub（127.0.0.1 回环端口、监听改动、注入 picker）。
 *   - 控制通道：右侧视图（views/index.html）用 window.pluginBridge.invoke → onPanelInvoke。
 *     不另开控制用 HTTP 路由，避免多一套鉴权面。
 *   - Agent 工具：preview_page（pi.agent.registerTool），打开预览并唤起右侧视图。
 *     唤起走 pi.ui.revealView({ viewId, location })，location 以 piViewOpen 查询参数 /
 *     view:open 事件送到视图页，内容是 { url, file } 的 JSON。
 *   - 视图页由宿主以 file:// 加载（viewEntryUrl = pathToFileURL(views/index.html) + 查询参数），
 *     源是 "null"，所以 picker 的父窗口白名单（应收源，且明确滤掉 'null'）拿不到它；
 *     预览 iframe 指向 http://127.0.0.1:<port>，清单 net.domains 已声明 127.0.0.1，
 *     宿主对该视图会话的出站策略才放行（预览页自己引的外网 CDN 会被拦）。
 *     点选结果回传（picker → 视图页）留待 V0.3 另做通道。
 *
 * 注意（开发插件坑）：运行时不要往插件目录写任何文件。
 * PI-Desktop 的 DevPluginWatcher 盯着插件目录，写入会触发重载循环。
 */

import os from "node:os";
import { createHub } from "./lib/serve.js";
import { parseTarget, urlFor } from "./lib/core.js";

const VIEW_ID = "studio";
const TOOL_NAME = "preview_page";

let hub = null;
let current = null; // { key, file, url, origin }
let lastError = "";

function log(...args) {
  try {
    console.log("[vision-studio]", ...args);
  } catch {
    /* 忽略 */
  }
}

async function workspaceCwd() {
  try {
    const ws = await pi.workspace.get();
    if (ws && typeof ws.path === "string" && ws.path) return ws.path;
  } catch {
    /* 退到家目录 */
  }
  return os.homedir();
}

function statePayload() {
  return {
    ok: true,
    url: current ? current.url : "",
    file: current ? current.file : "",
    origin: current ? current.origin : "",
    error: lastError,
  };
}

async function openTarget(input) {
  const raw = String(input == null ? "" : input).trim();
  if (!raw) return { ok: false, error: "请输入本地 HTML 文件或目录路径" };

  let target;
  try {
    target = parseTarget(raw, await workspaceCwd());
  } catch (error) {
    lastError = String((error && error.message) || error);
    return { ok: false, error: lastError };
  }

  try {
    const opened = await hub.open(target);
    const file = target.kind === "file" ? target.file : "";
    const url = urlFor(target, opened.origin);
    current = { key: opened.key, file, url, origin: opened.origin };
    lastError = "";
    log("opened", url);
    return statePayload();
  } catch (error) {
    lastError = String((error && error.message) || error);
    log("open failed", lastError);
    return { ok: false, error: lastError };
  }
}

/** 唤起右侧「视界」视图并把预览地址交给它（不打 sessionId，交给宿主用当前可见会话）。 */
async function revealPreview(url, file) {
  if (!pi.ui || typeof pi.ui.revealView !== "function") {
    return { revealed: false, revealError: "宿主未提供 ui.revealView" };
  }
  try {
    await pi.ui.revealView({
      viewId: VIEW_ID,
      location: JSON.stringify({ url, file }),
    });
    return { revealed: true, revealError: "" };
  } catch (error) {
    const message = String((error && error.message) || error);
    log("revealView failed", message);
    return { revealed: false, revealError: message };
  }
}

function toolDescriptor() {
  return {
    name: TOOL_NAME,
    description:
      "Open a local design HTML (or its directory) in the Vision Studio work-panel view and return its http://127.0.0.1 preview URL. Files are watched, so edits refresh automatically.",
    risk: "low",
    schema: {
      type: "object",
      properties: {
        target: {
          type: "string",
          description:
            "Local HTML file path, or a directory containing index.html. Relative paths resolve against the current workspace.",
        },
        reveal: {
          type: "boolean",
          description: "Reveal the Vision Studio view in the right work panel. Defaults to true.",
        },
      },
      required: ["target"],
    },
    execute: executePreviewTool,
  };
}

async function executePreviewTool(args, ctx) {
  if (ctx && ctx.signal && ctx.signal.aborted) {
    const error = new Error("preview_page aborted");
    error.code = "TOOL_ABORTED";
    throw error;
  }
  if (!hub) return { ok: false, error: "插件尚未就绪：预览服务未启动" };

  const opened = await openTarget(args && args.target);
  if (!opened.ok) return { ok: false, error: opened.error };

  const reveal = await (args && args.reveal === false
    ? Promise.resolve({ revealed: false, revealError: "" })
    : revealPreview(opened.url, opened.file));

  return {
    ok: true,
    url: opened.url,
    file: opened.file,
    revealed: reveal.revealed,
    ...(reveal.revealError ? { revealError: reveal.revealError } : {}),
  };
}

async function registerTool() {
  try {
    if (!pi.agent || typeof pi.agent.registerTool !== "function") {
      log("agent.registerTool unavailable; skipping tool registration");
      return;
    }
    await pi.agent.registerTool(toolDescriptor());
    log("tool registered", TOOL_NAME);
  } catch (error) {
    log("registerTool failed", error);
  }
}

async function unregisterTool() {
  try {
    if (pi.agent && typeof pi.agent.unregisterTool === "function") {
      await pi.agent.unregisterTool(TOOL_NAME);
    }
  } catch (error) {
    log("unregisterTool failed", error);
  }
}

export async function onLoad() {
  hub = createHub({
    log: (...args) => log(...args),
    // 视图页是 file://（源 "null"），picker 的父窗口白名单滤掉 'null'，这里给不出可用源；
    // 点选回传待 V0.3 另做通道。DESKTOP_ORIGIN 由上游 createHub 自带。
    parents: () => [],
    onChange: (key) => log("changed", key),
  });
  await registerTool();
  log("loaded");
}

export async function onUnload() {
  await unregisterTool();
  try {
    if (hub) hub.closeAll();
  } catch (error) {
    log("closeAll failed", error);
  }
  hub = null;
  current = null;
  log("unloaded");
}

export async function onPanelInvoke(channel, payload) {
  try {
    if (channel === "vision.state") return statePayload();

    if (channel === "vision.open") {
      if (!hub) return { ok: false, error: "插件未就绪：hub 未创建" };
      return await openTarget(payload && payload.path);
    }

    if (channel === "vision.close") {
      if (hub && current) {
        try {
          hub.close(current.key);
        } catch (error) {
          log("close failed", error);
        }
      }
      current = null;
      lastError = "";
      return statePayload();
    }

    return { ok: false, error: "unknown channel: " + channel };
  } catch (error) {
    lastError = String((error && error.message) || error);
    return { ok: false, error: lastError };
  }
}
