import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { analyzeRepairs, applyRepair, repairSummary, resetWorkspace, rollbackRepair } from "../src/repair.mjs";
import { copyDirectory } from "../src/util.mjs";

const PROJECT_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const SAMPLE_REPO = join(PROJECT_ROOT, "sample-repo");
const REPAIR_ID = "repair-add-input-validation";

function setup() {
  const root = mkdtempSync(join(tmpdir(), "night-shift-repair-"));
  const workspaceDir = join(root, "workspace", "sample-repo");
  const ledgerFile = join(root, "state", "repairs", "ledger.json");
  copyDirectory(SAMPLE_REPO, workspaceDir);
  return { root, workspaceDir, ledgerFile };
}

function cleanScans() {
  return [{ name: "todos", ok: true, items: [], note: "Verified clean local re-scan" }];
}

function failingScans() {
  return [
    {
      name: "todos",
      ok: true,
      items: [
        {
          type: "todo",
          tag: "TODO",
          file: "src/index.js",
          line: 2,
          text: "handle non-number inputs",
          severity: "medium"
        }
      ],
      note: "Target marker still present"
    }
  ];
}

function passingCheck() {
  return { ok: true, code: 0, output: "local check passed" };
}

test("repair proposals show real diffs and require preconditions", () => {
  const { root, workspaceDir, ledgerFile } = setup();
  try {
    const proposals = analyzeRepairs({ workspaceDir, ledgerFile });
    const proposal = proposals.find((p) => p.id === REPAIR_ID);
    assert.ok(proposal);
    assert.equal(proposal.preconditionMet, true);
    assert.equal(proposal.requiresApproval, true);
    assert.match(proposal.diff, /--- a\/src\/index\.js/);
    assert.match(proposal.diff, /TypeError/);
    assert.ok(proposal.rootCause.length > 0);
    assert.ok(proposal.expectedImpact.length > 0);
    assert.match(proposal.verificationPlan.testCommand, /npm test/);
    assert.equal(proposal.verificationPlan.autoRollbackOnFailure, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("human approval is mandatory and protected sample repo cannot be patched", async () => {
  const { root, ledgerFile } = setup();
  try {
    await assert.rejects(
      applyRepair({
        workspaceDir: join(root, "workspace", "sample-repo"),
        repairId: REPAIR_ID,
        approved: false,
        ledgerFile,
        allowedRoot: root
      }),
      /approval is required/i
    );

    await assert.rejects(
      applyRepair({
        workspaceDir: SAMPLE_REPO,
        repairId: REPAIR_ID,
        approved: true,
        ledgerFile,
        allowedRoot: PROJECT_ROOT,
        protectedPaths: [SAMPLE_REPO]
      }),
      /protected/i
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("approved repair applies, verifies, and can be rolled back from backup", async () => {
  const { root, workspaceDir, ledgerFile } = setup();
  const sourceFile = join(workspaceDir, "src", "index.js");
  const original = readFileSync(sourceFile, "utf8");
  try {
    const result = await applyRepair({
      workspaceDir,
      repairId: REPAIR_ID,
      approved: true,
      ledgerFile,
      allowedRoot: root,
      protectedPaths: [SAMPLE_REPO],
      quickScans: cleanScans,
      repoCheck: passingCheck
    });

    assert.equal(result.ok, true);
    assert.equal(result.status, "verified");
    assert.ok(result.backupId);
    assert.equal(result.verification.tests.ok, true);
    assert.equal(result.verification.lint.ok, true);
    assert.deepEqual(result.verification.unresolvedSelectors, []);
    const patched = readFileSync(sourceFile, "utf8");
    assert.notEqual(patched, original);
    assert.match(patched, /add expects two finite numbers/);
    const patchedTests = readFileSync(join(workspaceDir, "test.js"), "utf8");
    assert.match(patchedTests, /add rejects non-number inputs/);

    const summary = repairSummary(ledgerFile);
    assert.equal(summary.verified, 1);
    assert.equal(summary.rolledBack, 0);

    const rollback = await rollbackRepair({
      workspaceDir,
      repairId: REPAIR_ID,
      ledgerFile,
      allowedRoot: root,
      protectedPaths: [SAMPLE_REPO],
      repoCheck: passingCheck
    });
    assert.equal(rollback.ok, true);
    assert.equal(readFileSync(sourceFile, "utf8"), original);
    assert.equal(repairSummary(ledgerFile).rolledBack, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("failed verification automatically restores original files and records rollback", async () => {
  const { root, workspaceDir, ledgerFile } = setup();
  const sourceFile = join(workspaceDir, "src", "index.js");
  const original = readFileSync(sourceFile, "utf8");
  try {
    const result = await applyRepair({
      workspaceDir,
      repairId: REPAIR_ID,
      approved: true,
      ledgerFile,
      allowedRoot: root,
      protectedPaths: [SAMPLE_REPO],
      quickScans: failingScans,
      repoCheck: passingCheck
    });

    assert.equal(result.ok, false);
    assert.equal(result.status, "rolled_back");
    assert.equal(result.autoRollback, true);
    assert.equal(result.verification.unresolvedSelectors.length, 1);
    assert.match(result.reason, /non-number/);
    assert.equal(readFileSync(sourceFile, "utf8"), original);

    const summary = repairSummary(ledgerFile);
    assert.equal(summary.verified, 0);
    assert.equal(summary.rolledBack, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("demo reset restores the isolated workspace from the tracked fixture", () => {
  const { root, workspaceDir, ledgerFile } = setup();
  const sourceFile = join(workspaceDir, "src", "index.js");
  try {
    const original = readFileSync(sourceFile, "utf8");
    assert.match(original, /return a \+ b;/);
    writeFileSync(sourceFile, original.replace("return a + b;", "return a + b; // local change"), "utf8");
    assert.match(readFileSync(sourceFile, "utf8"), /local change/);

    const result = resetWorkspace({
      workspaceDir,
      ledgerFile,
      sampleRepoDir: SAMPLE_REPO,
      protectedPaths: [SAMPLE_REPO]
    });
    assert.equal(result.ok, true);
    assert.equal(readFileSync(sourceFile, "utf8"), original);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
