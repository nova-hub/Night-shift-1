import { closeSync, cpSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createUnifiedDiff } from "./diff.mjs";
import { findingMatches, normalizeFindings } from "./findings.mjs";
import { runQuickScans } from "./scanners.mjs";
import { compareSonar } from "./sonar.mjs";
import { runRepoCheck } from "./tools.mjs";
import { isSafeId, nowIso, readJsonIfExists, safeJoin, truncateText, writeJsonAtomic, writeTextAtomic } from "./util.mjs";

export class RepairHttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = "RepairHttpError";
    this.status = status;
    this.code = code;
  }
}

const ADD_WORK = `test("add works", () => {
  assert.equal(add(2, 3), 5);
});`;

const ADD_TESTS = `test("add works", () => {
  assert.equal(add(2, 3), 5);
});

test("add rejects non-number inputs", () => {
  assert.throws(() => add("2", 3), TypeError);
  assert.throws(() => add(2, NaN), TypeError);
});`;

const GREET_TESTS = `test("add works", () => {
  assert.equal(add(2, 3), 5);
});

test("greet escapes HTML characters", () => {
  assert.equal(greet("<script>"), "Hello &lt;script&gt;");
  assert.equal(greet("A & B"), "Hello A &amp; B");
});`;

export const REPAIR_CATALOG = [
  {
    id: "repair-add-input-validation",
    title: "Validate add() inputs and add regression tests",
    summary: "Replace the TODO in add() with an explicit finite-number guard and test non-number rejection.",
    risk: "low",
    category: "reliability",
    rootCause: "add() concatenates arbitrary inputs because no type check exists; JavaScript coerces strings and arrays instead of rejecting them.",
    expectedImpact: "Invalid inputs throw a clear TypeError; valid numeric additions keep working and are covered by new tests.",
    selectors: [{ type: "todo", file: "src/index.js", textIncludes: "non-number" }],
    files: [
      {
        path: "src/index.js",
        find: `export function add(a, b) {
  // TODO: handle non-number inputs
  return a + b;
}`,
        replace: `export function add(a, b) {
  if (typeof a !== "number" || typeof b !== "number" || !Number.isFinite(a) || !Number.isFinite(b)) {
    throw new TypeError("add expects two finite numbers");
  }
  return a + b;
}`
      },
      { path: "test.js", find: ADD_WORK, replace: ADD_TESTS }
    ],
    testCommand: "npm test",
    lintCommand: "npm run lint"
  },
  {
    id: "repair-sanitize-greet",
    title: "Sanitize greet() input and test escaping",
    summary: "Resolve the FIXME by escaping HTML-significant characters before interpolating a name, with tests.",
    risk: "low",
    category: "security",
    rootCause: "greet() concatenates caller-supplied text directly into a string; unescaped HTML characters can be rendered as markup by a consumer.",
    expectedImpact: "Names are HTML-escaped before interpolation; the vulnerable marker is removed and escaping behaviour is covered by tests.",
    selectors: [
      { type: "todo", file: "src/index.js", textIncludes: "sanitize name" },
      { type: "missing_tests", name: "greet" }
    ],
    files: [
      {
        path: "src/index.js",
        find: `export function greet(name) {
  // FIXME: sanitize name
  return "Hello " + name;
}`,
        replace: `export function greet(name) {
  const safeName = String(name ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
  return "Hello " + safeName;
}`
      },
      { path: "test.js", find: 'import { add } from "./src/index.js";', replace: 'import { add, greet } from "./src/index.js";' },
      { path: "test.js", find: ADD_WORK, replace: GREET_TESTS }
    ],
    testCommand: "npm test",
    lintCommand: "npm run lint"
  },
  {
    id: "repair-readme-todo",
    title: "Replace README TODO with maintenance guidance",
    summary: "Remove the stale 'Add real tests' TODO and document the existing test and lint commands.",
    risk: "low",
    category: "maintainability",
    rootCause: "README still claims tests are missing even though test.js exists and npm scripts are declared.",
    expectedImpact: "Documentation no longer reports an outdated TODO and points maintainers to the real checks.",
    selectors: [{ type: "todo", file: "README.md", textIncludes: "Add real tests" }],
    files: [
      {
        path: "README.md",
        find: `## TODO
- Add real tests`,
        replace: `## Maintenance
- Tests live in \`test.js\`; run \`npm test\`
- Lint check: \`npm run lint\``
      }
    ],
    testCommand: "npm test",
    lintCommand: "npm run lint"
  }
];

const SENSITIVE_NAMES = new Set([".env", ".env.local", "package-lock.json", "node_modules", ".git", ".github"]);

function defaultLedger() {
  return { version: 1, active: {}, history: [] };
}

export function loadLedger(ledgerFile) {
  const saved = readJsonIfExists(ledgerFile);
  if (!saved || typeof saved !== "object") return defaultLedger();
  return {
    version: 1,
    active: saved.active && typeof saved.active === "object" ? saved.active : {},
    history: Array.isArray(saved.history) ? saved.history.slice(-200) : []
  };
}

export function saveLedger(ledgerFile, ledger) {
  writeJsonAtomic(ledgerFile, ledger);
  return ledger;
}

function appendHistory(ledger, event) {
  ledger.history.push({ at: nowIso(), ...event });
  if (ledger.history.length > 200) ledger.history = ledger.history.slice(-200);
}

function assertWorkspace(workspaceDir, allowedRoot, protectedPaths = []) {
  const workspace = resolve(workspaceDir);
  if (allowedRoot) {
    const safe = safeJoin(allowedRoot, workspace);
    if (!safe || safe !== workspace) {
      throw new RepairHttpError(403, "UNSAFE_WORKSPACE", "Workspace must stay inside the Night Shift demo data directory.");
    }
  }
  for (const protectedPath of protectedPaths) {
    const candidate = resolve(protectedPath);
    if (workspace === candidate || workspace.startsWith(candidate + "\\") || workspace.startsWith(candidate + "/")) {
      throw new RepairHttpError(403, "PROTECTED_WORKSPACE", "The tracked sample repository is protected. Use the isolated demo copy.");
    }
  }
  if (!existsSync(workspace)) throw new RepairHttpError(404, "WORKSPACE_MISSING", "Demo workspace does not exist.");
  return workspace;
}

function assertRepairFile(workspace, relativePath) {
  if (!isSafeId(relativePath, /^[A-Za-z0-9._/-]{1,160}$/)) {
    throw new RepairHttpError(403, "UNSAFE_PATH", "Repair path is not allowed.");
  }
  const segments = relativePath.split("/");
  if (segments.some((s) => s === ".." || s === "." || SENSITIVE_NAMES.has(s))) {
    throw new RepairHttpError(403, "UNSAFE_PATH", "Repair path is not allowed.");
  }
  const full = safeJoin(workspace, relativePath);
  if (!full) throw new RepairHttpError(403, "UNSAFE_PATH", "Repair path escapes the workspace.");
  return { full, relativePath: relativePath.replace(/\\/g, "/") };
}

function acquireLock(repairsDir) {
  const lockFile = join(repairsDir, "repair.lock");
  mkdirSync(repairsDir, { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(lockFile, "wx");
      writeFileSync(fd, JSON.stringify({ pid: process.pid, at: nowIso() }), "utf8");
      return () => {
        try {
          closeSync(fd);
        } catch {
          /* ignore */
        }
        try {
          rmSync(lockFile, { force: true });
        } catch {
          /* ignore */
        }
      };
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      let stale = true;
      try {
        stale = Date.now() - statSync(lockFile).mtimeMs > 60000;
      } catch {
        stale = true;
      }
      if (!stale || attempt === 1) {
        throw new RepairHttpError(409, "REPAIR_BUSY", "Another repair is in progress. Try again shortly.");
      }
      rmSync(lockFile, { force: true });
    }
  }
  throw new RepairHttpError(409, "REPAIR_BUSY", "Another repair is in progress.");
}

function statusFor(ledger, repairId) {
  return ledger.active[repairId]?.status || "proposed";
}

function catalogById(repairId) {
  const repair = REPAIR_CATALOG.find((item) => item.id === repairId);
  if (!repair) throw new RepairHttpError(404, "REPAIR_NOT_FOUND", `Unknown repair: ${repairId}`);
  return repair;
}

function patchPreview(repair) {
  return repair.files
    .map((file) => createUnifiedDiff({ beforeText: file.find, afterText: file.replace, filePath: file.path }))
    .filter((d) => d.changed);
}

export function analyzeRepairs({ workspaceDir, ledgerFile, findings = [] } = {}) {
  const ledger = ledgerFile ? loadLedger(ledgerFile) : defaultLedger();
  const proposals = REPAIR_CATALOG.map((repair) => {
    const status = statusFor(ledger, repair.id);
    const diffs = [];
    const files = [];
    let preconditionMet = true;
    let blockedReason = null;

    for (const item of repair.files) {
      let safe;
      try {
        safe = assertRepairFile(workspaceDir, item.path);
      } catch (error) {
        preconditionMet = false;
        blockedReason = error.message;
        continue;
      }
      files.push(safe.relativePath);
      const current = existsSync(safe.full) ? readFileSync(safe.full, "utf8") : null;
      if (current !== null && current.includes(item.find)) {
        const next = current.replace(item.find, item.replace);
        const d = createUnifiedDiff({ beforeText: current, afterText: next, filePath: safe.relativePath });
        diffs.push(d);
      } else {
        if (status === "proposed") {
          preconditionMet = false;
          blockedReason = current === null ? `Missing file: ${safe.relativePath}` : `Expected source snippet not found in ${safe.relativePath}`;
        }
        const preview = createUnifiedDiff({ beforeText: item.find, afterText: item.replace, filePath: safe.relativePath });
        if (preview.changed && ["verified", "applied", "rolled_back"].includes(status)) diffs.push(preview);
      }
    }

    const matchingFindings = findings.filter((finding) => repair.selectors.some((selector) => findingMatches(finding, selector)));
    return {
      id: repair.id,
      title: repair.title,
      summary: repair.summary,
      risk: repair.risk,
      category: repair.category,
      requiresApproval: true,
      rootCause: repair.rootCause,
      expectedImpact: repair.expectedImpact,
      files,
      status: preconditionMet ? status : status === "proposed" ? "blocked" : status,
      preconditionMet,
      blockedReason,
      diff: diffs.map((d) => d.diff).filter(Boolean).join("\n\n"),
      additions: diffs.reduce((sum, d) => sum + d.added, 0),
      deletions: diffs.reduce((sum, d) => sum + d.removed, 0),
      matchingFindingIds: matchingFindings.map((f) => f.id),
      verificationPlan: {
        testCommand: repair.testCommand,
        lintCommand: repair.lintCommand,
        autoRollbackOnFailure: true,
        backupBeforeApply: true
      }
    };
  });
  return proposals;
}

function checkOutput(result) {
  return {
    ok: Boolean(result?.ok),
    code: result?.code ?? null,
    durationMs: result?.durationMs ?? null,
    output: truncateText(String(result?.output || result?.stdout || result?.stderr || ""), 1600)
  };
}

function restoreBackup(backupDir, workspace) {
  const manifest = readJsonIfExists(join(backupDir, "manifest.json"));
  if (!manifest || !Array.isArray(manifest.files)) return false;
  for (const file of manifest.files) {
    const safe = assertRepairFile(workspace, file.path);
    const backupFile = safeJoin(backupDir, file.path);
    if (!backupFile || !existsSync(backupFile)) continue;
    writeTextAtomic(safe.full, readFileSync(backupFile, "utf8"));
  }
  return true;
}

async function verifyRepair({ workspace, repair, diffs, quickScans = runQuickScans, repoCheck = runRepoCheck }) {
  const tests = checkOutput(await repoCheck(workspace, repair.testCommand));
  const lint = checkOutput(await repoCheck(workspace, repair.lintCommand));
  const scans = [];
  try {
    scans.push(...(await quickScans(workspace)));
  } catch (error) {
    scans.push({ name: "verification_rescan", ok: false, items: [], note: `Re-scan unavailable: ${error.message}` });
  }
  const refreshed = normalizeFindings(scans, { now: nowIso() });
  const remaining = repair.selectors.filter((selector) => refreshed.some((finding) => findingMatches(finding, selector)));
  return {
    at: nowIso(),
    tests,
    lint,
    localRescan: scans.map((s) => ({ name: s.name, ok: s.ok, count: (s.items || []).length, note: s.note })),
    resolvedSelectors: repair.selectors.filter((selector) => !remaining.includes(selector)),
    unresolvedSelectors: remaining,
    diffSummary: { additions: diffs.reduce((s, d) => s + d.added, 0), deletions: diffs.reduce((s, d) => s + d.removed, 0) },
    note: remaining.length
      ? "Target markers still present after the patch; automatic rollback required."
      : "Tests, lint and a fresh local scan completed after the patch."
  };
}

export async function applyRepair({
  workspaceDir,
  repairId,
  approved,
  ledgerFile,
  allowedRoot,
  protectedPaths = [],
  sonarFetcher = null,
  sonarBefore = null,
  quickScans = runQuickScans,
  repoCheck = runRepoCheck
} = {}) {
  if (approved !== true) {
    throw new RepairHttpError(403, "APPROVAL_REQUIRED", "Human approval is required before applying a patch.");
  }
  const repair = catalogById(repairId);
  const workspace = assertWorkspace(workspaceDir, allowedRoot, protectedPaths);
  const repairsDir = dirname(ledgerFile);
  const ledger = loadLedger(ledgerFile);
  const currentStatus = statusFor(ledger, repairId);
  if (["applied", "verified"].includes(currentStatus)) {
    throw new RepairHttpError(409, "ALREADY_APPLIED", `Repair ${repairId} is already applied in this workspace.`);
  }

  const proposal = analyzeRepairs({ workspaceDir, ledgerFile }).find((p) => p.id === repairId);
  if (!proposal?.preconditionMet) {
    throw new RepairHttpError(409, "PRECONDITION_FAILED", proposal?.blockedReason || "Patch preconditions are not met.");
  }

  const release = acquireLock(repairsDir);
  const at = nowIso();
  const backupId = `backup-${repairId}-${Date.now()}`;
  const backupDir = join(repairsDir, "backups", backupId);
  const diffs = patchPreview(repair);
  let backedUp = false;

  try {
    mkdirSync(backupDir, { recursive: true });
    const manifest = { id: backupId, repairId, at, files: [] };
    for (const item of repair.files) {
      const safe = assertRepairFile(workspace, item.path);
      const original = readFileSync(safe.full, "utf8");
      const backupFile = safeJoin(backupDir, safe.relativePath);
      if (!backupFile) throw new RepairHttpError(403, "UNSAFE_PATH", "Backup path is not allowed.");
      mkdirSync(dirname(backupFile), { recursive: true });
      writeTextAtomic(backupFile, original);
      manifest.files.push({ path: safe.relativePath, bytes: Buffer.byteLength(original) });
    }
    writeJsonAtomic(join(backupDir, "manifest.json"), manifest);
    backedUp = true;

    for (const item of repair.files) {
      const safe = assertRepairFile(workspace, item.path);
      const current = readFileSync(safe.full, "utf8");
      if (!current.includes(item.find)) {
        throw new RepairHttpError(409, "PRECONDITION_FAILED", `Source snippet changed in ${safe.relativePath} before apply.`);
      }
      writeTextAtomic(safe.full, current.replace(item.find, item.replace));
    }

    ledger.active[repairId] = {
      repairId,
      status: "applied",
      appliedAt: at,
      backupId,
      files: repair.files.map((f) => f.path),
      diffSummary: { additions: proposal.additions, deletions: proposal.deletions }
    };
    appendHistory(ledger, { repairId, action: "applied", ok: true, backupId });
    saveLedger(ledgerFile, ledger);

    const verification = await verifyRepair({ workspace, repair, diffs, quickScans, repoCheck });
    let sonar = {
      verified: false,
      note: "SonarQube Cloud indexes the GitHub project, not this local demo workspace; local tests and re-scan verify this repair."
    };
    if (typeof sonarFetcher === "function") {
      try {
        const after = await sonarFetcher();
        sonar = {
          verified: Boolean(after?.ok),
          before: sonarBefore ? summarizeForLedger(sonarBefore) : null,
          after: after?.ok ? summarizeForLedger(after) : null,
          comparison: sonarBefore ? compareSonar(sonarBefore, after) : null,
          note: after?.ok
            ? "Live Sonar snapshot re-fetched. Local demo changes are not reflected until pushed and scanned."
            : `Sonar re-fetch failed: ${after?.errors?.[0] || "unknown error"}. No improvement is claimed.`
        };
      } catch (error) {
        sonar = { verified: false, note: `Sonar re-fetch failed: ${error.message}. No improvement is claimed.` };
      }
    }

    const verified = verification.tests.ok && verification.lint.ok && verification.unresolvedSelectors.length === 0;
    if (!verified) {
      if (backedUp) restoreBackup(backupDir, workspace);
      ledger.active[repairId] = {
        ...ledger.active[repairId],
        status: "rolled_back",
        rolledBackAt: nowIso(),
        autoRollback: true,
        reason: verification.unresolvedSelectors.length
          ? `Target markers remained after patch: ${verification.unresolvedSelectors.map((s) => s.textIncludes || s.name || s.type).join(", ")}`
          : verification.tests.ok ? "Lint verification failed" : "Test verification failed",
        verification,
        sonar
      };
      appendHistory(ledger, { repairId, action: "auto_rolled_back", ok: false, reason: ledger.active[repairId].reason });
      saveLedger(ledgerFile, ledger);
      return {
        ok: false,
        status: "rolled_back",
        autoRollback: true,
        repairId,
        reason: ledger.active[repairId].reason,
        diff: proposal.diff,
        verification,
        sonar,
        backupId,
        at,
        durationMs: Date.now() - Date.parse(at)
      };
    }

    ledger.active[repairId] = {
      ...ledger.active[repairId],
      status: "verified",
      verifiedAt: nowIso(),
      verification,
      sonar
    };
    appendHistory(ledger, { repairId, action: "verified", ok: true, backupId });
    saveLedger(ledgerFile, ledger);
    return {
      ok: true,
      status: "verified",
      repairId,
      title: repair.title,
      diff: proposal.diff,
      additions: proposal.additions,
      deletions: proposal.deletions,
      verification,
      sonar,
      backupId,
      restoredByBackup: backupId,
      at,
      verifiedAt: ledger.active[repairId].verifiedAt,
      durationMs: Date.now() - Date.parse(at)
    };
  } catch (error) {
    if (backedUp) {
      try {
        restoreBackup(backupDir, workspace);
      } catch {
        /* best effort rollback */
      }
    }
    try {
      const failedLedger = loadLedger(ledgerFile);
      failedLedger.active[repairId] = {
        repairId,
        status: "failed",
        at: nowIso(),
        error: truncateText(error.message, 300)
      };
      appendHistory(failedLedger, { repairId, action: "failed", ok: false, reason: truncateText(error.message, 300) });
      saveLedger(ledgerFile, failedLedger);
    } catch {
      /* ignore ledger failure on rollback path */
    }
    if (error instanceof RepairHttpError) throw error;
    throw new RepairHttpError(500, "APPLY_FAILED", truncateText(error.message, 300));
  } finally {
    release();
  }
}

function summarizeForLedger(intel) {
  if (!intel) return null;
  return {
    ok: Boolean(intel.ok),
    qualityGate: intel.qualityGate?.status || null,
    bugs: intel.measures?.bugs ?? null,
    vulnerabilities: intel.measures?.vulnerabilities ?? null,
    codeSmells: intel.measures?.codeSmells ?? null,
    duplicatedLinesDensity: intel.measures?.duplicatedLinesDensity ?? null,
    securityHotspots: intel.measures?.securityHotspots ?? null,
    issuesTotal: intel.issuesTotal ?? null,
    fetchedAt: intel.fetchedAt || null
  };
}

export async function rollbackRepair({ workspaceDir, repairId, ledgerFile, allowedRoot, protectedPaths = [], repoCheck = runRepoCheck } = {}) {
  const repair = catalogById(repairId);
  const workspace = assertWorkspace(workspaceDir, allowedRoot, protectedPaths);
  const repairsDir = dirname(ledgerFile);
  const release = acquireLock(repairsDir);
  try {
    const ledger = loadLedger(ledgerFile);
    const entry = ledger.active[repairId];
    if (!entry?.backupId) {
      throw new RepairHttpError(409, "NO_BACKUP", `No backup is available for ${repairId}.`);
    }
    const backupDir = join(repairsDir, "backups", entry.backupId);
    if (!existsSync(backupDir)) {
      throw new RepairHttpError(409, "BACKUP_MISSING", "The backup for this repair is unavailable.");
    }
    const restored = restoreBackup(backupDir, workspace);
    if (!restored) throw new RepairHttpError(500, "RESTORE_FAILED", "Could not restore the backup manifest.");
    const tests = checkOutput(repoCheck(workspace, repair.testCommand));
    ledger.active[repairId] = {
      ...entry,
      status: "rolled_back",
      rolledBackAt: nowIso(),
      restoreTests: tests
    };
    appendHistory(ledger, { repairId, action: "manual_rollback", ok: tests.ok, note: truncateText(tests.output, 200) });
    saveLedger(ledgerFile, ledger);
    return {
      ok: tests.ok,
      status: "rolled_back",
      repairId,
      reason: "Manual rollback requested by operator.",
      restoredFiles: entry.files || [],
      verification: { tests },
      at: nowIso()
    };
  } finally {
    release();
  }
}

export function resetWorkspace({ workspaceDir, ledgerFile, sampleRepoDir, protectedPaths = [] } = {}) {
  const workspace = resolve(workspaceDir);
  for (const protectedPath of protectedPaths) {
    const candidate = resolve(protectedPath);
    if (workspace === candidate || workspace.startsWith(candidate + "\\") || workspace.startsWith(candidate + "/")) {
      throw new RepairHttpError(403, "PROTECTED_WORKSPACE", "The tracked sample repository is protected.");
    }
  }
  const repairsDir = dirname(ledgerFile);
  const release = acquireLock(repairsDir);
  try {
    rmSync(workspace, { recursive: true, force: true });
    mkdirSync(dirname(workspace), { recursive: true });
    cpSync(sampleRepoDir, workspace, { recursive: true, force: true });
    rmSync(join(repairsDir, "backups"), { recursive: true, force: true });
    const ledger = loadLedger(ledgerFile);
    ledger.active = {};
    appendHistory(ledger, { action: "workspace_reset", ok: true, note: "Isolated demo workspace restored from tracked sample-repo fixture." });
    saveLedger(ledgerFile, ledger);
    return { ok: true, at: nowIso(), workspaceLabel: "isolated demo copy of sample-repo" };
  } finally {
    release();
  }
}

export function repairSummary(ledgerFile) {
  const ledger = loadLedger(ledgerFile);
  const active = Object.values(ledger.active);
  return {
    proposed: REPAIR_CATALOG.length - active.filter((e) => ["verified", "applied"].includes(e.status)).length,
    verified: active.filter((e) => e.status === "verified").length,
    applied: active.filter((e) => e.status === "applied").length,
    rolledBack: active.filter((e) => e.status === "rolled_back").length,
    failed: active.filter((e) => e.status === "failed").length,
    history: ledger.history.slice(-40)
  };
}

export { patchPreview };
