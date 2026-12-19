import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { startServer } from "../src/server.mjs";
import { buildProjectPaths, copyDirectory } from "../src/util.mjs";

const PROJECT_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const SAMPLE_REPO = join(PROJECT_ROOT, "sample-repo");

function json(post = false) {
  return post ? { method: "POST", headers: { "Content-Type": "application/json" } } : {};
}

async function post(url, path, body) {
  return fetch(`${url}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
}

function fakeSonarIntel() {
  return {
    ok: true,
    fetchedAt: "2026-12-17T12:00:00.000Z",
    hostUrl: "https://sonarcloud.io",
    projectKey: "nova-hub_night-shift",
    branch: "main",
    qualityGate: { status: "OK", conditions: [{ metricKey: "bugs", actualValue: "0", comparator: "GT", errorThreshold: "0", status: "OK" }] },
    measures: { bugs: 0, vulnerabilities: 0, codeSmells: 0, duplicatedLinesDensity: 0, securityHotspots: 0, ncloc: 1004 },
    ratings: { security: "A", securityReview: "A" },
    issues: [],
    issuesTotal: 0,
    hotspots: [],
    hotspotsTotal: 0,
    scopeNote: "SonarCloud indexes GitHub main, not the local demo workspace."
  };
}

function findItems() {
  return [
    {
      name: "todos",
      ok: true,
      note: "Injected static scan",
      items: [{ type: "todo", tag: "TODO", file: "src/index.js", line: 2, text: "handle non-number inputs", severity: "medium" }]
    }
  ];
}

test("competition dashboard exposes all working API routes with injected dependencies", async () => {
  const dataRoot = mkdtempSync(join(tmpdir(), "night-shift-server-"));
  const paths = buildProjectPaths(PROJECT_ROOT, dataRoot);
  let applyCalls = 0;
  let resetCalls = 0;
  const job = {
    id: "audit-route-test",
    status: "awaiting_approval",
    currentStep: "awaiting_approval",
    startedAt: "2026-12-17T11:55:00.000Z",
    approval: { required: true, approved: false },
    steps: [{ id: "scan", title: "Repository scan", status: "done", detail: "scanned" }],
    events: [{ id: "E1", ts: "2026-12-17T11:56:00.000Z", event: "approval_required", title: "Human approval required" }],
    findings: [],
    proposals: [],
    plan: [{ id: "task-1", title: "Review TODO" }],
    omega: { runs: [{ agent: "night-auditor", ok: true, durationMs: 10, outputSummary: "1 task" }] },
    report: { file: "report.md", generatedAt: "2026-12-17T11:59:00.000Z" }
  };

  const deps = {
    auditManager: {
      getStatus: () => job,
      getEventLog: () => job.events,
      start: () => ({ ok: true, status: "running", jobId: "audit-new" }),
      reset: () => ({ ok: true, at: "2026-12-17T12:00:00.000Z" }),
      handleRepairApplied: async () => ({ handled: true })
    },
    recoveryManager: {
      getStatus: () => ({ id: "recovery-route-test", status: "completed", verify: { verified: true }, steps: [{ title: "Resume", status: "done", startedAt: "2026-12-17T11:58:00.000Z" }] }),
      getHistory: () => [{ jobId: "recovery-route-test", status: "completed", verified: true, at: "2026-12-17T11:59:00.000Z" }],
      start: () => ({ ok: true, status: "running", jobId: "recovery-new" })
    },
    sonarFetcher: async () => fakeSonarIntel(),
    quickScans: () => findItems(),
    fullScans: () => findItems().concat([{ name: "npm_audit", ok: false, items: [], note: "Registry unavailable" }]),
    tirionStatusFetcher: async () => ({
      ok: true,
      available: true,
      cli: { version: "0.5.0.983" },
      headlessReady: true,
      completedSessions: 1,
      recentSessions: [{ id: "sess_route_test_01", status: "completed", provider: "google", started: "2026-12-17", events: 4, task: "route test" }],
      honestStatus: "Injected Tirion status for route test."
    }),
    tirionVerifier: async (prompt) => ({
      ok: true,
      status: "completed",
      sessionId: "sess_route_verify_01",
      provider: "google",
      model: "gemini-3.6-flash",
      durationMs: 4,
      prompt,
      honestStatus: "Injected headless verification."
    }),
    omegaConfigFetcher: async () => ({ model: "nightshift-offline:planner", offline: true, source: "test" }),
    omegaFactory: async (config) => ({ modelConfig: config, app: {}, agents: {} }),
    applyRepair: async (options) => {
      applyCalls++;
      return { ok: true, status: "verified", repairId: options.repairId, reason: null };
    },
    rollbackRepair: async () => ({ ok: true, status: "rolled_back" }),
    resetWorkspace: () => {
      resetCalls++;
      return { ok: true };
    }
  };

  let running;
  try {
    mkdirSync(paths.stateDir, { recursive: true });
    writeFileSync(
      join(paths.stateDir, "night-shift-state.json"),
      JSON.stringify({ runId: "live-route-test", status: "completed", cycle: 2, maxCycles: 12, history: [{ event: "resumed" }], completedTasks: [] }),
      "utf8"
    );
    copyDirectory(SAMPLE_REPO, paths.demoWorkspaceDir);
    mkdirSync(paths.reportsDir, { recursive: true });
    writeFileSync(join(paths.reportsDir, "report.md"), "# Route test report\n\nVerified report content.\n", "utf8");

    running = await startServer({ port: 0, rootDir: PROJECT_ROOT, dataRoot, env: {}, deps });
    const { url } = running;

    const health = await (await fetch(`${url}/api/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.edition, "competition-final");

    const overview = await (await fetch(`${url}/api/overview`)).json();
    assert.equal(overview.ok, true);
    assert.equal(overview.run.id, "live-route-test");
    assert.equal(overview.findings.total, 1);
    assert.equal(overview.audit.approvalRequired, true);

    const integrations = await (await fetch(`${url}/api/integrations?refresh=1`)).json();
    assert.equal(integrations.ok, true);
    assert.equal(integrations.tirion.cli.version, "0.5.0.983");
    assert.equal(integrations.omega.appReady, true);
    assert.equal(integrations.sonar.qualityGate.status, "OK");
    assert.equal(integrations.chain.length, 3);

    const verify = await (await post(url, "/api/integrations/tirion/verify", { prompt: "ping" })).json();
    assert.equal(verify.ok, true);
    assert.equal(verify.sessionId, "sess_route_verify_01");

    const sonar = await (await post(url, "/api/sonar", {})).json();
    assert.equal(sonar.ok, true);
    assert.equal(sonar.summary.gate, "OK");

    const agents = await (await fetch(`${url}/api/agents`)).json();
    assert.equal(agents.agents.length, 2);
    assert.equal(agents.runtime.appReady, true);

    const repository = await (await fetch(`${url}/api/repository`)).json();
    assert.equal(repository.counts.total, 1);
    assert.equal(repository.workspace.trackedFixtureProtected, true);

    const scan = await (await post(url, "/api/repository/scan", {})).json();
    assert.equal(scan.ok, true);
    assert.equal(scan.findings.length, 1);

    const security = await (await fetch(`${url}/api/security`)).json();
    assert.equal(security.ok, true);
    assert.equal(Array.isArray(security.findings), true);

    const repairs = await (await fetch(`${url}/api/repairs`)).json();
    assert.equal(repairs.approvalRequired, true);
    assert.ok(repairs.proposals.length >= 1);
    assert.equal(repairs.proposals[0].preconditionMet, true);

    const denied = await post(url, "/api/repairs/apply", { repairId: "repair-add-input-validation", approved: false });
    assert.equal(denied.status, 403);

    const applied = await (await post(url, "/api/repairs/apply", { repairId: "repair-add-input-validation", approved: true })).json();
    assert.equal(applied.ok, true);
    assert.equal(applyCalls, 1);

    const rolledBack = await (await post(url, "/api/repairs/rollback", { repairId: "repair-add-input-validation" })).json();
    assert.equal(rolledBack.ok, true);

    const repairedReset = await (await post(url, "/api/repairs/reset", {})).json();
    assert.equal(repairedReset.ok, true);

    const auditStatus = await (await fetch(`${url}/api/audit/status`)).json();
    assert.equal(auditStatus.job.id, "audit-route-test");
    const auditStart = await post(url, "/api/audit/start", { useTirion: false });
    assert.equal(auditStart.status, 202);
    const auditEvents = await (await fetch(`${url}/api/audit/events?jobId=audit-route-test`)).json();
    assert.equal(auditEvents.events.length, 1);
    const auditReset = await (await post(url, "/api/audit/reset", {})).json();
    assert.equal(auditReset.ok, true);

    const recoveryStatus = await (await fetch(`${url}/api/recovery/status`)).json();
    assert.equal(recoveryStatus.job.verify.verified, true);
    const recoveryHistory = await (await fetch(`${url}/api/recovery/history`)).json();
    assert.equal(recoveryHistory.history.length, 1);
    const badRecovery = await post(url, "/api/recovery/start", { crashAfter: 9 });
    assert.equal(badRecovery.status, 400);
    const recoveryStart = await post(url, "/api/recovery/start", { crashAfter: 2 });
    assert.equal(recoveryStart.status, 202);

    const replay = await (await fetch(`${url}/api/replay`)).json();
    assert.ok(replay.events.length >= 2);
    assert.equal(replay.sources.length, 3);

    const report = await (await fetch(`${url}/api/report`)).json();
    assert.match(report.reportText, /Route test report/);
    const download = await fetch(`${url}/api/report/download`);
    assert.equal(download.status, 200);
    assert.match(download.headers.get("content-disposition"), /attachment/);

    const demoReset = await (await post(url, "/api/demo/reset", {})).json();
    assert.equal(demoReset.ok, true);
    assert.equal(resetCalls, 2);

    const traversal = await fetch(`${url}/api/live?stateDir=../outside`);
    assert.equal(traversal.status, 400);
    const missing = await fetch(`${url}/api/nope`);
    assert.equal(missing.status, 404);
    const page = await fetch(`${url}/`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /NIGHT SHIFT/);
  } finally {
    if (running) await new Promise((done) => running.server.close(done));
    rmSync(dataRoot, { recursive: true, force: true });
  }
});
