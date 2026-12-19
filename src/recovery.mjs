import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { appendJsonl, copyDirectory, nowIso, readJsonIfExists, readJsonl, redactText, relativeSafe, runCommand, truncateText, writeJsonAtomic } from "./util.mjs";

const STEPS = [
  { id: "prepare", title: "Prepare isolated workspace" },
  { id: "crash", title: "Interrupted run (pull the plug)" },
  { id: "checkpoint", title: "Inspect last valid checkpoint" },
  { id: "resume", title: "Resume from checkpoint" },
  { id: "verify", title: "Recovery verification" }
];

function taskKey(task) {
  return `${task.kind}::${task.target}::${task.title}`;
}

function duplicates(tasks = []) {
  const seen = new Set();
  const dup = [];
  for (const task of tasks) {
    const key = taskKey(task);
    if (seen.has(key)) dup.push(key);
    seen.add(key);
  }
  return dup;
}

function stateSummary(state) {
  if (!state) return null;
  return {
    status: state.status || null,
    phase: state.phase || null,
    cycle: state.cycle ?? null,
    currentTaskIndex: state.currentTaskIndex ?? 0,
    totalTasks: (state.tasks || []).length,
    completedCount: (state.completedTasks || []).length,
    failedCount: (state.failedTasks || []).length,
    completedTitles: (state.completedTasks || []).map((t) => t.title),
    lastCompletedStep: state.lastCompletedStep || null,
    lastUpdatedAt: state.lastUpdatedAt || null,
    resumeEvents: (state.history || []).filter((h) => h.event === "resumed").length,
    taskKeys: (state.completedTasks || []).map(taskKey)
  };
}

function tail(text, lines = 24) {
  return String(text || "").split(/\r?\n/).filter(Boolean).slice(-lines);
}

export function createRecoveryManager({ paths, rootDir = paths.rootDir, commandRunner = runCommand } = {}) {
  const stateFile = join(paths.recoveryDir, "last-run.json");
  const historyFile = join(paths.recoveryDir, "history.jsonl");
  const cliEntry = join(rootDir, "src", "index.mjs");
  let running = false;

  function save(job) {
    writeJsonAtomic(stateFile, job);
  }

  function getStatus() {
    return readJsonIfExists(stateFile);
  }

  function getHistory(limit = 10) {
    return readJsonl(historyFile, limit);
  }

  function setStep(job, id, patch) {
    const step = job.steps.find((s) => s.id === id);
    if (!step) return;
    Object.assign(step, patch);
    save(job);
  }

  async function runStep(job, id, fn) {
    const started = Date.now();
    setStep(job, id, { status: "running", startedAt: nowIso() });
    try {
      const detail = await fn();
      setStep(job, id, {
        status: "done",
        completedAt: nowIso(),
        durationMs: Date.now() - started,
        detail: truncateText(String(detail || "done"), 500)
      });
      return detail;
    } catch (error) {
      setStep(job, id, {
        status: "failed",
        completedAt: nowIso(),
        durationMs: Date.now() - started,
        detail: truncateText(redactText(error.message), 400)
      });
      throw error;
    }
  }

  async function execute(job, { crashAfter }) {
    const runRoot = join(paths.recoveryDir, "runs", job.id);
    const workspace = join(runRoot, "workspace");
    const stateDir = join(runRoot, "state");
    const runsDir = join(runRoot, "runs");
    const reportsDir = join(runRoot, "reports");
    const statePath = join(stateDir, "night-shift-state.json");
    let crashState = null;
    let finalState = null;

    try {
      await runStep(job, "prepare", () => {
        copyDirectory(paths.sampleRepoDir, workspace);
        return "Fresh isolated copy of sample-repo created for this demo";
      });

      const baseArgs = [
        cliEntry,
        "--demo",
        "--target",
        workspace,
        "--state-dir",
        stateDir,
        "--runs-dir",
        runsDir,
        "--reports-dir",
        reportsDir
      ];

      await runStep(job, "crash", async () => {
        const result = await commandRunner(process.execPath, [...baseArgs, "--crash-after", String(crashAfter)], {
          cwd: rootDir,
          timeoutMs: 120000
        });
        job.crash = {
          exitCode: result.code,
          timedOut: result.timedOut,
          durationMs: result.durationMs,
          stdoutTail: tail(result.stdout),
          stderrTail: tail(result.stderr),
          logLabel: relativeSafe(paths.dataRoot, runsDir)
        };
        save(job);
        return `Process exited with code ${result.code} after ${crashAfter} task executions`;
      });

      await runStep(job, "checkpoint", () => {
        crashState = stateSummary(readJsonIfExists(statePath));
        job.crash.checkpoint = crashState;
        save(job);
        return `Checkpoint saved at phase ${crashState?.phase || "unknown"}, task ${crashState?.currentTaskIndex ?? "?"}/${crashState?.totalTasks ?? "?"}`;
      });

      await runStep(job, "resume", async () => {
        const result = await commandRunner(process.execPath, baseArgs, { cwd: rootDir, timeoutMs: 120000 });
        finalState = stateSummary(readJsonIfExists(statePath));
        const reportFiles = existsSync(reportsDir) ? readdirSync(reportsDir).filter((f) => f.endsWith(".md")) : [];
        job.resume = {
          exitCode: result.code,
          timedOut: result.timedOut,
          durationMs: result.durationMs,
          stdoutTail: tail(result.stdout),
          stderrTail: tail(result.stderr),
          state: finalState,
          reportLabel: reportFiles[0] ? relativeSafe(paths.dataRoot, join(reportsDir, reportFiles[0])) : null
        };
        save(job);
        return `Resumed process exited with code ${result.code}; final status ${finalState?.status || "unknown"}`;
      });

      await runStep(job, "verify", () => {
        const crashOk = job.crash.exitCode === 2;
        const resumeOk = job.resume.exitCode === 0;
        const checkpointOk = Boolean(crashState && crashState.completedCount > 0 && crashState.lastUpdatedAt);
        const dup = duplicates(finalState ? (readJsonIfExists(statePath)?.completedTasks || []) : []);
        const noDuplicates = dup.length === 0;
        const resumedEvent = Boolean(finalState && finalState.resumeEvents >= 1);
        const finalCompleted = finalState?.status === "completed";
        const reportGenerated = Boolean(job.resume.reportLabel);
        const verified = crashOk && resumeOk && checkpointOk && noDuplicates && resumedEvent && finalCompleted && reportGenerated;
        job.verify = {
          at: nowIso(),
          crashExitCode: job.crash.exitCode,
          resumeExitCode: job.resume.exitCode,
          checkpointSaved: checkpointOk,
          completedBeforeCrash: crashState?.completedCount ?? 0,
          completedAfterResume: finalState?.completedCount ?? 0,
          duplicateTaskKeys: dup,
          resumeEvents: finalState?.resumeEvents ?? 0,
          finalStatus: finalState?.status || null,
          reportGenerated,
          verified,
          note: verified
            ? "Interrupted run resumed from the saved checkpoint. Completed tasks were not duplicated and the report was regenerated."
            : "Recovery verification did not pass all checks; see the individual results."
        };
        job.status = verified ? "completed" : "verification_failed";
        job.completedAt = nowIso();
        save(job);
        return job.verify.note;
      });
    } catch (error) {
      job.status = "failed";
      job.lastError = truncateText(redactText(error.message), 400);
      job.completedAt = nowIso();
      save(job);
    } finally {
      running = false;
      save(job);
    }
  }

  function start({ crashAfter = 2 } = {}) {
    if (running) {
      return { ok: false, status: "already_running", error: "A recovery demo is already running." };
    }
    const job = {
      id: `recovery-${Date.now()}`,
      status: "running",
      startedAt: nowIso(),
      completedAt: null,
      lastError: null,
      steps: STEPS.map((s) => ({ ...s, status: "pending", startedAt: null, completedAt: null, durationMs: null, detail: null })),
      crash: null,
      resume: null,
      verify: null
    };
    running = true;
    save(job);
    execute(job, { crashAfter: Math.max(1, Math.min(4, Number(crashAfter) || 2)) }).then(() => {
      const finished = getStatus();
      if (finished?.id === job.id) {
        appendJsonl(historyFile, {
          at: finished.completedAt || nowIso(),
          jobId: finished.id,
          status: finished.status,
          crashAfter,
          checkpointCompleted: finished.crash?.checkpoint?.completedCount ?? 0,
          finalCompleted: finished.resume?.state?.completedCount ?? 0,
          resumeEvents: finished.resume?.state?.resumeEvents ?? 0,
          duplicateTasks: finished.verify?.duplicateTaskKeys?.length ?? null,
          verified: Boolean(finished.verify?.verified),
          note: finished.verify?.note || finished.lastError || null
        });
      }
    }).catch(() => {
      running = false;
      save(job);
    });
    return { ok: true, status: "running", jobId: job.id };
  }

  return { start, getStatus, getHistory };
}

export { STEPS as RECOVERY_STEPS };
