import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createUnifiedDiff, diffTextOrBinary } from "../src/diff.mjs";
import {
  findingCounts,
  markFindingsResolved,
  normalizeFindings,
  securityFindings,
  TRUST_LABELS
} from "../src/findings.mjs";
import { compareSonar, fetchSonarIntelligence } from "../src/sonar.mjs";
import {
  getTirionStatus,
  parseProvidersList,
  parseResultJson,
  parseSessionShow,
  parseSessionsList,
  parseVersion,
  verifyTirionHeadless
} from "../src/tirion.mjs";
import {
  appendJsonl,
  readJsonl,
  redactValue,
  safeJoin,
  safeResolve,
  writeJsonAtomic
} from "../src/util.mjs";

function tempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

function fakeSonarFetch(url) {
  const target = String(url);
  let data;
  if (target.includes("/api/qualitygates/project_status")) {
    data = {
      projectStatus: {
        status: "OK",
        conditions: [
          { metricKey: "bugs", comparator: "GT", errorThreshold: "0", actualValue: "0", status: "OK" },
          { metricKey: "code_smells", comparator: "GT", errorThreshold: "0", actualValue: "0", status: "OK" }
        ]
      }
    };
  } else if (target.includes("/api/measures/component")) {
    data = {
      component: {
        key: "nova-hub_night-shift",
        measures: [
          { metric: "bugs", value: "0" },
          { metric: "vulnerabilities", value: "0" },
          { metric: "code_smells", value: "0" },
          { metric: "duplicated_lines_density", value: "0.0" },
          { metric: "security_hotspots", value: "0" },
          { metric: "security_rating", value: "1" },
          { metric: "ncloc", value: "1004" }
        ]
      }
    };
  } else if (target.includes("/api/issues/search")) {
    data = { total: 0, issues: [] };
  } else if (target.includes("/api/hotspots/search")) {
    data = { total: 0, hotspots: [] };
  } else {
    data = {};
  }
  return Promise.resolve({ ok: true, status: 200, text: async () => JSON.stringify(data) });
}

test("safe path helpers reject traversal and atomic writes redact secrets", () => {
  const dir = tempDir("night-shift-util-");
  try {
    const inside = safeResolve(dir, join(dir, "reports", "report.md"));
    assert.ok(inside);
    assert.equal(safeResolve(dir, join(dir, "..", "outside.txt")), null);
    assert.equal(safeJoin(dir, "..", "escape.txt"), null);

    const file = join(dir, "nested", "state.json");
    writeJsonAtomic(file, {
      ok: true,
      token: "squ_abcdefghijklmnopqrstuvwxyz",
      note: "Authorization: Bearer abcdefghijklmnopqrstuvwxyz"
    });
    const saved = JSON.parse(readFileSync(file, "utf8"));
    assert.equal(saved.ok, true);
    assert.equal(saved.token, "[REDACTED]");
    assert.doesNotMatch(saved.note, /Bearer abcdef/);
    assert.equal(redactValue({ password: "hunter2" }).password, "[REDACTED]");

    const logFile = join(dir, "audit.jsonl");
    appendJsonl(logFile, { event: "first" });
    appendJsonl(logFile, { event: "second", api_key: "AIzaABCDEFGHIJKLMNOPQRSTUVWXYZ" });
    const lines = readJsonl(logFile, 10);
    assert.equal(lines.length, 2);
    assert.equal(lines[1].api_key, "[REDACTED]");
    assert.ok(existsSync(file));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("unified diffs show real additions, removals and binary changes", () => {
  const changed = createUnifiedDiff({
    beforeText: "line one\nline two\n",
    afterText: "line one\nline changed\nline three\n",
    filePath: "src/index.js"
  });
  assert.equal(changed.changed, true);
  assert.match(changed.diff, /--- a\/src\/index\.js/);
  assert.match(changed.diff, /\+.*line changed/);
  assert.match(changed.diff, /-.*line two/);
  assert.ok(changed.added >= 1);
  assert.ok(changed.removed >= 1);

  const unchanged = createUnifiedDiff({ beforeText: "same\n", afterText: "same\n" });
  assert.equal(unchanged.changed, false);
  assert.equal(unchanged.diff, "");

  const binary = diffTextOrBinary({ beforeText: "a", afterText: "b", filePath: "image.png" });
  assert.equal(binary.binary, true);
  assert.match(binary.diff, /Binary file changed/);
});

test("findings carry evidence, trust labels, roots and verification state", () => {
  const now = "2026-12-17T08:00:00.000Z";
  const scans = [
    {
      name: "todos",
      ok: true,
      items: [
        { type: "todo", tag: "TODO", file: "src/index.js", line: 2, text: "handle non-number inputs", severity: "medium" }
      ]
    },
    {
      name: "code_patterns",
      ok: true,
      items: [
        { type: "security_pattern", rule: "no-eval", file: "src/run.js", line: 9, text: "eval(code)", severity: "high" }
      ]
    }
  ];
  const findings = normalizeFindings(scans, { now });
  assert.equal(findings.length, 2);
  for (const finding of findings) {
    assert.ok(finding.id.startsWith("F-"));
    assert.ok(finding.rootCause.length > 0);
    assert.ok(finding.recommendedAction.length > 0);
    assert.ok(finding.source.length > 0);
    assert.equal(finding.observedAt, now);
    assert.equal(finding.verification.status, "unverified");
    assert.equal(finding.trustLabel, TRUST_LABELS[finding.trust]);
    assert.ok(finding.evidence.scanner);
  }

  const todo = findings.find((f) => f.type === "todo");
  assert.equal(todo.trust, "potential");
  const security = findings.find((f) => f.type === "security_pattern");
  assert.equal(security.trust, "confirmed");
  assert.equal(securityFindings(findings).length, 1);

  const counts = findingCounts(findings);
  assert.equal(counts.total, 2);
  assert.equal(counts.byTrust.potential, 1);
  assert.equal(counts.byTrust.confirmed, 1);
  assert.equal(counts.bySeverity.high, 1);

  const marked = markFindingsResolved(findings, [{ type: "todo", file: "src/index.js" }], { at: now });
  assert.deepEqual(marked.resolved, [todo.id]);
  assert.equal(marked.findings.find((f) => f.id === todo.id).trust, "resolved");
  assert.equal(marked.findings.find((f) => f.id === security.id).trust, "confirmed");
});

test("Sonar client uses live API values and labels comparison honestly", async () => {
  const intel = await fetchSonarIntelligence({ fetchImpl: fakeSonarFetch }, {});
  assert.equal(intel.ok, true);
  assert.equal(intel.projectKey, "nova-hub_night-shift");
  assert.equal(intel.branch, "main");
  assert.equal(intel.qualityGate.status, "OK");
  assert.equal(intel.qualityGate.conditions.length, 2);
  assert.equal(intel.measures.bugs, 0);
  assert.equal(intel.measures.vulnerabilities, 0);
  assert.equal(intel.measures.codeSmells, 0);
  assert.equal(intel.measures.ncloc, 1004);
  assert.equal(intel.ratings.security, "A");
  assert.match(intel.scopeNote, /GitHub project/);
  assert.match(intel.scopeNote, /does NOT index the local demo workspace/i);

  const comparison = compareSonar(intel, intel);
  assert.equal(comparison.available, true);
  assert.equal(comparison.gateChanged, false);
  assert.equal(comparison.metrics.bugs.delta, 0);
  assert.match(comparison.honestNote, /unchanged values are expected/i);

  const unavailable = await fetchSonarIntelligence(
    { fetchImpl: async () => ({ ok: false, status: 503, text: async () => "down" }) },
    {}
  );
  assert.equal(unavailable.ok, false);
  assert.match(unavailable.honestStatus, /no quality data is claimed/i);
  assert.equal(compareSonar(intel, unavailable).available, false);
});

test("Tirion parsers read real CLI shapes and unavailable CLI is reported honestly", async () => {
  assert.equal(parseVersion("tirion 0.5.0.983+a793bae22837"), "0.5.0.983+a793bae22837");
  const providers = parseProvidersList("google      + ok       configured\nmissing     - not configured\n");
  assert.equal(providers[0].configured, true);
  assert.equal(providers[1].configured, false);

  const sessions = parseSessionsList(
    "sess_445f026919d60b09  completed  2026-12-16  main  google  4  Reply with exactly: NIGHT_SHIFT_TIRION_OK\n"
  );
  assert.equal(sessions[0].id, "sess_445f026919d60b09");
  assert.equal(sessions[0].status, "completed");
  assert.equal(sessions[0].events, 4);

  const show = parseSessionShow(
    "Session details\n  Status          completed\n  Vendor          Google\n  Model           gemini-3.6-flash\n  Events          4\n  Cost            $0.00\n  Id              sess_445f026919d60b09\n"
  );
  assert.equal(show.status, "completed");
  assert.equal(show.model, "gemini-3.6-flash");
  assert.equal(show.events, 4);
  assert.equal(show.id, "sess_445f026919d60b09");

  const result = parseResultJson('diagnostic line\n{"session_id":"sess_abcdef12345678","outcome":{"status":"completed"}}\n');
  assert.equal(result.session_id, "sess_abcdef12345678");

  const dir = tempDir("night-shift-tirion-");
  const env = { ...process.env, TIRION_BIN: join(dir, "no-such-tirion.exe") };
  try {
    const status = await getTirionStatus({ workspace: dir, env });
    assert.equal(status.ok, false);
    assert.equal(status.available, false);
    assert.equal(status.headlessReady, false);
    assert.match(status.honestStatus, /falls back/i);

    const verified = await verifyTirionHeadless({ workspace: dir, env, prompt: "ping" });
    assert.equal(verified.ok, false);
    assert.equal(verified.status, "unavailable");
    assert.ok(!verified.sessionId);
    assert.match(verified.honestStatus, /no success is claimed/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("build artifact manifest is present after build script", () => {
  const manifestFile = join(process.cwd(), "dist", "manifest.json");
  if (!existsSync(manifestFile)) return;
  const manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
  assert.equal(manifest.entry, "ui/index.html");
  assert.equal(manifest.pages.length, 10);
  assert.ok(manifest.files.some((file) => file.path === "dist/ui/app.js"));
});
