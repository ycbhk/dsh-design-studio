#!/usr/bin/env node
/**
 * 精简打包：把「运行时真正用到的文件」铺到 dist/stage/，再用 PI-Desktop 的 PluginPack 打成 .piplug。
 *
 * 为什么需要：插件根是上游仓库根，全量打包会把 test/（139）、gallery-seed/（98）、assets/（273）、locale/ 等
 * 一起塞进去（约 700 个文件）。这里从 main.js 出发按相对导入算闭包，加上运行期用 import.meta.url 读的资源、
 * 清单里声明的视图与技能，只拷这些。
 *
 * 用法：
 *   node scripts/package.mjs            # 铺 dist/stage 并做冒烟测试
 *   node scripts/package.mjs --no-smoke # 只铺文件
 * 然后在 PI-Desktop 里对 dist/stage 跑 PluginPack。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const stage = path.join(root, "dist", "stage");
const noSmoke = process.argv.includes("--no-smoke");

const toPosix = (value) => value.split(path.sep).join("/");

/** 从 entry 出发，按相对说明符算导入闭包 */
function importClosure(entry) {
  const seen = new Set();
  const queue = [entry];
  const missing = [];
  const specifierRe = /(?:from\s+|import\s*\(|import\s+)["']([^"']+)["']|require\(\s*["']([^"']+)["']\s*\)/g;
  while (queue.length) {
    const file = queue.shift();
    if (seen.has(file)) continue;
    if (!fs.existsSync(file)) {
      missing.push(file);
      continue;
    }
    seen.add(file);
    const text = fs.readFileSync(file, "utf8");
    let m;
    specifierRe.lastIndex = 0;
    while ((m = specifierRe.exec(text))) {
      const spec = m[1] || m[2];
      if (!spec.startsWith(".")) continue;
      const base = path.resolve(path.dirname(file), spec);
      const candidates = [base, base + ".js", base + ".mjs", base + ".json", path.join(base, "index.js")];
      const hit = candidates.find((c) => fs.existsSync(c) && fs.statSync(c).isFile());
      if (hit) queue.push(hit);
      else missing.push(base);
    }
  }
  return { files: [...seen], missing };
}

/** 运行期用 import.meta.url 拼出来的资源（新 URL('./x', import.meta.url) 之类） */
function runtimeAssets(files) {
  const found = new Set();
  const urlRe = /new URL\(\s*["']\.\/([^"']+)["']\s*,\s*import\.meta\.url\s*\)/g;
  const joinRe = /fileURLToPath\(import\.meta\.url\)\),\s*["']([^"']+)["']/g;
  for (const file of files) {
    const text = fs.readFileSync(file, "utf8");
    for (const re of [urlRe, joinRe]) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(text))) {
        const candidate = path.resolve(path.dirname(file), m[1]);
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) found.add(candidate);
      }
    }
  }
  return [...found];
}

const REQUIRED_ASSETS = ["lib/picker.js", "lib/draft-page.js", "lib/fonts-index.json", "lib/fonts-preview.json"];

function collect() {
  const entry = path.join(root, "main.js");
  const { files, missing } = importClosure(entry);
  if (missing.length) {
    throw new Error("导入闭包里缺少文件：\n  " + missing.map((f) => path.relative(root, f)).join("\n  "));
  }

  const assets = runtimeAssets([...files, entry]);
  const picked = new Set([...files, ...assets]);

  // 兜底清单：import.meta.url 的写法变了也不会漏（缺了会直接报错）
  for (const rel of REQUIRED_ASSETS) {
    const abs = path.join(root, rel);
    if (!fs.existsSync(abs)) throw new Error("运行期资源不存在：" + rel);
    picked.add(abs);
  }

  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
  // 清单里声明的视图入口与技能也要带上
  for (const view of manifest.contributes?.views ?? []) {
    if (view.entry) picked.add(path.join(root, view.entry));
  }
  if (manifest.main) picked.add(path.join(root, manifest.main));
  for (const skill of manifest.contributes?.skills ?? []) picked.add(path.join(root, skill));

  // 静态文件：包元数据与许可
  for (const rel of ["manifest.json", "package.json", "LICENSE", "THIRD_PARTY_NOTICES.md"]) {
    picked.add(path.join(root, rel));
  }

  const out = [];
  for (const abs of picked) {
    if (!fs.existsSync(abs)) throw new Error("要打包的文件不存在：" + abs);
    const rel = toPosix(path.relative(root, abs));
    if (rel.startsWith("..")) throw new Error("文件跑出仓库了：" + abs);
    out.push({ abs, rel, size: fs.statSync(abs).size });
  }
  out.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return out;
}

function copyIntoStage(entries) {
  fs.mkdirSync(stage, { recursive: true });
  // 保留 stage/dist：PluginPack 的默认输出目录是 <被包的目录>/dist，打好的 .piplug 在那儿，别顺手删了
  for (const name of fs.readdirSync(stage)) {
    if (name === "dist") continue;
    fs.rmSync(path.join(stage, name), { recursive: true, force: true });
  }
  for (const entry of entries) {
    const dest = path.join(stage, entry.rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(entry.abs, dest);
  }
}

/** 冒烟：用假 pi 从 stage 导入插件，注册工具、起预览服务、取页面、关服务 */
async function smoke(entries) {
  const tools = [];
  globalThis.pi = {
    workspace: { get: async () => ({ path: os.tmpdir() }) },
    ui: { revealView: async () => {}, showToast: async () => {} },
    agent: {
      registerTool: async (tool) => tools.push(tool),
      unregisterTool: async (name) => {
        const at = tools.findIndex((t) => t.name === name);
        if (at >= 0) tools.splice(at, 1);
      },
    },
    plugin: { getDataPath: async () => path.join(os.tmpdir(), "vision-studio-stage-smoke") },
  };

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-stage-"));
  const html = path.join(dir, "index.html");
  fs.writeFileSync(html, "<!doctype html><html><head><title>x</title></head><body><h1>stage</h1></body></html>", "utf8");

  const mod = await import(pathToFileURL(path.join(stage, "main.js")).href);
  await mod.onLoad();

  const names = tools.map((t) => t.name).sort();
  const expect = ["preview_page", "read_selection", "style_selection"];
  if (JSON.stringify(names) !== JSON.stringify(expect)) {
    throw new Error(`注册的工具不对：${names.join(",")}（应是 ${expect.join(",")}）`);
  }

  const opened = await mod.onPanelInvoke("vision.open", { path: html });
  if (!opened?.ok || !opened.url) throw new Error("打开预览失败：" + JSON.stringify(opened));
  const res = await fetch(opened.url);
  const body = await res.text();
  if (!res.ok || !body.includes("/__dsh_design__/picker.js")) throw new Error("预览页没注入 picker（serve.js 读不到 picker.js？）");
  const bridge = new URL("/__dsh_design__/bridge", opened.url).href;
  const bridgeRes = await fetch(bridge + "?since=0");
  const polled = await bridgeRes.json();
  if (!bridgeRes.ok || !Array.isArray(polled.messages)) throw new Error("桥不可用：" + JSON.stringify(polled));
  await mod.onPanelInvoke("vision.close", {});
  await mod.onUnload();

  const left = tools.length;
  if (left) throw new Error("onUnload 后还剩工具没注销：" + tools.map((t) => t.name).join(","));
  fs.rmSync(dir, { recursive: true, force: true });
  return names;
}

const entries = collect();
copyIntoStage(entries);

const bytes = entries.reduce((sum, e) => sum + e.size, 0);
console.log(`已铺到 dist/stage：${entries.length} 个文件，${(bytes / 1024).toFixed(0)} KB`);
const biggest = [...entries].sort((a, b) => b.size - a.size).slice(0, 5);
for (const e of biggest) console.log(`  ${String(Math.round(e.size / 1024)).padStart(5)} KB  ${e.rel}`);

if (!noSmoke) {
  const names = await smoke(entries);
  console.log(`冒烟通过：工具 ${names.join(", ")}；预览页注入 picker、桥可用、卸载关服`);
}

console.log("\n下一步：在 PI-Desktop 里对 dist/stage 运行 PluginPack，生成 dist/stage/dist/<id>-<version>.piplug");
