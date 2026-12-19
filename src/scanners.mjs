import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { scanAudit, scanMissingScripts, scanOutdatedDeps, scanTodos } from "./tools.mjs";

const SOURCE_EXTENSIONS = new Set([".js", ".mjs", ".cjs", ".jsx", ".ts", ".tsx"]);
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "coverage", "state", "runs", "reports"]);

function walkFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function relPath(root, file) {
  return relative(root, file).replace(/\\/g, "/");
}

function isTestFile(path) {
  const normalized = String(path).replace(/\\/g, "/");
  if (/(^|\/)(test|tests|__tests__)(\/|$)/i.test(normalized)) return true;
  return /\.(test|spec)\.[cm]?[jt]sx?$/i.test(normalized) || /(^|\/)test\.[cm]?[jt]sx?$/i.test(normalized);
}

function readText(file) {
  try {
    const stat = readFileSync(file);
    if (stat.length > 250000) return null;
    return stat.toString("utf8");
  } catch {
    return null;
  }
}

export function scanMissingTests(targetRepo) {
  const files = walkFiles(targetRepo).filter((f) => SOURCE_EXTENSIONS.has(`.${f.split(".").pop()?.toLowerCase()}`));
  const testFiles = files.filter((f) => isTestFile(relPath(targetRepo, f)));
  const testText = testFiles.map((f) => readText(f) || "").join("\n");
  const items = [];

  if (!testFiles.length) {
    items.push({
      type: "missing_tests",
      name: "test suite",
      severity: "medium",
      detail: "No test files were discovered by the static test scanner.",
      evidence: { reason: "no test files found", scannedFiles: files.length }
    });
  }

  for (const file of files) {
    if (isTestFile(relPath(targetRepo, file))) continue;
    const text = readText(file);
    if (!text) continue;
    const lines = text.split(/\r?\n/);
    lines.forEach((line, index) => {
      const matches = [
        ...line.matchAll(/export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/g),
        ...line.matchAll(/export\s+(?:const|let|class)\s+([A-Za-z_$][\w$]*)/g)
      ];
      for (const match of matches) {
        const name = match[1];
        if (!name || new RegExp(`\\b${name.replace(/[$]/g, "\\$")}\\b`).test(testText)) continue;
        items.push({
          type: "missing_tests",
          name,
          file: relPath(targetRepo, file),
          line: index + 1,
          severity: "medium",
          detail: `Export '${name}' is not referenced by any discovered test file (static reference check).`,
          evidence: { symbol: name, file: relPath(targetRepo, file), line: index + 1, testFiles: testFiles.map((f) => relPath(targetRepo, f)) }
        });
      }
    });
  }

  return {
    name: "missing_tests",
    ok: true,
    items: items.slice(0, 30),
    note: items.length
      ? `Found ${items.length} untested export(s)${testFiles.length ? "" : " and no test files"}`
      : "All discovered exports are referenced by test files"
  };
}

export function scanCodePatterns(targetRepo) {
  const patterns = [
    {
      rule: "no-eval",
      type: "security_pattern",
      severity: "high",
      regex: /\beval\s*\(/g,
      detail: "Dynamic eval() execution detected."
    },
    {
      rule: "no-empty-catch",
      type: "code_smell",
      severity: "low",
      regex: /\bcatch\s*\([^)]*\)\s*\{\s*\}/g,
      detail: "Empty catch block hides errors."
    },
    {
      rule: "no-loose-equality",
      type: "code_smell",
      severity: "low",
      regex: /(^|[^=!<>])==([^=]|$)|(^|[^!])!=([^=]|$)/g,
      detail: "Loose equality comparison detected."
    },
    {
      rule: "no-console-log",
      type: "code_smell",
      severity: "low",
      regex: /\bconsole\.log\s*\(/g,
      detail: "Debug console.log call detected in source."
    }
  ];

  const items = [];
  for (const file of walkFiles(targetRepo)) {
    const path = relPath(targetRepo, file);
    if (!SOURCE_EXTENSIONS.has(`.${file.split(".").pop()?.toLowerCase()}`)) continue;
    if (isTestFile(path)) continue;
    const text = readText(file);
    if (!text) continue;
    for (const pattern of patterns) {
      const lines = text.split(/\r?\n/);
      lines.forEach((line, index) => {
        pattern.regex.lastIndex = 0;
        if (!pattern.regex.test(line)) return;
        items.push({
          type: pattern.type,
          name: pattern.rule,
          rule: pattern.rule,
          severity: pattern.severity,
          file: path,
          line: index + 1,
          text: line.trim().slice(0, 160),
          detail: pattern.detail,
          evidence: { rule: pattern.rule, file: path, line: index + 1, text: line.trim().slice(0, 160) }
        });
      });
    }
  }
  return {
    name: "code_patterns",
    ok: true,
    items: items.slice(0, 50),
    note: items.length ? `Found ${items.length} static code pattern item(s)` : "No static code smell patterns matched"
  };
}

/**
 * Fast scanners only: no network and no npm subprocesses.
 */
export function runQuickScans(targetRepo) {
  const runners = [scanTodos, scanMissingScripts, scanMissingTests, scanCodePatterns];
  return runners.map((runner) => {
    try {
      return runner(targetRepo);
    } catch (error) {
      return { name: runner.name, ok: false, items: [], note: `Scanner failed: ${String(error.message || error).slice(0, 160)}` };
    }
  });
}

/**
 * Full repository scan including npm registry and Sonar data.
 */
export async function runRepositoryScans(targetRepo) {
  const runners = [scanOutdatedDeps, scanAudit, scanTodos, scanMissingScripts, scanMissingTests, scanCodePatterns];
  return Promise.all(runners.map(async (runner) => {
    try {
      return await runner(targetRepo);
    } catch (error) {
      return { name: runner.name, ok: false, items: [], note: `Scanner failed: ${String(error.message || error).slice(0, 160)}` };
    }
  }));
}

export { isTestFile, walkFiles };
