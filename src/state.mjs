import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export function ensureDir(dir) {
  mkdirSync(dir, { recursive: true });
}

export function nowIso() {
  return new Date().toISOString();
}

export function statePath(stateDir) {
  return join(stateDir, "night-shift-state.json");
}

export function loadState(stateDir) {
  const file = statePath(stateDir);
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, "utf8"));
}

export function saveState(stateDir, state) {
  ensureDir(stateDir);
  const file = statePath(stateDir);
  const tmp = `${file}.tmp`;
  const next = { ...state, lastUpdatedAt: nowIso() };
  const payload = JSON.stringify(next, null, 2);

  writeFileSync(tmp, payload, "utf8");
  try {
    renameSync(tmp, file);
  } catch (error) {
    // OneDrive/sync tools can occasionally remove the temp file before rename.
    // Fall back to a direct write so the run can continue safely.
    if (error?.code === "ENOENT" || error?.code === "EPERM" || error?.code === "EBUSY") {
      ensureDir(stateDir);
      writeFileSync(file, payload, "utf8");
      try { rmSync(tmp, { force: true }); } catch { /* ignore */ }
      return next;
    }
    throw error;
  }
  return next;
}

export function clearState(stateDir) {
  const file = statePath(stateDir);
  if (existsSync(file)) {
    const backup = file.replace(/\.json$/, `.backup-${Date.now()}.json`);
    renameSync(file, backup);
    return backup;
  }
  return null;
}

export function createInitialState({ targetRepo, maxCycles, cycleMinutes, demo }) {
  return {
    version: 1,
    runId: `night-shift-${Date.now()}`,
    startedAt: nowIso(),
    status: "running",
    targetRepo,
    demo: Boolean(demo),
    maxCycles,
    cycleMinutes,
    cycle: 1,
    phase: "scan", // scan -> plan -> execute -> verify -> report -> sleep -> scan ...
    findings: [],
    tasks: [],
    currentTaskIndex: 0,
    completedTasks: [],
    failedTasks: [],
    verifications: [],
    reports: [],
    lastCompletedStep: null,
    lastError: null,
    history: []
  };
}
