import { createReadStream, existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { PLANNER_ID, REPORTER_ID, createOmegaApp, resolveRuntimeConfig } from "./agents.mjs";
import { createAuditManager } from "./audit.mjs";
import { findingCounts, normalizeFindings, securityFindings } from "./findings.mjs";
import { createRecoveryManager } from "./recovery.mjs";
import {
  REPAIR_CATALOG,
  RepairHttpError,
  analyzeRepairs,
  applyRepair,
  repairSummary,
  resetWorkspace,
  rollbackRepair
} from "./repair.mjs";
import { buildIntelligenceReport } from "./report.mjs";
import { runQuickScans, runRepositoryScans } from "./scanners.mjs";
import { fetchSonarIntelligence, summarizeSonar } from "./sonar.mjs";
import { getTirionStatus, verifyTirionHeadless } from "./tirion.mjs";
import {
  appendJsonl,
  buildProjectPaths,
  nowIso,
  readJsonIfExists,
  readJsonl,
  readTextIfExists,
  redactValue,
  relativeSafe,
  safeResolve,
  truncateText
} from "./util.mjs";

const __dirname = resolve(fileURLToPath(new URL(".", import.meta.url)));
const ROOT = resolve(__dirname, "..");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon"
};

function send(res, status, body, type = "application/json; charset=utf-8", extraHeaders = {}) {
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", ...extraHeaders });
  res.end(body);
}

function sendJson(res, status, data, extraHeaders) {
  send(res, status, JSON.stringify(redactValue(data), null, 2), "application/json; charset=utf-8", extraHeaders);
}

function listFiles(dir, ext) {
  if (!dir || !existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => !ext || name.endsWith(ext))
    .map((name) => {
      const full = join(dir, name);
      const stat = statSync(full);
      return {
        name,
        path: full,
        label: relativeSafe(ROOT, full) || name,
        mtimeMs: stat.mtimeMs,
        size: stat.size
      };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
}

function getDemoData(paths) {
  const report = join(paths.docsDir, "example-run", "sample-morning-report.md");
  const log = join(paths.docsDir, "example-run", "sample-night-shift.log");
  const state = join(paths.stateDir, "night-shift-state.json");
  return {
    mode: "demo",
    label: "Labeled demo/sample data",
    state: readJsonIfExists(state),
    logEntries: readJsonl(log, 400),
    reportText: readTextIfExists(report),
    reportPath: report,
    logPath: existsSync(log) ? log : null,
    statePath: existsSync(state) ? state : null,
    notes: [
      "This view uses sample run artifacts from docs/example-run and local state when present.",
      "No simulated success is mixed into live run logs."
    ]
  };
}

function getLiveData(url, paths) {
  const requestedState = url.searchParams.get("stateDir");
  const requestedRuns = url.searchParams.get("runsDir");
  const requestedReports = url.searchParams.get("reportsDir");

  const allowed = (requested, fallback) => {
    if (!requested) return fallback;
    const resolved = safeResolve(paths.rootDir, resolve(requested));
    return resolved;
  };

  const stateDir = allowed(requestedState, paths.stateDir);
  const runsDir = allowed(requestedRuns, paths.runsDir);
  const reportsDir = allowed(requestedReports, paths.reportsDir);
  if (!stateDir || !runsDir || !reportsDir) {
    return { error: "Invalid directory path. Paths must stay inside the project directory." };
  }

  const statePath = join(stateDir, "night-shift-state.json");
  const state = readJsonIfExists(statePath);
  const logs = listFiles(runsDir, ".log");
  const reports = listFiles(reportsDir, ".md");

  let selectedLog = logs[0]?.path || null;
  if (state?.runId) {
    const byRun = logs.find((entry) => entry.name.includes(state.runId));
    if (byRun) selectedLog = byRun.path;
  }
  const selectedReport = reports.find((entry) => state?.runId && entry.name.includes(state.runId))?.path || reports[0]?.path || null;

  return {
    mode: "live",
    label: "Live local project data",
    state,
    statePath: existsSync(statePath) ? statePath : null,
    logPath: selectedLog,
    logEntries: selectedLog ? readJsonl(selectedLog, 500) : [],
    reportPath: selectedReport,
    reportText: selectedReport ? readTextIfExists(selectedReport) : null,
    available: {
      logs: logs.slice(0, 12),
      reports: reports.slice(0, 12)
    },
    notes: [
      "Live data is read from local state, JSONL logs, and generated reports.",
      "SonarCloud indexes GitHub main, not this local workspace."
    ]
  };
}

function serveStatic(res, pathname, uiDir) {
  const relative = pathname === "/" ? "/index.html" : pathname;
  const decoded = decodeURIComponent(relative).replace(/^\//, "");
  const file = safeResolve(uiDir, join(uiDir, decoded));
  if (!file || !existsSync(file) || statSync(file).isDirectory()) {
    return send(res, 404, "Not found", "text/plain; charset=utf-8");
  }
  const type = MIME[extname(file).toLowerCase()] || "application/octet-stream";
  res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" });
  return createReadStream(file).pipe(res);
}

function readBody(req, maxBytes = 65536) {
  return new Promise((resolvePromise, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error("Request body too large"), { status: 413, code: "BODY_TOO_LARGE" }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) return resolvePromise({});
      try {
        resolvePromise(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error("Invalid JSON body"), { status: 400, code: "INVALID_JSON" }));
      }
    });
    req.on("error", reject);
  });
}

function asBoolean(value, fallback = false) {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  const normalized = String(value).toLowerCase();
  if (["true", "1", "yes", "on"].includes(normalized)) return true;
  if (["false", "0", "no", "off"].includes(normalized)) return false;
  return fallback;
}

function errorPayload(error) {
  if (error instanceof RepairHttpError) {
    return { status: error.status, body: { ok: false, error: error.message, code: error.code } };
  }
  const status = error?.status && Number.isInteger(error.status) ? error.status : 500;
  return {
    status,
    body: {
      ok: false,
      error: truncateText(error?.message || "Request failed", 400),
      code: error?.code || "REQUEST_FAILED"
    }
  };
}

export function startServer(options = {}) {
  const {
    port = 4173,
    host = "127.0.0.1",
    env = process.env,
    deps = {}
  } = options;
  const rootDir = resolve(options.rootDir || ROOT);
  const dataRoot = resolve(options.dataRoot || process.env.NIGHT_SHIFT_DATA_DIR || rootDir);
  const paths = {
    ...buildProjectPaths(rootDir, dataRoot),
    ...(options.paths || {})
  };
  paths.rootDir = resolve(paths.rootDir);
  paths.dataRoot = resolve(paths.dataRoot);
  if (!paths.uiDir || !existsSync(paths.uiDir)) paths.uiDir = join(ROOT, "ui");

  const apiLog = join(paths.auditDir, "api.jsonl");
  const audit = deps.auditManager || createAuditManager({ paths, rootDir, env, deps: deps.auditDeps });
  const recovery = deps.recoveryManager || createRecoveryManager({ paths, rootDir });
  const sonarFetcher = deps.sonarFetcher || (() => fetchSonarIntelligence({}, env));
  const quickScans = deps.quickScans || runQuickScans;
  const fullScans = deps.fullScans || runRepositoryScans;
  const tirionStatusFetcher = deps.tirionStatusFetcher || (() => getTirionStatus({ workspace: rootDir, env }));
  const tirionVerifier = deps.tirionVerifier || ((prompt) => verifyTirionHeadless({ workspace: rootDir, env, prompt }));
  const omegaConfigFetcher = deps.omegaConfigFetcher || (() => resolveRuntimeConfig());
  const omegaFactory = deps.omegaFactory || createOmegaApp;
  const applyRepairImpl = deps.applyRepair || applyRepair;
  const rollbackRepairImpl = deps.rollbackRepair || rollbackRepair;
  const resetWorkspaceImpl = deps.resetWorkspace || resetWorkspace;

  const cache = new Map();
  async function cached(key, ttlMs, loader, force = false) {
    const entry = cache.get(key);
    const now = Date.now();
    if (!force && entry && now - entry.at < ttlMs) return entry.value;
    const value = await loader();
    cache.set(key, { at: Date.now(), value });
    return value;
  }

  async function cachedSonar(force = false) {
    return cached(
      "sonar",
      5 * 60 * 1000,
      async () => {
        try {
          return await sonarFetcher();
        } catch (error) {
          return {
            ok: false,
            errors: [truncateText(String(error?.message || error), 300)],
            fetchedAt: nowIso(),
            honestStatus: "Sonar fetch failed; no quality data is claimed."
          };
        }
      },
      force
    );
  }

  async function cachedTirion(force = false) {
    return cached(
      "tirion",
      60 * 1000,
      async () => {
        try {
          return await tirionStatusFetcher();
        } catch (error) {
          return {
            ok: false,
            available: false,
            errors: [truncateText(String(error?.message || error), 300)],
            honestStatus: "Tirion status check failed; no CLI success is claimed.",
            checkedAt: nowIso()
          };
        }
      },
      force
    );
  }

  async function cachedOmega(force = false) {
    return cached(
      "omega",
      5 * 60 * 1000,
      async () => {
        try {
          const config = await omegaConfigFetcher();
          let runtime;
          if (config.offline) {
            runtime = await omegaFactory(config);
          } else {
            try {
              runtime = await omegaFactory(config);
            } catch (error) {
              runtime = await omegaFactory({ model: "nightshift-offline:planner", offline: true, source: "offline-fallback" });
            }
          }
          return {
            ok: true,
            available: true,
            model: runtime.modelConfig?.model || config.model,
            offline: Boolean(config.offline),
            source: config.source || null,
            agents: [PLANNER_ID, REPORTER_ID],
            appReady: Boolean(runtime.app && runtime.agents),
            entryPoint: "createOmega() + app.run()",
            honestStatus: config.offline
              ? "Omega is running with the deterministic offline provider; no paid key is required."
              : "Omega is configured with a live provider; agent calls run through app.run().",
            checkedAt: nowIso()
          };
        } catch (error) {
          return {
            ok: false,
            available: false,
            model: null,
            offline: true,
            agents: [PLANNER_ID, REPORTER_ID],
            appReady: false,
            entryPoint: "createOmega() + app.run()",
            honestStatus: "Omega initialization failed; no agent success is claimed.",
            error: truncateText(String(error?.message || error), 300),
            checkedAt: nowIso()
          };
        }
      },
      force
    );
  }

  function cachedQuickFindings() {
    return cached(
      "quick-findings",
      20 * 1000,
      async () => {
        const scans = (await quickScans(paths.demoWorkspaceDir)) || [];
        return {
          scannedAt: nowIso(),
          workspaceLabel: "isolated demo copy of sample-repo",
          scans: scans.map((scan) => ({ name: scan.name, ok: Boolean(scan.ok), count: (scan.items || []).length, note: scan.note || "" })),
          findings: normalizeFindings(scans, { now: nowIso() })
        };
      },
      false
    );
  }

  function getRepairProposals(findings = []) {
    const ledgerFile = join(paths.repairsDir, "ledger.json");
    return analyzeRepairs({ workspaceDir: paths.demoWorkspaceDir, ledgerFile, findings });
  }

  function reportFileFromJob(job) {
    if (!job?.report?.file) return null;
    const candidate = resolve(paths.reportsDir, job.report.file);
    const safe = safeResolve(paths.reportsDir, candidate);
    if (!safe || !existsSync(safe)) return resolve(paths.reportsDir, job.report.file.split(/[\\/]/).pop());
    return safe;
  }

  function resolveReportSource(job) {
    const fromJob = reportFileFromJob(job);
    if (fromJob && existsSync(fromJob)) {
      return {
        file: fromJob,
        label: "generated competition audit report",
        jobId: job?.id || null,
        status: job?.status || null,
        generatedAt: job?.report?.generatedAt || job?.completedAt || null
      };
    }
    const live = getLiveData(new URL("http://local/api/live"), paths);
    if (live.reportPath && existsSync(live.reportPath)) {
      return {
        file: live.reportPath,
        label: "labeled local overnight report preview",
        jobId: live.state?.runId || null,
        status: live.state?.status || "overnight-preview",
        generatedAt: live.state?.lastUpdatedAt || null
      };
    }
    return null;
  }

  async function handleRequest(req, res) {
    const started = Date.now();
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const pathname = url.pathname;
    const method = req.method || "GET";
    let auditStatus = 200;

    res.on("finish", () => {
      try {
        appendJsonl(apiLog, {
          ts: nowIso(),
          method,
          path: pathname,
          queryKeys: Array.from(url.searchParams.keys()).slice(0, 10),
          bodyKeys: req.bodyKeys || [],
          status: auditStatus,
          durationMs: Date.now() - started
        });
      } catch {
        /* audit logging must never break a response */
      }
    });

    const json = (status, data, headers) => {
      auditStatus = status;
      return sendJson(res, status, data, headers);
    };

    try {
      if (method === "GET" && pathname === "/api/health") {
        return json(200, { ok: true, name: "night-shift", ui: true, edition: "competition-final", time: nowIso() });
      }

      if (method === "GET" && pathname === "/api/demo") {
        return json(200, getDemoData(paths));
      }

      if (method === "GET" && pathname === "/api/live") {
        const data = getLiveData(url, paths);
        if (data.error) return json(400, { ok: false, error: data.error });
        return json(200, data);
      }

      if (method === "GET" && pathname === "/api/overview") {
        const [live, tirion, sonar] = await Promise.all([
          Promise.resolve(getLiveData(new URL("http://local/api/live"), paths)),
          cache.get("tirion")?.value || null,
          cache.get("sonar")?.value || null
        ]);
        const auditStatusJob = audit.getStatus();
        const recoveryStatus = recovery.getStatus();
        const quick = await cachedQuickFindings();
        const counts = findingCounts(auditStatusJob?.findings?.length ? auditStatusJob.findings : quick.findings);
        return json(200, {
          ok: true,
          generatedAt: nowIso(),
          run: {
            id: live.state?.runId || auditStatusJob?.id || null,
            status: auditStatusJob?.status || live.state?.status || "no_run",
            phase: auditStatusJob?.currentStep || live.state?.phase || null,
            cycle: live.state?.cycle ?? null,
            startedAt: auditStatusJob?.startedAt || live.state?.startedAt || null,
            updatedAt: auditStatusJob?.completedAt || live.state?.lastUpdatedAt || null,
            source: auditStatusJob?.id ? "competition audit" : "local overnight run"
          },
          findings: counts,
          repairs: repairSummary(join(paths.repairsDir, "ledger.json")),
          audit: auditStatusJob
            ? { id: auditStatusJob.id, status: auditStatusJob.status, currentStep: auditStatusJob.currentStep, approvalRequired: auditStatusJob.approval?.required || false }
            : null,
          recovery: recoveryStatus
            ? { id: recoveryStatus.id, status: recoveryStatus.status, verified: recoveryStatus.verify?.verified ?? null }
            : null,
          tirion: tirion
            ? { available: Boolean(tirion.available), status: tirion.status || (tirion.available ? "available" : "unavailable"), version: tirion.cli?.version || null, headlessReady: Boolean(tirion.headlessReady) }
            : { available: null, status: "not_checked", note: "Open Integration Observatory to check the installed CLI." },
          sonar: summarizeSonar(sonar),
          dataSources: ["local state", "JSONL logs", "generated reports", "isolated demo workspace", "live Sonar API when fetched"]
        });
      }

      if (method === "GET" && pathname === "/api/integrations") {
        const [tirion, omega, sonar] = await Promise.all([
          cachedTirion(asBoolean(url.searchParams.get("refresh"))),
          cachedOmega(asBoolean(url.searchParams.get("refresh"))),
          cachedSonar(asBoolean(url.searchParams.get("refresh")))
        ]);
        return json(200, {
          ok: true,
          generatedAt: nowIso(),
          tirion,
          omega,
          sonar: {
            ...sonar,
            summary: summarizeSonar(sonar),
            config: {
              hostUrl: sonar.hostUrl || null,
              projectKey: sonar.projectKey || null,
              branch: sonar.branch || null,
              authenticated: Boolean(sonar.authenticated),
              tokenPresent: Boolean(sonar.authenticated)
            }
          },
          chain: [
            { from: "Tirion", to: "Omega", role: "workflow orchestration / task handoff", status: tirion.ok ? "verified" : tirion.available ? "available" : "fallback" },
            { from: "Omega", to: "Repair pipeline", role: "planning and morning reporting via app.run()", status: omega.ok ? "verified" : "fallback" },
            { from: "Repair pipeline", to: "SonarQube", role: "live quality gate verification on GitHub main", status: sonar.ok ? "verified" : "unavailable" }
          ],
          notes: [
            "Real Tirion CLI checks run only on explicit refresh or verification actions.",
            "No API keys, auth output, or token values are returned to the browser.",
            "SonarCloud indexes GitHub main, not the isolated local demo workspace."
          ]
        });
      }

      if (method === "POST" && pathname === "/api/integrations/tirion/verify") {
        const body = await readBody(req);
        req.bodyKeys = Object.keys(body || {});
        const prompt = body.prompt || "Reply with exactly: NIGHT_SHIFT_TIRION_OK";
        if (String(prompt).length > 1200) return json(400, { ok: false, error: "Prompt is too long." });
        const result = await tirionVerifier(prompt);
        return json(result.ok ? 200 : 502, { ok: Boolean(result.ok), ...result });
      }

      if (method === "GET" || method === "POST") {
        if (pathname === "/api/sonar") {
          const force = method === "POST" ? true : asBoolean(url.searchParams.get("refresh"));
          if (method === "POST") {
            const body = await readBody(req);
            req.bodyKeys = Object.keys(body || {});
          }
          const data = await cachedSonar(force);
          return json(data.ok ? 200 : 502, { ok: Boolean(data.ok), ...data, summary: summarizeSonar(data) });
        }
      }

      if (method === "GET" && pathname === "/api/agents") {
        const omega = await cachedOmega(asBoolean(url.searchParams.get("refresh")));
        const job = audit.getStatus();
        return json(200, {
          ok: true,
          runtime: omega,
          agents: [
            { id: PLANNER_ID, role: "Night Auditor", function: "turns findings into a task plan", entry: "app.run()" },
            { id: REPORTER_ID, role: "Morning Reporter", function: "writes the morning intelligence summary", entry: "app.run()" }
          ],
          runs: job?.omega?.runs || [],
          plan: job?.plan || [],
          note: "Offline deterministic provider is the default; a live provider is optional and failures are reported honestly."
        });
      }

      if (method === "GET" && pathname === "/api/repository") {
        const quick = await cachedQuickFindings();
        const job = audit.getStatus();
        return json(200, {
          ok: true,
          ...quick,
          counts: findingCounts(job?.findings?.length ? job.findings : quick.findings),
          auditFindings: job?.findings || [],
          workspace: {
            label: "isolated demo copy of sample-repo",
            path: paths.demoWorkspaceDir,
            trackedFixtureProtected: true
          }
        });
      }

      if (method === "POST" && pathname === "/api/repository/scan") {
        const body = await readBody(req);
        req.bodyKeys = Object.keys(body || {});
        const scans = (await fullScans(paths.demoWorkspaceDir)) || [];
        const findings = normalizeFindings(scans, { now: nowIso() });
        cache.set("quick-findings", { at: Date.now(), value: { scannedAt: nowIso(), workspaceLabel: "isolated demo copy of sample-repo", scans: scans.map((s) => ({ name: s.name, ok: Boolean(s.ok), count: (s.items || []).length, note: s.note || "" })), findings } });
        return json(200, {
          ok: true,
          scannedAt: nowIso(),
          scans: scans.map((s) => ({ name: s.name, ok: Boolean(s.ok), count: (s.items || []).length, note: s.note || "" })),
          findings,
          counts: findingCounts(findings),
          note: "Full scan includes npm registry checks when npm is available; failures are labeled, never reported as clean."
        });
      }

      if (method === "GET" && pathname === "/api/security") {
        const quick = await cachedQuickFindings();
        const job = audit.getStatus();
        const findings = securityFindings(job?.findings?.length ? job.findings : quick.findings);
        const sonar = cache.get("sonar")?.value;
        return json(200, {
          ok: true,
          findings,
          counts: findingCounts(findings),
          sonar: summarizeSonar(sonar),
          note: "Findings are scanner-confirmed or potential with source evidence; nothing is reported as resolved without verification."
        });
      }

      if (method === "GET" && pathname === "/api/repairs") {
        const quick = await cachedQuickFindings();
        const job = audit.getStatus();
        const findings = job?.findings?.length ? job.findings : quick.findings;
        const proposals = getRepairProposals(findings);
        return json(200, {
          ok: true,
          approvalRequired: true,
          catalogSize: REPAIR_CATALOG.length,
          audit: job ? { id: job.id, status: job.status, approval: job.approval || null } : null,
          proposals,
          ledger: repairSummary(join(paths.repairsDir, "ledger.json")),
          protectedPaths: [paths.sampleRepoDir],
          note: "Patches apply only to the isolated demo copy. Approval is required; failed verification rolls back automatically."
        });
      }

      if (method === "POST" && pathname === "/api/repairs/apply") {
        const body = await readBody(req);
        req.bodyKeys = Object.keys(body || {});
        if (body.approved !== true) {
          return json(403, { ok: false, error: "Human approval is required before a patch is applied.", code: "APPROVAL_REQUIRED" });
        }
        const repairId = String(body.repairId || "").trim();
        if (!/^[A-Za-z0-9._:-]{1,120}$/.test(repairId)) {
          return json(400, { ok: false, error: "Invalid repair id.", code: "INVALID_REPAIR_ID" });
        }
        const job = audit.getStatus();
        const result = await applyRepairImpl({
          workspaceDir: paths.demoWorkspaceDir,
          repairId,
          approved: true,
          ledgerFile: join(paths.repairsDir, "ledger.json"),
          allowedRoot: paths.dataRoot,
          protectedPaths: [paths.sampleRepoDir],
          sonarFetcher,
          sonarBefore: job?.sonar || cache.get("sonar")?.value || null,
          quickScans
        });
        cache.delete("quick-findings");
        cache.delete("sonar");
        const finalized = await audit.handleRepairApplied(result, repairId);
        return json(200, { ok: Boolean(result.ok), ...result, finalized });
      }

      if (method === "POST" && pathname === "/api/repairs/rollback") {
        const body = await readBody(req);
        req.bodyKeys = Object.keys(body || {});
        const repairId = String(body.repairId || "").trim();
        if (!/^[A-Za-z0-9._:-]{1,120}$/.test(repairId)) {
          return json(400, { ok: false, error: "Invalid repair id.", code: "INVALID_REPAIR_ID" });
        }
        const result = await rollbackRepairImpl({
          workspaceDir: paths.demoWorkspaceDir,
          repairId,
          ledgerFile: join(paths.repairsDir, "ledger.json"),
          allowedRoot: paths.dataRoot,
          protectedPaths: [paths.sampleRepoDir]
        });
        cache.delete("quick-findings");
        return json(200, result);
      }

      if (method === "POST" && pathname === "/api/repairs/reset") {
        const body = await readBody(req);
        req.bodyKeys = Object.keys(body || {});
        if (asBoolean(body.auditReset, true)) audit.reset();
        resetWorkspaceImpl({
          workspaceDir: paths.demoWorkspaceDir,
          ledgerFile: join(paths.repairsDir, "ledger.json"),
          sampleRepoDir: paths.sampleRepoDir,
          protectedPaths: [paths.sampleRepoDir]
        });
        cache.delete("quick-findings");
        return json(200, { ok: true, at: nowIso(), note: "Isolated demo workspace restored from the tracked sample-repo fixture." });
      }

      if (method === "GET" && pathname === "/api/audit/status") {
        return json(200, { ok: true, job: audit.getStatus() });
      }

      if (method === "POST" && pathname === "/api/audit/start") {
        const body = await readBody(req);
        req.bodyKeys = Object.keys(body || {});
        const result = audit.start({
          useTirion: asBoolean(body.useTirion, true),
          resetWorkspace: asBoolean(body.resetWorkspace, false)
        });
        return json(result.ok ? 202 : 409, result);
      }

      if (method === "POST" && pathname === "/api/audit/reset") {
        await readBody(req).catch(() => ({}));
        return json(200, audit.reset());
      }

      if (method === "GET" && pathname === "/api/audit/events") {
        const jobId = url.searchParams.get("jobId") || audit.getStatus()?.id;
        return json(200, { ok: true, jobId: jobId || null, events: audit.getEventLog(jobId) });
      }

      if (method === "GET" && pathname === "/api/recovery/status") {
        return json(200, { ok: true, job: recovery.getStatus() });
      }

      if (method === "GET" && pathname === "/api/recovery/history") {
        return json(200, { ok: true, history: recovery.getHistory(10) });
      }

      if (method === "POST" && pathname === "/api/recovery/start") {
        const body = await readBody(req);
        req.bodyKeys = Object.keys(body || {});
        const crashAfter = Number(body.crashAfter) || 2;
        if (!Number.isFinite(crashAfter) || crashAfter < 1 || crashAfter > 4) {
          return json(400, { ok: false, error: "crashAfter must be between 1 and 4." });
        }
        const result = recovery.start({ crashAfter });
        return json(result.ok ? 202 : 409, result);
      }

      if (method === "GET" && pathname === "/api/replay") {
        const job = audit.getStatus();
        const recoveryJob = recovery.getStatus();
        const live = getLiveData(new URL("http://local/api/live"), paths);
        const auditEvents = (audit.getEventLog(job?.id) || []).map((entry) => ({
          ts: entry.ts || entry.at || null,
          source: "audit",
          level: entry.level || "info",
          agent: entry.agent || "system",
          title: entry.title || entry.event || "Audit event",
          detail: entry.message || entry.detail || null
        }));
        const cliEvents = (live.logEntries || []).map((entry) => ({
          ts: entry.ts || null,
          source: "overnight-run",
          level: entry.level || "info",
          agent: "night-shift",
          title: entry.message || "Log event",
          detail: entry.data ? truncateText(JSON.stringify(entry.data), 320) : null
        }));
        const recoveryEvents = (recoveryJob?.steps || []).map((step) => ({
          ts: step.startedAt || step.completedAt || null,
          source: "recovery",
          level: step.status === "failed" ? "error" : step.status === "done" ? "step" : "info",
          agent: "recovery-lab",
          title: step.title,
          detail: step.detail || null
        }));
        const events = [...auditEvents, ...cliEvents, ...recoveryEvents]
          .filter((entry) => entry.ts)
          .sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
        return json(200, {
          ok: true,
          generatedAt: nowIso(),
          sources: [
            { id: "audit", label: "Competition audit event log", count: auditEvents.length },
            { id: "overnight-run", label: "Overnight JSONL run log", count: cliEvents.length },
            { id: "recovery", label: "Recovery lab", count: recoveryEvents.length }
          ],
          events,
          checkpoint: {
            runId: live.state?.runId || null,
            status: live.state?.status || null,
            resumes: (live.state?.history || []).filter((h) => h.event === "resumed").length,
            completedTasks: (live.state?.completedTasks || []).length,
            lastUpdatedAt: live.state?.lastUpdatedAt || null
          }
        });
      }

      if (method === "GET" && pathname === "/api/report") {
        const job = audit.getStatus();
        const source = resolveReportSource(job);
        if (!source) {
          return json(200, {
            ok: true,
            jobId: job?.id || null,
            status: job?.status || "no_report",
            generatedAt: job?.report?.generatedAt || job?.completedAt || null,
            file: null,
            reportText: buildIntelligenceReport(job || {}),
            downloadedFrom: "structured report built from verified state",
            note: "No report file is available yet. This preview is built only from verified local state."
          });
        }
        const text = readTextIfExists(source.file);
        return json(200, {
          ok: true,
          jobId: source.jobId,
          status: source.status,
          generatedAt: source.generatedAt,
          file: relativeSafe(paths.dataRoot, source.file) || source.file,
          source: source.label,
          reportText: text || buildIntelligenceReport(job || {}),
          downloadedFrom: text ? source.label : "structured report built from verified state",
          note: text
            ? job?.id
              ? "Report is read from the generated competition audit file."
              : "Report is read from the local overnight run; no competition audit has been started."
            : "Report built from current verified state; generate a full audit to write a file."
        });
      }

      if (method === "GET" && pathname === "/api/report/download") {
        const source = resolveReportSource(audit.getStatus());
        const file = source?.file;
        if (!file || !existsSync(file)) return json(404, { ok: false, error: "No report file is available to download." });
        auditStatus = 200;
        res.writeHead(200, {
          "Content-Type": "text/markdown; charset=utf-8",
          "Cache-Control": "no-store",
          "Content-Disposition": `attachment; filename="${file.split(/[\\/]/).pop().replace(/[^A-Za-z0-9._-]/g, "_")}"`
        });
        return createReadStream(file).pipe(res);
      }

      if (method === "POST" && pathname === "/api/demo/reset") {
        await readBody(req).catch(() => ({}));
        audit.reset();
        resetWorkspaceImpl({
          workspaceDir: paths.demoWorkspaceDir,
          ledgerFile: join(paths.repairsDir, "ledger.json"),
          sampleRepoDir: paths.sampleRepoDir,
          protectedPaths: [paths.sampleRepoDir]
        });
        cache.delete("quick-findings");
        return json(200, { ok: true, at: nowIso(), note: "Demo workspace and audit state reset; tracked example artifacts were not modified." });
      }

      if (pathname.startsWith("/api/")) {
        return json(404, { ok: false, error: "Not found" });
      }

      if (method !== "GET" && method !== "HEAD") {
        auditStatus = 405;
        return send(res, 405, "Method not allowed", "text/plain; charset=utf-8");
      }

      return serveStatic(res, pathname, paths.uiDir);
    } catch (error) {
      const payload = errorPayload(error);
      return json(payload.status, payload.body);
    }
  }

  const server = createServer((req, res) => {
    handleRequest(req, res).catch((error) => {
      if (!res.headersSent) {
        const payload = errorPayload(error);
        sendJson(res, payload.status, payload.body);
      } else {
        res.end();
      }
    });
  });

  return new Promise((resolvePromise) => {
    server.listen(port, host, () => {
      const address = server.address();
      const actualPort = typeof address === "object" && address ? address.port : port;
      resolvePromise({ server, port: actualPort, url: `http://${host}:${actualPort}`, paths });
    });
  });
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const port = Number(process.env.PORT || 4173);
  const host = process.env.HOST || "127.0.0.1";
  startServer({ port, host }).then(({ url }) => {
    console.log(`Night Shift competition dashboard: ${url}`);
  }).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
