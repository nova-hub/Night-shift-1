import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createAuditManager } from "../src/audit.mjs";
import { buildProjectPaths } from "../src/util.mjs";

const PROJECT_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const SAMPLE_REPO = join(PROJECT_ROOT, "sample-repo");
const REAL_UI = join(PROJECT_ROOT, "ui");

function waitFor(check, { timeoutMs = 15000, message = "condition" } = {}) {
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

function fakeSonar() {
  return {
    ok: true,
    fetchedAt: "2026-12-17T10:00:00.000Z",
    projectKey: "nova-hub_night-shift",
    branch: "main",
    hostUrl: "https://sonarcloud.io",
    qualityGate: { status: "OK", conditions: [{ metricKey: "bugs", actualValue: "0", comparator: "GT", errorThreshold: "0", status: "OK" }] },
    measures: { bugs: 0, vulnerabilities: 0, codeSmells: 0, duplicatedLinesDensity: 0, securityHotspots: 0, ncloc: 1004 },
    ratings: { security: "A", securityReview: "A" },
    issues: [],
    issuesTotal: 0,
    hotspots: [],
    hotspotsTotal: 0,
    scopeNote: "SonarCloud indexes the GitHub project main, not the local demo workspace."
  };
}

function deps() {
  return {
    scanner: () => [
      {
        name: "todos",
        ok: true,
        note: "Injected deterministic scan",
        items: [{ type: "todo", tag: "TODO", file: "src/index.js", line: 2, text: "handle non-number inputs", severity: "medium" }]
      }
    ],
    sonarFetcher: async () => fakeSonar(),
    tirionOrchestrator: async () => ({
      ok: true,
      status: "completed",
      sessionId: "sess_audit_test_01",
      provider: "google",
      model: "gemini-3.6-flash",
      durationMs: 12,
      honestStatus: "Injected Tirion orchestration completed for test."
    }),
    resolveRuntimeConfig: async () => ({ model: "nightshift-offline:planner", offline: true, source: "test" }),
    omegaFactory: async () => ({ app: { run: async () => "ok" }, agents: { planner: {}, reporter: {} } }),
    planner: async () => [{ id: "task-1", kind: "review", title: "Review TODO in src/index.js", target: "src/index.js", detail: "Injected planner result" }],
    reporter: async () => "Injected Morning Reporter summary for audit test."
  };
}

test("audit pipeline stops at human approval then finalizes from verified repair state", async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "night-shift-audit-"));
  const paths = {
    ...buildProjectPaths(tempRoot, tempRoot),
    uiDir: REAL_UI,
    docsDir: join(PROJECT_ROOT, "docs"),
    sampleRepoDir: SAMPLE_REPO
  };
  let manager;
  try {
    manager = createAuditManager({ paths, rootDir: PROJECT_ROOT, deps: deps() });
    const started = manager.start({ useTirion: true, resetWorkspace: false });
    assert.equal(started.ok, true);

    const awaiting = await waitFor(() => {
      const job = manager.getStatus();
      return job?.status === "awaiting_approval" ? job : null;
    }, { message: "approval gate" });

    assert.equal(awaiting.approval.required, true);
    assert.equal(awaiting.approval.approved, false);
    assert.ok(awaiting.findings.length > 0);
    assert.equal(awaiting.findings[0].verification.status, "unverified");
    assert.ok(awaiting.proposals.length > 0);
    assert.equal(awaiting.plan.length, 1);
    assert.equal(awaiting.tirion.status, "completed");
    assert.equal(awaiting.omega.runs.length, 1);
    assert.match(awaiting.omega.runs[0].agent, /night-auditor/);
    assert.equal(awaiting.repair, null);
    assert.ok(awaiting.events.some((event) => event.event === "approval_required"));

    const workspaceSource = join(paths.demoWorkspaceDir, "src", "index.js");
    assert.match(readFileSync(workspaceSource, "utf8"), /TODO: handle non-number inputs/);

    const finalized = await manager.handleRepairApplied(
      {
        ok: true,
        status: "verified",
        repairId: "repair-add-input-validation",
        title: "Validate add() inputs and add regression tests",
        at: "2026-12-17T10:01:00.000Z",
        verifiedAt: "2026-12-17T10:01:05.000Z",
        durationMs: 5000,
        backupId: "backup-test",
        diff: "--- a/src/index.js\n+++ b/src/index.js\n@@ -1,3 +1,6 @@\n",
        verification: { tests: { ok: true, output: "PASS" }, lint: { ok: true, output: "PASS" }, unresolvedSelectors: [], note: "clean" },
        sonar: { note: "Local demo is not indexed by SonarCloud." }
      },
      "repair-add-input-validation"
    );

    assert.equal(finalized.handled, true);
    const complete = manager.getStatus();
    assert.equal(complete.status, "completed");
    assert.equal(complete.approval.approved, true);
    assert.equal(complete.findings[0].trust, "resolved");
    assert.equal(complete.omega.runs.length, 2);
    assert.ok(complete.omega.runs.some((run) => run.agent === "morning-reporter"));
    assert.ok(complete.agentSummary.includes("Injected Morning Reporter"));
    assert.ok(complete.report?.file);

    const reportFile = resolve(paths.dataRoot, complete.report.file);
    assert.ok(existsSync(reportFile));
    const report = readFileSync(reportFile, "utf8");
    for (const section of [
      "Executive summary",
      "Repository health",
      "Security findings",
      "Code quality and SonarQube intelligence",
      "Agent execution history",
      "Verified repairs",
      "Failed operations",
      "Pending actions and priorities",
      "Before / after metrics",
      "Evidence",
      "Honest limitations"
    ]) {
      assert.match(report, new RegExp(section.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    }
    assert.match(report, /GitHub project main, not the local demo workspace/);
  } finally {
    if (manager) manager.reset();
    rmSync(tempRoot, { recursive: true, force: true });
  }
});
