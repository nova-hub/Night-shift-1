import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInitialState, saveState, loadState } from "../src/state.mjs";
import { buildMorningReport } from "../src/report.mjs";
import { createOmegaApp, planTasksWithAgent, summarizeWithAgent } from "../src/agents.mjs";

const OFFLINE_CONFIG = {
  model: "nightshift-offline:planner",
  offline: true
};

test("state saves and reloads (crash-safe checkpoint)", () => {
  const dir = mkdtempSync(join(tmpdir(), "night-shift-state-"));
  try {
    const state = createInitialState({
      targetRepo: "./sample-repo",
      maxCycles: 1,
      cycleMinutes: 1,
      demo: true
    });
    state.phase = "execute";
    state.currentTaskIndex = 2;
    state.tasks = [{ id: "task-1" }, { id: "task-2" }, { id: "task-3" }];
    saveState(dir, state);

    const loaded = loadState(dir);
    assert.equal(loaded.phase, "execute");
    assert.equal(loaded.currentTaskIndex, 2);
    assert.equal(loaded.tasks.length, 3);
    assert.ok(existsSync(join(dir, "night-shift-state.json")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Omega Night Auditor turns findings into tasks", async () => {
  const { app, agents } = await createOmegaApp(OFFLINE_CONFIG);
  const tasks = await planTasksWithAgent(app, agents.planner, [
    {
      type: "outdated_dep",
      name: "lodash",
      current: "4.17.20",
      wanted: "4.17.21",
      latest: "4.17.21"
    },
    {
      type: "todo",
      file: "src/index.js",
      line: 2,
      tag: "TODO",
      text: "handle non-number inputs"
    }
  ]);

  assert.ok(Array.isArray(tasks));
  assert.equal(tasks.length, 2);
  assert.match(tasks[0].title.toLowerCase(), /lodash/);
});

test("Omega Morning Reporter produces a summary", async () => {
  const { app, agents } = await createOmegaApp(OFFLINE_CONFIG);
  const state = {
    runId: "night-shift-test",
    targetRepo: "./sample-repo",
    status: "running",
    findings: [],
    completedTasks: [{ title: "Triaged TODO" }],
    failedTasks: [],
    history: []
  };

  const summary = await summarizeWithAgent(app, agents.reporter, state);
  assert.equal(typeof summary, "string");
  assert.ok(summary.length > 0);
});

test("morning report includes resume info and findings", () => {
  const state = {
    runId: "night-shift-test",
    targetRepo: "./sample-repo",
    startedAt: new Date().toISOString(),
    lastUpdatedAt: new Date().toISOString(),
    status: "completed",
    cycle: 2,
    findings: [
      { type: "todo", file: "src/index.js", line: 1, tag: "TODO", text: "x" }
    ],
    completedTasks: [{ title: "Triaged TODO", detail: "done" }],
    failedTasks: [],
    verifications: [
      { command: "npm run test --if-present", ok: true, note: "ok" }
    ],
    history: [
      {
        event: "resumed",
        at: new Date().toISOString(),
        fromPhase: "execute",
        fromTaskIndex: 1,
        totalTasks: 2
      }
    ]
  };

  const report = buildMorningReport(state);
  assert.match(report, /Night Shift Morning Report/);
  assert.match(report, /Resume events: \*\*1\*\*/);
  assert.match(report, /TODO src\/index.js:1/);
  assert.match(report, /Triaged TODO/);
});
