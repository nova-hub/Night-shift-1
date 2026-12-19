import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  PLANNER_ID,
  REPORTER_ID,
  createOmegaApp,
  planTasksWithAgent,
  resolveRuntimeConfig,
  summarizeWithAgent
} from "./agents.mjs";
import { markFindingsResolved, normalizeFindings } from "./findings.mjs";
import { REPAIR_CATALOG, analyzeRepairs, repairSummary, resetWorkspace } from "./repair.mjs";
import { writeIntelligenceReport } from "./report.mjs";
import { runRepositoryScans } from "./scanners.mjs";
import { compareSonar, fetchSonarIntelligence } from "./sonar.mjs";
import { orchestrateWithTirion } from "./tirion.mjs";
import {
  appendJsonl,
  copyDirectory,
  hashShort,
  nowIso,
  readJsonIfExists,
  readJsonl,
  redactText,
  relativeSafe,
  truncateText,
  writeJsonAtomic
} from "./util.mjs";

export const PIPELINE_STEPS = [
  { id: "workspace", title: "Workspace snapshot" },
  { id: "scan", title: "Repository scan" },
  { id: "findings", title: "Issue detection" },
  { id: "root-cause", title: "Root cause analysis" },
  { id: "propose", title: "Patch proposal" },
  { id: "omega-plan", title: "Omega planning" },
  { id: "tirion", title: "Tirion orchestration" },
  { id: "awaiting_approval", title: "Human approval" },
  { id: "patch_execution", title: "Patch execution" },
  { id: "testing", title: "Testing & local re-scan" },
  { id: "sonar_verify", title: "SonarQube verification" },
  { id: "omega-report", title: "Morning report" }
];

const ACTIVE_STATUSES = new Set(["running", "finalizing", "awaiting_approval"]);

function stepMap() {
  return PIPELINE_STEPS.map((step) => ({ ...step, status: "pending", startedAt: null, completedAt: null, durationMs: null, detail: null }));
}

function publicJob(job) {
  if (!job) return null;
  return JSON.parse(JSON.stringify(job));
}

export function createAuditManager({ paths, rootDir = paths.rootDir, env = process.env, deps = {} } = {}) {
  const stateFile = join(paths.auditDir, "current-run.json");
  const historyFile = join(paths.auditDir, "history.jsonl");
  const defaults = {
    scanner: runRepositoryScans,
    sonarFetcher: () => fetchSonarIntelligence({}, env),
    tirionOrchestrator: ({ findings, repairs }) =>
      orchestrateWithTirion({ workspace: rootDir, env, findings, repairs }),
    resolveRuntimeConfig,
    omegaFactory: createOmegaApp,
    planner: planTasksWithAgent,
    reporter: summarizeWithAgent,
    normalizeFindings,
    analyzeRepairs,
    reportWriter: writeIntelligenceReport,
    resetWorkspace
  };
  const api = { ...defaults, ...deps };

  let active = null;
  let finalizing = false;

  function save(job) {
    writeJsonAtomic(stateFile, job);
  }

  function eventLogFile(jobId) {
    return join(paths.auditDir, "runs", `${jobId}.jsonl`);
  }

  function recordEvent(job, event) {
    const entry = {
      id: `E-${hashShort(`${job.id}-${job.events.length}-${event.event || event.message || "step"}`)}`,
      ts: nowIso(),
      jobId: job.id,
      ...event
    };
    job.events.push(entry);
    if (job.events.length > 200) job.events = job.events.slice(-200);
    appendJsonl(eventLogFile(job.id), entry);
    save(job);
    return entry;
  }

  function setStep(job, id, patch) {
    const step = job.steps.find((s) => s.id === id);
    if (!step) return;
    Object.assign(step, patch);
    save(job);
  }

  async function runStep(job, id, fn) {
    const step = job.steps.find((s) => s.id === id);
    if (!step) throw new Error(`Unknown pipeline step: ${id}`);
    const startedAt = nowIso();
    const startedMs = Date.now();
    job.currentStep = id;
    setStep(job, id, { status: "running", startedAt, detail: null });
    try {
      const detail = await fn();
      setStep(job, id, {
        status: "done",
        completedAt: nowIso(),
        durationMs: Date.now() - startedMs,
        detail: truncateText(String(detail || "completed"), 500)
      });
      return detail;
    } catch (error) {
      setStep(job, id, {
        status: "failed",
        completedAt: nowIso(),
        durationMs: Date.now() - startedMs,
        detail: truncateText(redactText(error.message), 400)
      });
      job.lastError = truncateText(redactText(error.message), 400);
      save(job);
      throw error;
    }
  }

  function getStatus() {
    if (active) return publicJob(active);
    return publicJob(readJsonIfExists(stateFile));
  }

  function getEventLog(jobId) {
    if (!jobId || !/^[A-Za-z0-9._:-]{1,120}$/.test(jobId)) return [];
    const file = eventLogFile(jobId);
    if (!existsSync(file)) return [];
    return readJsonl(file, 500);
  }

  async function pipeline(job, { useTirion }) {
    let rawScans = [];
    try {
      await runStep(job, "workspace", () => {
        if (!existsSync(paths.demoWorkspaceDir)) {
          copyDirectory(paths.sampleRepoDir, paths.demoWorkspaceDir);
          return "Isolated demo workspace created from sample-repo";
        }
        return "Existing isolated demo workspace reused";
      });

      await runStep(job, "scan", async () => {
        rawScans = (await api.scanner(paths.demoWorkspaceDir)) || [];
        job.scan = {
          scannedAt: nowIso(),
          scans: rawScans.map((s) => ({ name: s.name, ok: Boolean(s.ok), count: (s.items || []).length, note: s.note || "" }))
        };
        try {
          job.sonar = await api.sonarFetcher();
        } catch (error) {
          job.sonar = {
            ok: false,
            errors: [redactText(error.message)],
            honestStatus: "Sonar fetch failed; no Sonar metrics are claimed.",
            fetchedAt: nowIso()
          };
        }
        save(job);
        recordEvent(job, {
          event: "repository_scan",
          level: "step",
          agent: "system",
          category: "scan",
          title: "Repository scan",
          message: `Scanned ${rawScans.length} sources; ${job.sonar?.ok ? "Sonar snapshot fetched" : "Sonar snapshot unavailable"}`
        });
        return `${rawScans.length} scanners; ${job.scan.scans.reduce((n, s) => n + s.count, 0)} raw items`;
      });

      await runStep(job, "findings", () => {
        job.findings = api.normalizeFindings(rawScans, { sonar: job.sonar, now: nowIso() });
        save(job);
        recordEvent(job, {
          event: "findings",
          level: "info",
          agent: "system",
          category: "findings",
          title: "Issue detection",
          message: `${job.findings.length} normalized findings with trust labels and evidence`
        });
        return `${job.findings.length} findings`;
      });

      await runStep(job, "root-cause", () => {
        job.rootCauses = job.findings.map((f) => ({
          id: f.id,
          type: f.type,
          title: f.title,
          rootCause: f.rootCause,
          recommendedAction: f.recommendedAction,
          evidence: truncateText(JSON.stringify(f.evidence || {}), 500)
        }));
        save(job);
        return `${job.rootCauses.length} deterministic root-cause notes`;
      });

      await runStep(job, "propose", () => {
        const ledgerFile = join(paths.repairsDir, "ledger.json");
        job.proposals = api.analyzeRepairs({ workspaceDir: paths.demoWorkspaceDir, ledgerFile, findings: job.findings });
        save(job);
        recordEvent(job, {
          event: "proposal",
          level: "info",
          agent: "system",
          category: "repair",
          title: "Patch proposal",
          message: `${job.proposals.filter((p) => p.preconditionMet).length} safe patch(es) ready for approval`
        });
        return `${job.proposals.length} proposals`;
      });

      await runStep(job, "omega-plan", async () => {
        let modelConfig;
        try {
          modelConfig = await api.resolveRuntimeConfig();
        } catch (error) {
          modelConfig = { model: "nightshift-offline:planner", offline: true, source: "offline-fallback" };
        }
        let runtime;
        try {
          runtime = await api.omegaFactory(modelConfig);
        } catch (error) {
          modelConfig = { model: "nightshift-offline:planner", offline: true, source: "offline-fallback" };
          runtime = await api.omegaFactory(modelConfig);
        }
        manager.runtime = runtime;
        job.omega = {
          model: modelConfig.model,
          offline: Boolean(modelConfig.offline),
          source: modelConfig.source,
          appReady: true,
          agents: [PLANNER_ID, REPORTER_ID],
          runs: []
        };
        const started = Date.now();
        let tasks = [];
        let ok = true;
        let error = null;
        try {
          tasks = await api.planner(runtime.app, runtime.agents.planner, job.findings);
        } catch (err) {
          ok = false;
          error = truncateText(redactText(err.message), 300);
          tasks = [];
        }
        job.plan = tasks;
        job.omega.runs.push({
          agent: PLANNER_ID,
          at: nowIso(),
          ok,
          mode: modelConfig.offline ? "offline" : "live",
          model: modelConfig.model,
          durationMs: Date.now() - started,
          taskCount: tasks.length,
          outputSummary: truncateText(tasks.slice(0, 5).map((t) => t.title).join(" | "), 400),
          error
        });
        save(job);
        recordEvent(job, {
          event: "handoff",
          level: "step",
          agent: PLANNER_ID,
          category: "handoff",
          title: "Omega Night Auditor",
          message: `Omega app.run(${PLANNER_ID}) ${ok ? "completed" : "failed"}; ${tasks.length} task(s)`,
          handoff: "tirion → omega"
        });
        return `${tasks.length} tasks via app.run(${PLANNER_ID})`;
      });

      await runStep(job, "tirion", async () => {
        if (!useTirion) {
          job.tirion = {
            status: "disabled",
            ok: false,
            honestStatus: "Tirion orchestration was disabled for this run.",
            at: nowIso()
          };
          save(job);
          return "Tirion orchestration disabled by caller";
        }
        try {
          const result = await api.tirionOrchestrator({ findings: job.findings, repairs: job.proposals });
          job.tirion = {
            status: result.ok ? "completed" : result.status || "fallback",
            ok: Boolean(result.ok),
            sessionId: result.sessionId || null,
            provider: result.provider || null,
            model: result.model || null,
            cost: result.cost || null,
            durationMs: result.durationMs || null,
            sessionSummary: result.sessionSummary || null,
            error: result.error || null,
            decisionSource: result.decisionSource || null,
            at: result.verifiedAt || nowIso(),
            honestStatus: result.ok ? result.honestStatus : `Tirion unavailable/failed; deterministic fallback used. ${result.error || ""}`.trim(),
            evidence: result.evidence || null
          };
        } catch (error) {
          job.tirion = {
            status: "fallback",
            ok: false,
            error: truncateText(redactText(error.message), 300),
            at: nowIso(),
            honestStatus: "Tirion orchestration threw an error; deterministic fallback used."
          };
        }
        save(job);
        recordEvent(job, {
          event: "handoff",
          level: job.tirion.ok ? "step" : "warn",
          agent: "tirion",
          category: "handoff",
          title: "Tirion orchestration",
          message: job.tirion.ok ? `Real session ${job.tirion.sessionId} completed` : "Tirion unavailable; deterministic fallback used",
          handoff: "tirion → omega"
        });
        return job.tirion.honestStatus;
      });

      // Human approval gate: the pipeline deliberately stops here.
      job.status = "awaiting_approval";
      job.currentStep = "awaiting_approval";
      job.approval = { required: true, approved: false, approvedAt: null, repairId: null };
      setStep(job, "awaiting_approval", {
        status: "awaiting",
        startedAt: nowIso(),
        detail: "A human must approve a safe repair before patch execution."
      });
      recordEvent(job, {
        event: "approval_required",
        level: "warn",
        agent: "system",
        category: "approval",
        title: "Human approval required",
        message: "No patch will be applied until approval is recorded in the Repair Approval Center."
      });
    } catch (error) {
      job.status = "failed";
      job.currentStep = "failed";
      job.completedAt = nowIso();
      job.lastError = truncateText(redactText(error.message), 400);
      save(job);
      recordEvent(job, {
        event: "pipeline_failed",
        level: "error",
        agent: "system",
        category: "pipeline",
        title: "Pipeline failed",
        message: job.lastError
      });
      appendJsonl(historyFile, {
        at: job.completedAt,
        jobId: job.id,
        status: "failed",
        findings: job.findings?.length || 0,
        error: job.lastError
      });
    } finally {
      // Keep the job in memory while it waits for human approval so the
      // approval endpoint can continue the same run after this pipeline ends.
      if (job.status !== "awaiting_approval") active = null;
      save(job);
    }
  }

  async function finalizeAfterRepair(result, repairId) {
    if (finalizing) {
      return { handled: false, reason: "Finalization already in progress", job: getStatus() };
    }
    const job = active;
    if (!job || job.status !== "awaiting_approval") {
      return { handled: false, reason: "No audit run is awaiting approval", job: getStatus() };
    }
    finalizing = true;
    active = job;
    try {
      job.status = "finalizing";
      job.approval = { required: true, approved: true, approvedAt: nowIso(), repairId };
      job.repair = result;
      setStep(job, "awaiting_approval", {
        status: "done",
        completedAt: nowIso(),
        detail: `Approved repair ${repairId}`
      });
      save(job);
      recordEvent(job, {
        event: "approval",
        level: "step",
        agent: "human",
        category: "approval",
        title: "Repair approved",
        message: `Human approved ${repairId}; patch execution started.`
      });

      setStep(job, "patch_execution", {
        status: result.ok ? "done" : "failed",
        startedAt: result.at || nowIso(),
        completedAt: nowIso(),
        durationMs: result.durationMs || null,
        detail: result.ok ? `${repairId} applied with backup ${result.backupId}` : `${repairId} rolled back: ${truncateText(result.reason, 300)}`
      });
      setStep(job, "testing", {
        status: result.verification?.tests?.ok && result.verification?.lint?.ok ? "done" : "failed",
        startedAt: result.verification?.at || nowIso(),
        completedAt: nowIso(),
        detail: `tests=${pass(result.verification?.tests?.ok)} lint=${pass(result.verification?.lint?.ok)}`
      });
      recordEvent(job, {
        event: result.ok ? "repair_verified" : "repair_rolled_back",
        level: result.ok ? "step" : "error",
        agent: "system",
        category: "repair",
        title: result.ok ? "Repair verified" : "Repair rolled back",
        message: result.ok ? `${repairId} passed tests, lint and local re-scan` : truncateText(result.reason || "verification failed", 300)
      });

      if (result.ok) {
        const catalogRepair = REPAIR_CATALOG.find((r) => r.id === repairId);
        const marked = markFindingsResolved(job.findings, catalogRepair?.selectors || [], {
          at: nowIso(),
          note: `${repairId} verified by tests, lint and a fresh local scan.`
        });
        job.findings = marked.findings;
        await runStep(job, "sonar_verify", async () => {
          try {
            job.sonarAfter = await api.sonarFetcher();
          } catch (error) {
            job.sonarAfter = {
              ok: false,
              errors: [redactText(error.message)],
              honestStatus: "Sonar re-fetch failed; no improvement is claimed.",
              fetchedAt: nowIso()
            };
          }
          job.sonarComparison = compareSonar(job.sonar, job.sonarAfter);
          save(job);
          recordEvent(job, {
            event: "sonar_verification",
            level: job.sonarAfter?.ok ? "step" : "warn",
            agent: "system",
            category: "sonar",
            title: "SonarQube verification",
            message: job.sonarAfter?.ok
              ? `Live Sonar snapshot re-fetched; gate ${job.sonarAfter.qualityGate?.status || "unknown"}`
              : "Sonar snapshot unavailable; no improvement claimed"
          });
          return job.sonarComparison?.honestNote || "Sonar snapshot recorded";
        });
      } else {
        setStep(job, "sonar_verify", {
          status: "done",
          completedAt: nowIso(),
          detail: "Skipped improvement claims because the repair was rolled back; no Sonar snapshot comparison used as success evidence."
        });
        job.sonarComparison = compareSonar(job.sonar, job.sonar);
      }

      await runStep(job, "omega-report", async () => {
        let runtime = manager.runtime;
        if (!runtime) {
          const modelConfig = { model: "nightshift-offline:planner", offline: true, source: "offline-fallback" };
          runtime = await api.omegaFactory(modelConfig);
          manager.runtime = runtime;
          job.omega = job.omega || {
            model: modelConfig.model,
            offline: true,
            source: modelConfig.source,
            agents: [PLANNER_ID, REPORTER_ID],
            runs: []
          };
        }
        const summaryState = {
          ...job,
          status: result.ok ? "completed" : "completed_with_rollback",
          completedTasks: result.ok ? [{ title: `Verified repair: ${result.title || repairId}` }] : [],
          failedTasks: result.ok ? [] : [{ title: `Rolled back repair: ${repairId}`, error: result.reason }],
          history: []
        };
        const started = Date.now();
        let summary = "";
        let ok = true;
        let error = null;
        try {
          summary = await api.reporter(runtime.app, runtime.agents.reporter, summaryState);
        } catch (err) {
          ok = false;
          error = truncateText(redactText(err.message), 300);
          summary = `Reporter unavailable (${error}). The structured report below is generated from verified state.`;
        }
        job.agentSummary = summary;
        job.omega.runs = Array.isArray(job.omega.runs) ? job.omega.runs : [];
        job.omega.runs.push({
          agent: REPORTER_ID,
          at: nowIso(),
          ok,
          mode: job.omega.offline ? "offline" : "live",
          model: job.omega.model,
          durationMs: Date.now() - started,
          outputSummary: truncateText(summary, 400),
          error
        });
        save(job);
        recordEvent(job, {
          event: "handoff",
          level: ok ? "step" : "warn",
          agent: REPORTER_ID,
          category: "handoff",
          title: "Omega Morning Reporter",
          message: `Omega app.run(${REPORTER_ID}) ${ok ? "completed" : "failed"}`,
          handoff: "omega → morning report"
        });
        return `agent summary (${summary.length} chars)`;
      });

      const report = api.reportWriter(job, paths.reportsDir, {
        title: "Night Shift — Morning Intelligence Report"
      });
      job.report = {
        file: relativeSafe(paths.dataRoot, report.file) || report.file.split(/[\\/]/).pop(),
        generatedAt: nowIso(),
        title: "Night Shift — Morning Intelligence Report"
      };
      job.status = result.ok ? "completed" : "completed_with_rollback";
      job.currentStep = "completed";
      job.completedAt = nowIso();
      save(job);
      recordEvent(job, {
        event: "report_generated",
        level: "step",
        agent: REPORTER_ID,
        category: "report",
        title: "Morning report generated",
        message: `${job.report.file} written`
      });
      appendJsonl(historyFile, {
        at: job.completedAt,
        jobId: job.id,
        status: job.status,
        findings: job.findings?.length || 0,
        resolved: job.findings?.filter((f) => f.trust === "resolved").length || 0,
        repair: repairId,
        repairStatus: result.status,
        tirion: job.tirion?.status || "not_started"
      });
      return { handled: true, job: publicJob(job) };
    } catch (error) {
      job.status = "failed";
      job.lastError = truncateText(redactText(error.message), 400);
      job.completedAt = nowIso();
      save(job);
      return { handled: false, reason: job.lastError, job: publicJob(job) };
    } finally {
      finalizing = false;
      active = null;
      save(job);
    }
  }

  function start({ useTirion = true, resetWorkspace: shouldReset = false } = {}) {
    const saved = readJsonIfExists(stateFile);
    if (saved && ACTIVE_STATUSES.has(saved.status) && !active) active = saved;
    if (active && ACTIVE_STATUSES.has(active.status)) {
      return { ok: false, status: "already_running", job: publicJob(active), error: "An audit is already active. View its current status or reset the demo." };
    }
    if (shouldReset) {
      api.resetWorkspace({
        workspaceDir: paths.demoWorkspaceDir,
        ledgerFile: join(paths.repairsDir, "ledger.json"),
        sampleRepoDir: paths.sampleRepoDir,
        protectedPaths: [paths.sampleRepoDir]
      });
    }
    if (!existsSync(paths.demoWorkspaceDir)) {
      copyDirectory(paths.sampleRepoDir, paths.demoWorkspaceDir);
    }

    const job = {
      id: `audit-${Date.now()}`,
      kind: "competition-audit",
      runId: `audit-${Date.now()}`,
      status: "running",
      startedAt: nowIso(),
      updatedAt: nowIso(),
      completedAt: null,
      currentStep: "workspace",
      targetRepo: paths.demoWorkspaceDir,
      targetRepoLabel: "isolated demo copy of sample-repo",
      eventLogLabel: null,
      steps: stepMap(),
      events: [],
      scan: null,
      findings: [],
      rootCauses: [],
      plan: [],
      proposals: [],
      approval: { required: true, approved: false, approvedAt: null, repairId: null },
      omega: null,
      tirion: { status: "not_started", ok: false },
      sonar: null,
      sonarAfter: null,
      sonarComparison: null,
      repair: null,
      agentSummary: "",
      report: null,
      lastError: null
    };
    job.eventLogLabel = relativeSafe(paths.dataRoot, eventLogFile(job.id));
    active = job;
    save(job);
    recordEvent(job, {
      event: "pipeline_started",
      level: "step",
      agent: "system",
      category: "pipeline",
      title: "Audit started",
      message: `Competition audit ${job.id} initialized; Tirion ${useTirion ? "enabled" : "disabled"}`
    });
    pipeline(job, { useTirion: Boolean(useTirion) }).catch((error) => {
      job.status = "failed";
      job.lastError = truncateText(redactText(error.message), 400);
      save(job);
    });
    return { ok: true, status: "running", jobId: job.id, job: publicJob(job) };
  }

  function reset() {
    const job = getStatus();
    if (job && ACTIVE_STATUSES.has(job.status) && job.status !== "awaiting_approval" && job.status !== "finalizing") {
      return { ok: false, status: "busy", error: "Audit is actively running; wait for it to reach approval or completion." };
    }
    active = null;
    finalizing = false;
    try {
      rmSync(stateFile, { force: true });
    } catch {
      /* ignore */
    }
    return { ok: true, at: nowIso() };
  }

  const manager = {
    start,
    getStatus,
    getEventLog,
    handleRepairApplied: finalizeAfterRepair,
    reset,
    get repairSummary() {
      return repairSummary(join(paths.repairsDir, "ledger.json"));
    }
  };

  return manager;
}

function pass(value) {
  return value ? "PASS" : "FAIL";
}
