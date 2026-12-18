/**
 * 样式写回（PI-Desktop 适配，V0.5）。
 *
 * 上游 DSH 的「调样式」是把改动写进元素原本的规则里，那一层在 DSH 宿主，这里没有。
 * 这版改成**覆盖层**：在文件 `<head>` 末尾维护一段 `<style data-vision-edits>`，
 * 按元素的选择器（picker 的 cssPath）建立/更新一条规则，默认带 `!important` 压过原样式。
 *
 * 规矩：
 *   - 只有这一段的规则归插件管；文件里其他样式一个字节都不动。
 *   - 同一个选择器再次写回是「合并」：同属性覆盖，值为 null / "" 表示删掉这个属性。
 *   - 规则里的属性删空后，整条规则去掉；所有规则都空了，整段样式块去掉（等于恢复原样）。
 *   - 输出稳定（属性按插入顺序），重复写回不会让文件越滚越大。
 */

export const EDITS_ATTR = "data-vision-edits";
const BLOCK_RE = /<style\s+data-vision-edits\s*>([\s\S]*?)<\/style\s*>/i;
const HEAD_END_RE = /<\/head\s*>/i;
const BLOCK_NOTE = "/* 视界设计工作台：改过的样式（重复执行就地更新；整段删掉即恢复原样） */";

const PROP_RE = /^(--[a-zA-Z0-9_-]+|[a-zA-Z][a-zA-Z0-9-]*)$/;
/** 值是字符串，不能带 CSS 结构字符（不然能拼出任意规则） */
const BAD_VALUE_RE = /[;{}<>]|[\r\n]/;

/** 解析已有样式块里的规则 → [{ selector, props: [[k, v]] }] */
export function parseRules(css) {
  const rules = [];
  // 去掉注释（块里第一行就是一条说明注释，不去掉会被当成选择器的一部分）
  const clean = String(css || "").replace(/\/\*[\s\S]*?\*\//g, "");
  const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = ruleRe.exec(clean))) {
    const selector = m[1].trim();
    if (!selector) continue;
    const props = [];
    for (const part of m[2].split(";")) {
      const text = part.trim();
      if (!text) continue;
      const at = text.indexOf(":");
      if (at < 0) continue;
      const name = text.slice(0, at).trim();
      const value = text.slice(at + 1).trim();
      if (name && value) props.push([name, value]);
    }
    if (props.length) rules.push({ selector, props });
  }
  return rules;
}

/** 规则 → 样式块的内文（确定性格式） */
function serializeRules(rules) {
  const lines = [BLOCK_NOTE];
  for (const rule of rules) {
    lines.push(rule.selector + " {");
    for (const [name, value] of rule.props) lines.push("  " + name + ": " + value + ";");
    lines.push("}");
  }
  return lines.join("\n");
}

function formatBlock(rules) {
  return "<style " + EDITS_ATTR + ">\n" + serializeRules(rules) + "\n</style>";
}

/** 文件里有没有插件维护的样式块 */
export function hasEditsBlock(html) {
  return BLOCK_RE.test(String(html == null ? "" : html));
}

/** 读某个选择器当前的覆盖（没写过返回 null） */
export function readStyleRule(html, selector) {
  const want = String(selector == null ? "" : selector).trim();
  if (!want) return null;
  const hit = BLOCK_RE.exec(String(html == null ? "" : html));
  if (!hit) return null;
  const rule = parseRules(hit[1]).find((r) => r.selector === want);
  if (!rule) return null;
  const out = {};
  for (const [name, value] of rule.props) out[name] = value;
  return out;
}

function checkSelector(selector) {
  const value = String(selector == null ? "" : selector).trim();
  if (!value) return { error: "选择器是空的" };
  if (value.length > 300) return { error: "选择器太长（>300）" };
  // `>` 是子选择器（picker 的 cssPath 就带它），必须放行；`<` 会提前关掉 <style>，得拦
  if (/[{}<;]/.test(value) || /[\r\n]/.test(value) || value.includes("/*") || value.includes("*/")) {
    return { error: "选择器里有 CSS / HTML 结构字符（{ } < ; 换行 或注释符），拒绝写回" };
  }
  return { selector: value };
}

/**
 * 往覆盖层里写一个元素的样式。
 * @param {string} html 整个 HTML 文件文本
 * @param {string} selector 元素的选择器（picker 的 cssPath）
 * @param {Record<string, string|number|null>} styles 属性 → 值；null / "" 表示删掉这个属性
 * @param {{ important?: boolean }} options important 默认 true（压过设计稿自带样式）
 * @returns {{ ok: true, text: string, selector: string, styles: Record<string,string>, created: boolean }
 *          | { ok: false, error: string }}
 */
export function upsertStyleRule(html, selector, styles, options = {}) {
  const source = String(html == null ? "" : html);
  const checked = checkSelector(selector);
  if (checked.error) return { ok: false, error: checked.error };
  const target = checked.selector;
  if (!styles || typeof styles !== "object" || Array.isArray(styles)) {
    return { ok: false, error: "styles 要是「CSS 属性 → 值」的对象" };
  }
  const important = options.important !== false;

  const hit = BLOCK_RE.exec(source);
  const rules = hit ? parseRules(hit[1]) : [];
  const created = !hit;
  let rule = rules.find((r) => r.selector === target);
  if (!rule) {
    rule = { selector: target, props: [] };
    rules.push(rule);
  }

  const entries = Object.entries(styles);
  if (!entries.length) return { ok: false, error: "styles 是空的，什么也没改" };
  for (const [rawName, rawValue] of entries) {
    const name = String(rawName).trim().toLowerCase();
    if (!PROP_RE.test(name)) return { ok: false, error: `CSS 属性名不合法：${rawName}` };
    const remove = rawValue === null || rawValue === "" || (typeof rawValue === "string" && !rawValue.trim());
    const at = rule.props.findIndex(([k]) => k === name);
    if (remove) {
      if (at >= 0) rule.props.splice(at, 1);
      continue;
    }
    if (typeof rawValue !== "string" && typeof rawValue !== "number") {
      return { ok: false, error: `${name} 的值要是字符串或数字` };
    }
    let value = String(rawValue).trim();
    if (BAD_VALUE_RE.test(value)) return { ok: false, error: `${name} 的值里有 ; { } < > 或换行：${value}` };
    if (value.length > 200) return { ok: false, error: `${name} 的值太长（>200）` };
    if (important && !/!important$/i.test(value)) value += " !important";
    if (at >= 0) rule.props[at][1] = value;
    else rule.props.push([name, value]);
  }

  const kept = rules.filter((r) => r.props.length);
  let text;
  if (!kept.length) {
    // 没有规则了：整段样式块删掉（连同它前面的换行）
    text = hit ? source.slice(0, hit.index).replace(/\n+$/, "\n") + source.slice(hit.index + hit[0].length).replace(/^\n+/, "") : source;
  } else if (hit) {
    text = source.slice(0, hit.index) + formatBlock(kept) + source.slice(hit.index + hit[0].length);
  } else {
    const block = formatBlock(kept);
    const head = HEAD_END_RE.exec(source);
    text = head ? source.slice(0, head.index) + block + "\n" + source.slice(head.index) : block + "\n" + source;
  }

  const merged = {};
  const finalRule = kept.find((r) => r.selector === target);
  if (finalRule) for (const [k, v] of finalRule.props) merged[k] = v;
  return { ok: true, text, selector: target, styles: merged, created };
}
