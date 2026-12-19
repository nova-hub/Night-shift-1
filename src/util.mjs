import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

export function ensureDir(dir) {
  mkdirSync(dir, { recursive: true });
}

export function nowIso() {
  return new Date().toISOString();
}

/**
 * Resolve `candidate` and only return it when it stays inside `base`.
 * Returns null when the path escapes the base directory.
 */
export function safeResolve(base, candidate) {
  const baseResolved = resolve(base);
  const full = resolve(candidate);
  const rel = relative(baseResolved, full);
  if (rel === "") return full;
  if (rel.startsWith("..") || isAbsolute(rel)) return null;
  return full;
}

export function safeJoin(base, ...parts) {
  return safeResolve(base, resolve(base, ...parts));
}

export function isSafeId(value, pattern = /^[A-Za-z0-9._:-]{1,120}$/) {
  return typeof value === "string" && pattern.test(value);
}

export function hashShort(value, length = 10) {
  return createHash("sha1").update(String(value)).digest("hex").slice(0, length);
}

const SECRET_KEY_PATTERN = /(token|secret|password|passwd|authorization|cookie|api[_-]?key|credential|private[_-]?key)/i;

export function redactText(value) {
  let text = String(value ?? "");
  text = text.replace(/AIza[0-9A-Za-z\-_]{10,}/g, "[REDACTED_KEY]");
  text = text.replace(/sk-[A-Za-z0-9_-]{12,}/g, "[REDACTED_KEY]");
  text = text.replace(/gh[pousr]_[A-Za-z0-9]{20,}/g, "[REDACTED_TOKEN]");
  text = text.replace(/squ_[A-Za-z0-9]{16,}/g, "[REDACTED_TOKEN]");
  text = text.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]");
  text = text.replace(/((?:api[_-]?key|token|secret|password)\s*[=:]\s*)[^\s"',;]+/gi, "$1[REDACTED]");
  return text;
}

export function redactValue(value, depth = 0) {
  if (depth > 6 || value === null || value === undefined) return value;
  if (typeof value === "string") return redactText(value);
  if (typeof value !== "object") return value;
  if (Array.isArray(value)) return value.slice(0, 200).map((item) => redactValue(item, depth + 1));
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (SECRET_KEY_PATTERN.test(key)) out[key] = "[REDACTED]";
    else out[key] = redactValue(item, depth + 1);
  }
  return out;
}

export function readJsonIfExists(file) {
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}

export function readTextIfExists(file, encoding = "utf8") {
  if (!existsSync(file)) return null;
  try {
    return readFileSync(file, encoding);
  } catch {
    return null;
  }
}

export function readJsonl(file, limit = 500) {
  if (!existsSync(file)) return [];
  let lines = [];
  try {
    lines = readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean);
  } catch {
    return [];
  }
  return lines.slice(-limit).map((line) => {
    try {
      return JSON.parse(line);
    } catch {
      return { ts: null, level: "error", message: "Invalid log line", data: { preview: line.slice(0, 200) } };
    }
  });
}

export function writeJsonAtomic(file, value) {
  ensureDir(dirname(file));
  const payload = JSON.stringify(redactValue(value), null, 2);
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, payload, "utf8");
  try {
    renameSync(tmp, file);
  } catch (error) {
    // OneDrive sync can remove the temp file before rename; fall back to a direct write.
    if (error?.code === "ENOENT" || error?.code === "EPERM" || error?.code === "EBUSY") {
      ensureDir(dirname(file));
      writeFileSync(file, payload, "utf8");
      try {
        rmSync(tmp, { force: true });
      } catch {
        /* ignore */
      }
    } else {
      throw error;
    }
  }
  return value;
}

export function appendJsonl(file, entry) {
  ensureDir(dirname(file));
  appendFileSync(file, JSON.stringify(redactValue(entry)) + "\n", "utf8");
}

export function writeTextAtomic(file, text) {
  ensureDir(dirname(file));
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, String(text), "utf8");
  try {
    renameSync(tmp, file);
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "EPERM" || error?.code === "EBUSY") {
      writeFileSync(file, String(text), "utf8");
      try {
        rmSync(tmp, { force: true });
      } catch {
        /* ignore */
      }
    } else {
      throw error;
    }
  }
}

export function copyDirectory(src, dst, { skipNames = ["node_modules", ".git"] } = {}) {
  ensureDir(dirname(dst));
  cpSync(src, dst, {
    recursive: true,
    force: true,
    errorOnExist: false,
    filter: (source) => {
      const rel = relative(src, source);
      if (!rel) return true;
      const name = rel.split(/[\\/]/)[0];
      return !skipNames.includes(name);
    }
  });
}

/**
 * Spawn a process without a shell. Captures stdout/stderr and enforces a timeout.
 */
export function runCommand(command, args = [], { cwd, timeoutMs = 60000, env, maxOutput = 200000 } = {}) {
  return new Promise((resolvePromise) => {
    const startedAt = Date.now();
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    let child;

    try {
      child = spawn(command, args, {
        cwd,
        env: env || process.env,
        windowsHide: true,
        shell: false
      });
    } catch (error) {
      resolvePromise({
        ok: false,
        code: null,
        stdout: "",
        stderr: "",
        timedOut: false,
        error: error.message,
        durationMs: Date.now() - startedAt
      });
      return;
    }

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGKILL");
      } catch {
        /* ignore */
      }
    }, Math.max(100, timeoutMs));

    const append = (chunk, which) => {
      const text = chunk.toString();
      if (which === "stdout") {
        stdout += text;
        if (stdout.length > maxOutput) stdout = stdout.slice(-maxOutput);
      } else {
        stderr += text;
        if (stderr.length > maxOutput) stderr = stderr.slice(-maxOutput);
      }
    };

    child.stdout?.on("data", (chunk) => append(chunk, "stdout"));
    child.stderr?.on("data", (chunk) => append(chunk, "stderr"));

    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({
        ok: false,
        code: null,
        stdout,
        stderr,
        timedOut,
        error: error.message,
        durationMs: Date.now() - startedAt
      });
    });

    child.on("close", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({
        ok: !timedOut && code === 0,
        code: code ?? null,
        signal: signal || null,
        stdout,
        stderr,
        timedOut,
        durationMs: Date.now() - startedAt
      });
    });
  });
}

export function sleep(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

export function truncateText(value, max = 600) {
  const text = String(value ?? "").trim();
  if (text.length <= max) return text;
  return `${text.slice(0, max)}…`;
}

export function relativeSafe(base, file) {
  const rel = relative(base, file);
  if (rel.startsWith("..") || isAbsolute(rel)) return null;
  return rel.replace(/\\/g, "/");
}

export function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function parseJsonLines(text) {
  const out = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      out.push(JSON.parse(trimmed));
    } catch {
      /* ignore non-JSON diagnostic lines */
    }
  }
  return out;
}

export function buildProjectPaths(rootDir, dataRoot = rootDir) {
  const root = resolve(rootDir);
  const data = resolve(dataRoot);
  return {
    rootDir: root,
    dataRoot: data,
    uiDir: join(root, "ui"),
    docsDir: join(root, "docs"),
    sampleRepoDir: join(root, "sample-repo"),
    stateDir: join(data, "state"),
    runsDir: join(data, "runs"),
    reportsDir: join(data, "reports"),
    auditDir: join(data, "state", "audit"),
    recoveryDir: join(data, "state", "recovery"),
    repairsDir: join(data, "state", "repairs"),
    demoWorkspaceDir: join(data, "state", "demo-workspace", "sample-repo")
  };
}
