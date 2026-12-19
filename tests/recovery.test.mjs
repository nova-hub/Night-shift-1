import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createRecoveryManager } from "../src/recovery.mjs";
import { buildProjectPaths, writeJsonAtomic } from "../src/util.mjs";

const PROJECT_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const SAMPLE_REPO = join(PROJECT_ROOT, "sample-repo");

function waitFor(check, { timeoutMs = 10000, message = "condition" } = {}) {
  const started = Date.now();
  return new Promise((resolvePromise, reject) => {
    const tick = () => {
      const value = check();
      if (value) return resolvePromise(value);
      if (Date.now() - started > timeoutMs) return reject(new Error(`Timed out waiting for ${message}`));
      setTimeout(tick, 25);
    };
    tick();
  });
}

function argValue(args, flag) {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : null;
}

function completedTasks(withDuplicate = false) {
  const tasks = [
    { kind: "scan", target: "src/index.js", title: "Scan source" },
    { kind: "review", target: "package.json", title: "Review dependencies" }
  ];
  return withDuplicate ? [...tasks, { ...tasks[0] }] : tasks;
}

function fakeCli({ duplicateOnResume = false } = {}) {
  let calls = 0;
  const runner = async (command, args, options) => {
    calls++;
    const stateDir = argValue(args, "--state-dir");
    const runsDir = argValue(args, "--runs-dir");
    const reportsDir = argValue(args, "--reports-dir");
    const statePath = join(stateDir, "night-shift-state.json");
    mkdirSync(stateDir, { recursive: true });
    mkdirSync(runsDir, { recursive: true });

    if (args.includes("--crash-after")) {
      writeJsonAtomic(statePath, {
        runId: "recovery-test-run",
        status: "running",
        phase: "execute",
        cycle: 1,
        currentTaskIndex: 2,
        tasks: completedTasks().concat([{ kind: "review", target: "README.md", title: "Review docs" }]),
        completedTasks: completedTasks(),
        failedTasks: [],
        history: [],
        lastUpdatedAt: "2026-12-17T11:00:00.000Z"
      });
      writeFileSync(join(runsDir, "crash.log"), "{\"level\":\"error\",\"message\":\"simulated crash\"}\n", "utf8");
      return { ok: false, code: 2, stdout: "PAUSED: simulated crash", stderr: "", timedOut: false, durationMs: 5 };
    }

    writeJsonAtomic(statePath, {
      runId: "recovery-test-run",
      status: "completed",
      phase: "done",
      cycle: 1,
      currentTaskIndex: 3,
      tasks: completedTasks().concat([{ kind: "review", target: "README.md", title: "Review docs" }]),
      completedTasks: completedTasks(duplicateOnResume),
      failedTasks: [],
      history: [{ event: "resumed", at: "2026-12-17T11:00:10.000Z", fromPhase: "execute", fromTaskIndex: 2, totalTasks: 3 }],
      lastUpdatedAt: "2026-12-17T11:00:10.000Z"
    });
    mkdirSync(reportsDir, { recursive: true });
    writeFileSync(join(reportsDir, "morning-report-recovery-test-run.md"), "# Recovery test report\n", "utf8");
    return { ok: true, code: 0, stdout: "COMPLETED", stderr: "", timedOut: false, durationMs: 8 };
  };
  return { runner, calls: () => calls };
}

test("recovery lab interrupts, resumes from checkpoint and verifies no duplicates", async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "night-shift-recovery-"));
  const paths = { ...buildProjectPaths(tempRoot, tempRoot), sampleRepoDir: SAMPLE_REPO };
  const cli = fakeCli();
  const manager = createRecoveryManager({ paths, rootDir: PROJECT_ROOT, commandRunner: cli.runner });
  try {
    const started = manager.start({ crashAfter: 2 });
    assert.equal(started.ok, true);

    const finished = await waitFor(() => {
      const job = manager.getStatus();
      return job && job.status !== "running" ? job : null;
    }, { message: "recovery completion" });

    assert.equal(finished.status, "completed");
    assert.equal(cli.calls(), 2);
    assert.equal(finished.crash.exitCode, 2);
    assert.equal(finished.resume.exitCode, 0);
    assert.equal(finished.crash.checkpoint.completedCount, 2);
    assert.equal(finished.resume.state.completedCount, 2);
    assert.equal(finished.resume.state.resumeEvents, 1);
    assert.equal(finished.verify.checkpointSaved, true);
    assert.deepEqual(finished.verify.duplicateTaskKeys, []);
    assert.equal(finished.verify.finalStatus, "completed");
    assert.equal(finished.verify.reportGenerated, true);
    assert.equal(finished.verify.verified, true);
    assert.match(finished.verify.note, /Completed tasks were not duplicated/i);

    await waitFor(() => (manager.getHistory(10).length ? true : null), { message: "recovery history" });
    const history = manager.getHistory(10);
    assert.equal(history.length, 1);
    assert.equal(history[0].jobId, started.jobId);
    assert.equal(history[0].verified, true);
    assert.equal(history[0].duplicateTasks, 0);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("recovery verification fails honestly when completed tasks are duplicated", async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "night-shift-recovery-dup-"));
  const paths = { ...buildProjectPaths(tempRoot, tempRoot), sampleRepoDir: SAMPLE_REPO };
  const cli = fakeCli({ duplicateOnResume: true });
  const manager = createRecoveryManager({ paths, rootDir: PROJECT_ROOT, commandRunner: cli.runner });
  try {
    manager.start({ crashAfter: 2 });
    const finished = await waitFor(() => {
      const job = manager.getStatus();
      return job && job.status !== "running" ? job : null;
    }, { message: "duplicate verification" });

    assert.equal(finished.status, "verification_failed");
    assert.equal(finished.verify.verified, false);
    assert.equal(finished.verify.duplicateTaskKeys.length, 1);
    assert.match(finished.verify.note, /did not pass all checks/i);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});
