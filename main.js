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
 *     点选结果回传走预览服务器上的 HTTP 桥 /__dsh_design__/bridge（V0.3）。
 *
 * 注意（开发插件坑）：运行时不要往插件目录写任何文件。
 * PI-Desktop 的 DevPluginWatcher 盯着插件目录，写入会触发重载循环。
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHub } from "./lib/serve.js";
import { parseTarget, urlFor } from "./lib/core.js";
import { replaceNthText } from "./lib/text-edit.js";
import { readStyleRule, upsertStyleRule } from "./lib/style-edit.js";

const VIEW_ID = "studio";
const TOOL_NAME = "preview_page";
const SELECTION_TOOL_NAME = "read_selection";
const STYLE_TOOL_NAME = "style_selection";

let hub = null;
let current = null; // { key, file, root, url, origin }
let lastError = "";
let restoreTried = false; // 「上次打开的稿件」只在视图第一次问状态时恢复一次
let selection = null; // 预览页里点选的元素（picker 的 picked 消息）
let picking = false; // 点选模式是否开着
let textEditing = false; // 页面里的就地改字模式是否开着
let lastEdit = null; // 最近一次就地改字的写回结果 { at, ok, file?, before?, after?, error? }
let lastStyle = null; // 最近一次样式写回的结果 { at, ok, file?, selector?, styles?, error? }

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
    picking,
    selection,
    textEditing,
    lastEdit,
    lastStyle,
  };
}

/** 「上次打开的稿件」存在插件数据目录（pi.plugin.getDataPath），绝不写插件目录 */
async function rememberPath() {
  try {
    const dir = await pi.plugin.getDataPath();
    return typeof dir === "string" && dir ? path.join(dir, "last-preview.json") : "";
  } catch {
    return "";
  }
}

async function rememberTarget(file) {
  const target = await rememberPath();
  if (!target) return;
  try {
    if (!file) {
      if (fs.existsSync(target)) fs.rmSync(target);
      return;
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, JSON.stringify({ file }), "utf8");
  } catch (error) {
    log("remember target failed", error);
  }
}

async function readRememberedTarget() {
  const target = await rememberPath();
  if (!target) return "";
  try {
    const data = JSON.parse(fs.readFileSync(target, "utf8"));
    return data && typeof data.file === "string" ? data.file : "";
  } catch {
    return "";
  }
}

/** 明显不是「相对工作区的路径」的输入：绝对路径、端口、本地/远程 URL、localhost:port */
function looksAbsoluteInput(raw) {
  return (
    /^([a-zA-Z]:[\\/]|[\\/]|~)/.test(raw) ||
    /^file:\/\//i.test(raw) ||
    /^\d{2,5}$/.test(raw) ||
    /^[a-z]+:\/\//i.test(raw) ||
    /^(localhost|127\.0\.0\.1|\[::1\]):\d+/i.test(raw)
  );
}

async function openTarget(input) {
  const raw = String(input == null ? "" : input).trim();
  if (!raw) return { ok: false, error: "请输入本地 HTML 文件或目录路径" };

  const cwd = await workspaceCwd();
  let target;
  try {
    target = parseTarget(raw, cwd);
  } catch (error) {
    let message = String((error && error.message) || error);
    // 模型常给相对路径（如 demo-design/index.html）；不在工作区里时把解析基准说清楚
    if (!looksAbsoluteInput(raw)) message += `（相对路径按当前工作区 ${cwd} 解析；稿件在工作区外时请给绝对路径）`;
    lastError = message;
    return { ok: false, error: lastError };
  }

  try {
    const opened = await hub.open(target);
    const file = target.kind === "file" ? target.file : "";
    const root = target.kind === "file" ? target.root : "";
    const url = urlFor(target, opened.origin);
    current = { key: opened.key, file, root, url, origin: opened.origin };
    selection = null;
    picking = false;
    textEditing = false;
    lastEdit = null;
    lastStyle = null;
    lastError = "";
    log("opened", url);
    await rememberTarget(file);
    return statePayload();
  } catch (error) {
    lastError = String((error && error.message) || error);
    log("open failed", lastError);
    return { ok: false, error: lastError };
  }
}

/** 预览页报上来的 href（http://127.0.0.1:<port>/index.html）→ 本地文件绝对路径（按预览根解析） */
function fileForHref(href) {
  const root = current && current.root;
  const url = String(href || "");
  if (!root || !url) return "";
  try {
    const rel = decodeURIComponent(new URL(url).pathname).replace(/^\/+/, "");
    const candidate = path.resolve(root, rel);
    const back = path.relative(root, candidate);
    if (back && !back.startsWith("..") && !path.isAbsolute(back) && fs.existsSync(candidate)) return candidate;
  } catch {
    /* 用下面的兜底 */
  }
  return "";
}

/** 改字 / 改样式对应的源文件：优先 href，退回当前打开的稿件 */
function editedFile(msg) {
  return fileForHref(msg && msg.href) || (current && current.file) || "";
}

/** picker 报了就地改字（{ before, nth, after }）：在 HTML 文字里数到同一处换掉，写回源文件 */
function applyEdited(msg) {
  const before = String((msg && msg.before) || "");
  const after = String((msg && msg.after) || "");
  const nth = Number((msg && msg.nth) || 0) || 0;
  const file = editedFile(msg);
  if (!file) {
    lastEdit = { at: Date.now(), ok: false, error: "没有可写回的本地文件（只支持本地 HTML 文件预览）" };
    return;
  }
  try {
    const html = fs.readFileSync(file, "utf8");
    const out = replaceNthText(html, before, nth, after);
    if (!out.ok) {
      lastEdit = { at: Date.now(), ok: false, file, error: out.error };
      log("text edit skipped", out.error);
      return;
    }
    fs.writeFileSync(file, out.text, "utf8");
    lastEdit = { at: Date.now(), ok: true, file, before, after };
    log("text written", path.basename(file));
  } catch (error) {
    lastEdit = { at: Date.now(), ok: false, file, error: String((error && error.message) || error) };
    log("text write failed", lastEdit.error);
  }
}

/** 预览页里的 picker 经 /__dsh_design__/bridge 报上来的消息 */
function handlePageMessage(key, msg) {
  if (!current || key !== current.key) return;
  const type = String((msg && msg.type) || "");
  if (type === "picked") {
    const p = (msg && msg.payload) || {};
    selection = {
      at: Date.now(),
      kind: p.kind || "element",
      name: p.name || "",
      selector: p.selector || "",
      text: p.text || "",
      html: p.html || "",
      rect: p.rect || null,
      styles: p.styles || {},
      source: p.source || null,
      ...(Array.isArray(p.elements) ? { elements: p.elements.slice(0, 10) } : {}),
      href: p.href || "",
      title: p.title || "",
      viewport: p.viewport || null,
    };
    // 编辑器里看得到这个元素已经写过的覆盖样式（<style data-vision-edits> 里那一条）
    const sourceFile = fileForHref(selection.href) || (current && current.file) || "";
    if (sourceFile) {
      selection.file = sourceFile;
      try {
        const rule = readStyleRule(fs.readFileSync(sourceFile, "utf8"), selection.selector);
        if (rule) selection.override = rule;
      } catch {
        /* 读不到就算了 */
      }
    }
    picking = false;
    // 这边没有上游的元素操作条，点完就退出 picker 的选择态，让预览页恢复可交互
    if (hub) hub.postToPage(current.key, { dshDesign: 1, type: "cancel" });
    log("picked", selection.name || selection.kind);
    return;
  }
  if (type === "selNone") {
    selection = null;
    return;
  }
  if (type === "cancelled") {
    picking = false;
    return;
  }
  if (type === "editing") {
    textEditing = !!(msg && msg.on);
    return;
  }
  if (type === "editDone") {
    textEditing = false;
    return;
  }
  if (type === "edited") {
    applyEdited(msg);
    textEditing = false; // 写回后预览会重载，改字模式跟着页面一起没了
    return;
  }
  if (type === "ready") {
    // 页面（重新）载入：picker 里的模式都没了
    picking = false;
    textEditing = false;
    log("page ready", msg.err || "");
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
            "Local HTML file path, or a directory containing index.html. Prefer an absolute path; a relative path resolves against the current workspace.",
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

function selectionToolDescriptor() {
  return {
    name: SELECTION_TOOL_NAME,
    description:
      "Return the element the user just picked in the Vision Studio preview (name, CSS selector, text, rect, key styles, source location). Call it when the user says \"this element\" after clicking in the preview.",
    risk: "low",
    schema: {
      type: "object",
      properties: {
        clear: { type: "boolean", description: "Clear the stored selection after reading it." },
      },
    },
    execute: executeSelectionTool,
  };
}

async function executeSelectionTool(args, ctx) {
  if (ctx && ctx.signal && ctx.signal.aborted) {
    const error = new Error("read_selection aborted");
    error.code = "TOOL_ABORTED";
    throw error;
  }
  if (!selection) {
    return {
      ok: false,
      error: "预览里还没有选中元素：让用户在「视界设计工作台」视图里点「点选」，再在预览页点一下要改的元素",
    };
  }
  const out = { ok: true, selection, url: current ? current.url : "" };
  if (args && args.clear === true) selection = null;
  return out;
}

function styleToolDescriptor() {
  return {
    name: STYLE_TOOL_NAME,
    description:
      "Write CSS overrides for the element the user picked in the Vision Studio preview into the design HTML file. The plugin keeps a <style data-vision-edits> block in <head> and upserts a rule for the element's selector, so calling it again merges into the same rule.",
    risk: "low",
    schema: {
      type: "object",
      properties: {
        styles: {
          type: "object",
          description:
            "CSS declarations to apply to the picked element, property → value (e.g. {\"background-color\": \"#2563eb\", \"font-size\": \"18px\"}). A null or empty value removes that property.",
          additionalProperties: { type: ["string", "null"] },
        },
        important: {
          type: "boolean",
          description: "Add !important so the declarations win over the design's own rules. Defaults to true.",
        },
      },
      required: ["styles"],
    },
    execute: executeStyleTool,
  };
}

async function executeStyleTool(args, ctx) {
  if (ctx && ctx.signal && ctx.signal.aborted) {
    const error = new Error("style_selection aborted");
    error.code = "TOOL_ABORTED";
    throw error;
  }
  if (!selection) {
    return {
      ok: false,
      error: "预览里还没有选中元素：让用户在「视界设计工作台」视图里点「点选」，再在预览页点一下要改的元素",
    };
  }
  const styles = args && args.styles;
  if (!styles || typeof styles !== "object" || Array.isArray(styles) || !Object.keys(styles).length) {
    return {
      ok: false,
      error: 'styles 要是非空的「CSS 属性 → 值」对象，例如 {"background-color":"#2563eb"}',
    };
  }
  const file = selection.file || fileForHref(selection.href) || (current && current.file) || "";
  if (!file) {
    lastStyle = { at: Date.now(), ok: false, error: "没有可写回的本地文件（只支持本地 HTML 文件预览）" };
    return { ok: false, error: lastStyle.error };
  }
  try {
    const html = fs.readFileSync(file, "utf8");
    const out = upsertStyleRule(html, selection.selector, styles, { important: args.important !== false });
    if (!out.ok) {
      lastStyle = { at: Date.now(), ok: false, file, selector: selection.selector, error: out.error };
      log("style edit skipped", out.error);
      return { ok: false, error: out.error };
    }
    fs.writeFileSync(file, out.text, "utf8");
    lastStyle = { at: Date.now(), ok: true, file, selector: out.selector, styles: out.styles };
    selection = { ...selection, override: out.styles };
    log("style written", path.basename(file), out.selector);
    return { ok: true, file, selector: out.selector, styles: out.styles, url: current ? current.url : "" };
  } catch (error) {
    lastStyle = {
      at: Date.now(),
      ok: false,
      file,
      selector: selection.selector,
      error: String((error && error.message) || error),
    };
    log("style write failed", lastStyle.error);
    return { ok: false, error: lastStyle.error };
  }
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

function registeredTools() {
  return [toolDescriptor(), selectionToolDescriptor(), styleToolDescriptor()];
}

async function registerTools() {
  try {
    if (!pi.agent || typeof pi.agent.registerTool !== "function") {
      log("agent.registerTool unavailable; skipping tool registration");
      return;
    }
    for (const descriptor of registeredTools()) {
      await pi.agent.registerTool(descriptor);
      log("tool registered", descriptor.name);
    }
  } catch (error) {
    log("registerTools failed", error);
  }
}

async function unregisterTools() {
  try {
    if (pi.agent && typeof pi.agent.unregisterTool === "function") {
      for (const descriptor of registeredTools()) {
        await pi.agent.unregisterTool(descriptor.name);
      }
    }
  } catch (error) {
    log("unregisterTools failed", error);
  }
}

export async function onLoad() {
  hub = createHub({
    log: (...args) => log(...args),
    // 视图页是 file://（源 "null"），picker 的父窗口白名单滤掉 'null'，这里给不出可用源；
    // 点选回传改走预览服务器上的 /__dsh_design__/bridge（见 onPageMessage）。
    parents: () => [],
    onChange: (key) => log("changed", key),
    onPageMessage: handlePageMessage,
  });
  await registerTools();
  log("loaded");
}

export async function onUnload() {
  await unregisterTools();
  try {
    if (hub) hub.closeAll();
  } catch (error) {
    log("closeAll failed", error);
  }
  hub = null;
  current = null;
  selection = null;
  picking = false;
  textEditing = false;
  lastEdit = null;
  lastStyle = null;
  log("unloaded");
}

export async function onPanelInvoke(channel, payload) {
  try {
    if (channel === "vision.state") {
      // 宿主重载插件后 hub/current 会清空；视图第一次来问状态时把上次的稿件接回来
      if (!current && !restoreTried && hub) {
        restoreTried = true;
        const remembered = await readRememberedTarget();
        if (remembered) await openTarget(remembered);
      }
      return statePayload();
    }

    if (channel === "vision.pick") {
      if (!hub || !current) return { ok: false, error: "还没有打开的预览" };
      // 点选和改字互斥：进点选先把改字关掉
      if (textEditing) hub.postToPage(current.key, { dshDesign: 1, type: "edit", on: false });
      const queued = hub.postToPage(current.key, { dshDesign: 1, type: "pick", select: true, hint: true });
      if (!queued) return { ok: false, error: "预览服务不可用" };
      textEditing = false;
      picking = true;
      selection = null;
      return statePayload();
    }

    if (channel === "vision.pickCancel") {
      if (hub && current) hub.postToPage(current.key, { dshDesign: 1, type: "cancel" });
      picking = false;
      return statePayload();
    }

    if (channel === "vision.selClear") {
      selection = null;
      return statePayload();
    }

    if (channel === "vision.editText") {
      if (!hub || !current) return { ok: false, error: "还没有打开的预览" };
      const on = !(payload && payload.on === false);
      if (on && picking) hub.postToPage(current.key, { dshDesign: 1, type: "cancel" });
      const queued = hub.postToPage(current.key, { dshDesign: 1, type: "edit", on, hint: true });
      if (!queued) return { ok: false, error: "预览服务不可用" };
      if (on) picking = false;
      textEditing = on;
      return statePayload();
    }

    if (channel === "vision.editTextCancel") {
      if (hub && current) hub.postToPage(current.key, { dshDesign: 1, type: "edit", on: false });
      textEditing = false;
      return statePayload();
    }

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
      selection = null;
      picking = false;
      textEditing = false;
      lastEdit = null;
      lastStyle = null;
      lastError = "";
      await rememberTarget("");
      return statePayload();
    }

    return { ok: false, error: "unknown channel: " + channel };
  } catch (error) {
    lastError = String((error && error.message) || error);
    return { ok: false, error: lastError };
  }
}
