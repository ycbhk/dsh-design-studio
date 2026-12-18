/**
 * 视界探针 — 验证 PI-Desktop 插件进程能否承担原项目的本地预览服务。
 *
 * 验证点：
 *   1. ESM 入口（仓库根 package.json 是 "type": "module"）能否被宿主加载；
 *   2. 插件主进程用 node:http 起 127.0.0.1 服务；
 *   3. 面板（独立窗口）能否用 iframe / fetch 访问这个地址（net.domains / CORS）；
 *   4. 面板 → onPanelInvoke 的自定义通道是否可用。
 *
 * 两条约束（踩过的坑）：
 *   - 日志必须写到插件数据目录（pi.plugin.getDataPath()），不能写插件目录本身：
 *     PI-Desktop 的开发插件监视器盯着插件目录，任何写入都会触发热重载，
 *     重载又写日志 → 死循环（实测 300ms 一轮）。
 *   - 不要在 onLoad 里自动打开面板：每次重载都会弹一个新窗口。
 *     改由命令 panel-probe.open 或插件页的「打开面板」触发。
 */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

let server = null;
let port = 0;
let logFile = null;

function log(event, data = {}) {
  if (!logFile) return;
  try {
    fs.appendFileSync(logFile, JSON.stringify({ t: new Date().toISOString(), event, ...data }) + "\n", "utf8");
  } catch {
    /* 日志失败不影响探针 */
  }
}

const FRAME_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><title>frame</title></head>
<body style="margin:0;font:14px sans-serif;background:#eef4ff;color:#123">
  <p id="out">frame page</p>
  <script>
    fetch("/ping").then(r => r.json()).then(j => {
      document.getElementById("out").textContent = "frame fetch ok: " + JSON.stringify(j);
      parent.postMessage({ from: "frame", kind: "fetch", ok: true }, "*");
    }).catch(e => {
      document.getElementById("out").textContent = "frame fetch failed: " + e;
      parent.postMessage({ from: "frame", kind: "fetch", ok: false, error: String(e) }, "*");
    });
    parent.postMessage({ from: "frame", kind: "loaded", href: location.href }, "*");
  </script>
</body></html>`;

function createServer() {
  return http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    log("request", { path: url.pathname, host: req.headers.host, origin: req.headers.origin || null });
    if (url.pathname === "/ping") {
      res.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "access-control-allow-origin": "*",
        "cache-control": "no-store",
      });
      res.end(JSON.stringify({ ok: true, from: "plugin-main", port }));
      return;
    }
    if (url.pathname === "/frame") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(FRAME_HTML);
      return;
    }
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("not found");
  });
}

async function resolveLogFile() {
  try {
    const dir = await pi.plugin.getDataPath();
    if (dir) {
      fs.mkdirSync(dir, { recursive: true });
      return path.join(dir, "probe.log");
    }
  } catch {
    /* 退到系统临时目录 */
  }
  return path.join(os.tmpdir(), "vision-probe.log");
}

export async function onLoad() {
  logFile = await resolveLogFile();
  log("onLoad-enter", { logFile });

  try {
    server = createServer();
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    port = server.address().port;
    log("server-listening", { port });
  } catch (error) {
    log("server-failed", { error: String((error && error.stack) || error) });
  }

  await pi.commands.register({
    id: "panel-probe.open",
    title: "视界探针: Open Panel",
    keywords: ["panel-probe"],
    run: async () => {
      await pi.ui.openPanel({ title: "视界探针" });
    },
  });
  log("command-registered");
}

export async function onUnload() {
  try {
    await pi.commands.unregister("panel-probe.open");
  } catch {
    /* ignore */
  }
  if (server) {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    server = null;
  }
  log("unloaded");
  logFile = null;
}

export async function onPanelInvoke(channel, payload) {
  if (channel === "probe.port") return { port };
  if (channel === "probe.logpath") return { path: logFile };
  if (channel === "probe.report") {
    log("panel-report", { payload });
    return { ok: true };
  }
  return { ok: false, message: "unknown channel: " + channel };
}
