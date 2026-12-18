/**
 * 页面里就地改字的写回（PI-Desktop 适配，V0.4）。
 *
 * 上游（DSH）把「按文字找回源码」放在宿主里，这个仓库里没有那一层，
 * 所以插件进程自己实现：拿 picker 报上来的「这段文字 + 它是第几次出现」，
 * 在 HTML 的文字部分数到同一处，换成新文字。
 *
 * 语义对齐 lib/picker.js：
 *   - normWs：空白（含 \u00a0）折叠成一个空格并 trim；
 *   - nth：文档顺序里，在本文字节点之前，同样的整段文字出现过几次（0 起）；
 *   - NO_TEXT：SCRIPT / STYLE / TEXTAREA / NOSCRIPT / TEMPLATE / TITLE 里的字不算。
 */

const NO_TEXT = new Set(["script", "style", "textarea", "noscript", "template", "title"]);
const WS = /[\s\u00a0]/;
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };

/** 和 picker 的 normWs 一致：空白折叠成一个空格并 trim */
export function normWs(value) {
  return String(value == null ? "" : value)
    .replace(/[\s\u00a0]+/g, " ")
    .trim();
}

/** 把文字片段里的 &…; 解开，同时记住每个字符在原文里的区间（UTF-16 单位一一对应） */
function decode(raw) {
  const chars = [];
  const starts = [];
  const ends = [];
  let i = 0;
  while (i < raw.length) {
    if (raw[i] === "&") {
      const semi = raw.indexOf(";", i + 1);
      if (semi > i && semi - i <= 10) {
        const body = raw.slice(i + 1, semi);
        let decoded = null;
        if (/^#\d+$/.test(body)) decoded = String.fromCodePoint(Number(body.slice(1)));
        else if (/^#[xX][0-9a-fA-F]+$/.test(body)) decoded = String.fromCodePoint(parseInt(body.slice(2), 16));
        else if (Object.prototype.hasOwnProperty.call(ENTITIES, body.toLowerCase())) decoded = ENTITIES[body.toLowerCase()];
        if (decoded) {
          for (let k = 0; k < decoded.length; k++) {
            chars.push(decoded[k]);
            starts.push(i);
            ends.push(semi + 1);
          }
          i = semi + 1;
          continue;
        }
      }
    }
    chars.push(raw[i]);
    starts.push(i);
    ends.push(i + 1);
    i += 1;
  }
  return { chars, starts, ends };
}

/** 归一化，同时把归一化后的每个字符映回原文区间 */
function normalize(chars, starts, ends) {
  const outChars = [];
  const outStarts = [];
  const outEnds = [];
  let i = 0;
  while (i < chars.length) {
    if (WS.test(chars[i])) {
      let j = i;
      while (j < chars.length && WS.test(chars[j])) j += 1;
      // 只有前面已经有字才记一个空格：trim 掉开头的空白
      if (outChars.length) {
        outChars.push(" ");
        outStarts.push(starts[i]);
        outEnds.push(ends[j - 1]);
      }
      i = j;
      continue;
    }
    outChars.push(chars[i]);
    outStarts.push(starts[i]);
    outEnds.push(ends[i]);
    i += 1;
  }
  // trim 掉末尾那个空格（它来自末尾的空白run）
  if (outChars.length && outChars[outChars.length - 1] === " ") {
    outChars.pop();
    outStarts.pop();
    outEnds.pop();
  }
  return { text: outChars.join(""), starts: outStarts, ends: outEnds };
}

/**
 * 把 HTML 切成文字片段区间：跳过标签、注释，以及 NO_TEXT 标签里的内容。
 * @returns {{ start: number, end: number }[]}
 */
export function textRuns(html) {
  const source = String(html == null ? "" : html);
  const runs = [];
  const n = source.length;
  let i = 0;
  let textStart = -1;
  const flush = (end) => {
    if (textStart >= 0 && end > textStart) runs.push({ start: textStart, end });
    textStart = -1;
  };
  while (i < n) {
    if (source.startsWith("<!--", i)) {
      flush(i);
      const end = source.indexOf("-->", i + 4);
      i = end < 0 ? n : end + 3;
      continue;
    }
    if (source[i] === "<") {
      const m = /^<\/?([a-zA-Z][a-zA-Z0-9:-]*)/.exec(source.slice(i, i + 40));
      if (!m) {
        // 裸的 <（比如文字里的 a < b）：当普通文字
        if (textStart < 0) textStart = i;
        i += 1;
        continue;
      }
      flush(i);
      const closing = source[i + 1] === "/";
      const name = m[1].toLowerCase();
      let j = i + 1;
      let quote = "";
      while (j < n) {
        const c = source[j];
        if (quote) {
          if (c === quote) quote = "";
        } else if (c === '"' || c === "'") quote = c;
        else if (c === ">") break;
        j += 1;
      }
      if (j >= n) break;
      const selfClosing = source[j - 1] === "/";
      i = j + 1;
      if (!closing && !selfClosing && NO_TEXT.has(name)) {
        const re = new RegExp("</" + name + "\\s*>", "i");
        const hit = re.exec(source.slice(i));
        i = hit ? i + hit.index + hit[0].length : n;
      }
      continue;
    }
    if (textStart < 0) textStart = i;
    i += 1;
  }
  flush(n);
  return runs;
}

/** 写回文件时把新文字转回 HTML 文本 */
export function escapeText(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * 把 HTML 文字部分里第 nth 次（0 起、文档顺序）出现的整段文字 want 换成 after。
 * @returns {{ ok: true, text: string, at: number, replaced: string, occurrences: number }
 *          | { ok: false, error: string, occurrences?: number }}
 */
export function replaceNthText(html, want, nth, after) {
  const source = String(html == null ? "" : html);
  const target = normWs(want);
  const index = Number.isFinite(Number(nth)) ? Math.max(0, Math.trunc(Number(nth))) : 0;
  if (!target) return { ok: false, error: "要改的文字是空的" };

  let seen = 0;
  for (const run of textRuns(source)) {
    const raw = source.slice(run.start, run.end);
    const { chars, starts, ends } = decode(raw);
    const norm = normalize(chars, starts, ends);
    let from = 0;
    for (;;) {
      const hit = norm.text.indexOf(target, from);
      if (hit < 0) break;
      if (seen === index) {
        const rawStart = run.start + norm.starts[hit];
        const rawEnd = run.start + norm.ends[hit + target.length - 1];
        return {
          ok: true,
          text: source.slice(0, rawStart) + escapeText(after) + source.slice(rawEnd),
          at: rawStart,
          replaced: source.slice(rawStart, rawEnd),
          occurrences: seen + 1,
        };
      }
      seen += 1;
      from = hit + target.length;
    }
  }
  return {
    ok: false,
    error: `没找到要改的文字「${target.slice(0, 40)}」第 ${index + 1} 处（全文只数到 ${seen} 处）`,
    occurrences: seen,
  };
}
