import { existsSync, readFileSync } from "node:fs";
import { extname } from "node:path";

function lcsTable(a, b) {
  const n = a.length;
  const m = b.length;
  // Memory-friendly enough for small repair files.
  const dp = Array.from({ length: n + 1 }, () => Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  return dp;
}

function diffLines(oldLines, newLines) {
  const dp = lcsTable(oldLines, newLines);
  const out = [];
  let i = 0;
  let j = 0;
  while (i < oldLines.length && j < newLines.length) {
    if (oldLines[i] === newLines[j]) {
      out.push({ type: " ", line: oldLines[i], oldNo: i + 1, newNo: j + 1 });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ type: "-", line: oldLines[i], oldNo: i + 1, newNo: null });
      i++;
    } else {
      out.push({ type: "+", line: newLines[j], oldNo: null, newNo: j + 1 });
      j++;
    }
  }
  while (i < oldLines.length) {
    out.push({ type: "-", line: oldLines[i], oldNo: i + 1, newNo: null });
    i++;
  }
  while (j < newLines.length) {
    out.push({ type: "+", line: newLines[j], oldNo: null, newNo: j + 1 });
    j++;
  }
  return out;
}

function buildHunks(entries, context = 3) {
  const changed = entries
    .map((e, index) => ({ ...e, index }))
    .filter((e) => e.type !== " ");
  if (!changed.length) return [];

  const windows = [];
  for (const c of changed) {
    const start = Math.max(0, c.index - context);
    const end = Math.min(entries.length - 1, c.index + context);
    const last = windows[windows.length - 1];
    if (last && start <= last.end + 1) last.end = Math.max(last.end, end);
    else windows.push({ start, end });
  }

  return windows.map((w) => {
    const slice = entries.slice(w.start, w.end + 1);
    const oldStart = slice.find((e) => e.oldNo !== null)?.oldNo || 1;
    const newStart = slice.find((e) => e.newNo !== null)?.newNo || 1;
    const oldLines = slice.filter((e) => e.type !== "+").length;
    const newLines = slice.filter((e) => e.type !== "-").length;
    const lines = [
      `@@ -${oldStart},${oldLines} +${newStart},${newLines} @@`,
      ...slice.map((e) => `${e.type}${e.line}`)
    ];
    return { oldStart, oldLines, newStart, newLines, lines };
  });
}

export function createUnifiedDiff({
  beforeText,
  afterText,
  filePath = "file",
  context = 3
}) {
  const before = String(beforeText ?? "");
  const after = String(afterText ?? "");
  if (before === after) {
    return {
      changed: false,
      diff: "",
      added: 0,
      removed: 0,
      hunks: 0
    };
  }
  const oldLines = before.split(/\r?\n/);
  const newLines = after.split(/\r?\n/);
  const entries = diffLines(oldLines, newLines);
  const hunks = buildHunks(entries, context);
  const added = entries.filter((e) => e.type === "+").length;
  const removed = entries.filter((e) => e.type === "-").length;
  const header = [
    `--- a/${filePath}`,
    `+++ b/${filePath}`
  ];
  const diff = [...header, ...hunks.flatMap((h) => h.lines)].join("\n");
  return { changed: true, diff, added, removed, hunks: hunks.length };
}

export function diffTextOrBinary({ beforeText, afterText, filePath }) {
  const ext = extname(filePath || "").toLowerCase();
  const binaryLike = [".png", ".jpg", ".jpeg", ".gif", ".pdf", ".zip"].includes(ext);
  if (binaryLike) {
    const changed = beforeText !== afterText;
    return {
      changed,
      diff: changed ? `Binary file changed: ${filePath}` : "",
      added: 0,
      removed: 0,
      hunks: changed ? 1 : 0,
      binary: true
    };
  }
  return diffTextOrBinaryText({ beforeText, afterText, filePath });
}

function diffTextOrBinaryText({ beforeText, afterText, filePath }) {
  return { ...createUnifiedDiff({ beforeText, afterText, filePath }), binary: false };
}

export function readFileText(file) {
  if (!existsSync(file)) return null;
  return readFileSync(file, "utf8");
}
