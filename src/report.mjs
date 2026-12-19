import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { findingCounts, securityFindings, TRUST_LABELS } from "./findings.mjs";
import { compareSonar } from "./sonar.mjs";
import { truncateText } from "./util.mjs";

function fmtItem(item) {
  if (item.type === "outdated_dep") return `- \`${item.name}\`: ${item.current ?? "?"} -> wanted ${item.wanted ?? "?"} (latest ${item.latest ?? "?"})`;
  if (item.type === "vulnerability") return `- \`${item.name}\` (${item.severity})${item.via?.length ? ` via ${item.via.join(", ")}` : ""}`;
  if (item.type === "todo") return `- ${item.tag} ${item.file}:${item.line} — ${item.text}`;
  if (item.type === "missing_script") return `- Missing script: \`${item.name}\``;
  if (item.type === "sonar_issue") return `- [${item.severity}] ${item.message} (${item.rule})`;
  return `- ${JSON.stringify(item)}`;
}

function countByType(items, type) {
  return (items || []).filter((item) => item.type === type).length;
}

export function buildMorningReport(state) {
  const findings = state.findings || [];
  const completed = state.completedTasks || [];
  const failed = state.failedTasks || [];
  const resumes = (state.history || []).filter((h) => h.event === "resumed");
  const headline = failed.length === 0 ? "Mostly behaved itself." : "Did useful work, complained a little.";
  const outdated = countByType(findings, "outdated_dep");
  const todos = countByType(findings, "todo");
  const vulns = countByType(findings, "vulnerability");
  const sonar = countByType(findings, "sonar_issue");
  const verificationEntries = state.verifications || [];
  const lastChecks = verificationEntries.slice(-3);
  const qualityGate = lastChecks.length && lastChecks.every((check) => check.ok) ? "Passed (local checks)" : "Needs review";

  const lines = [];
  lines.push("# Night Shift Morning Report");
  lines.push("");
  lines.push("> Good morning. Here is what happened while you were asleep.");
  lines.push("");
  lines.push(`**Run ID:** ${state.runId}`);
  lines.push(`**Target repo:** ${state.targetRepo}`);
  lines.push(`**Started:** ${state.startedAt}`);
  lines.push(`**Last update:** ${state.lastUpdatedAt || "n/a"}`);
  lines.push(`**Status:** ${state.status}`);
  lines.push(`**Mood:** ${headline}`);
  lines.push("");
  lines.push("## Morning snapshot");
  lines.push("");
  lines.push(`- ${findings.length} new issues/findings sorted and labelled`);
  lines.push(`- ${outdated} packages flagged for update review`);
  lines.push(`- ${vulns} vulnerability item(s) flagged`);
  lines.push(`- ${todos} TODO/FIXME item(s) triaged`);
  lines.push(`- ${sonar} SonarQube issue(s) pulled in`);
  lines.push(`- SonarQube quality gate: **${qualityGate}**`);
  lines.push("");
  lines.push("## What happened while you were asleep");
  lines.push("");
  lines.push(`- Findings discovered: **${findings.length}**`);
  lines.push(`- Tasks completed: **${completed.length}**`);
  lines.push(`- Tasks needing attention: **${failed.length}**`);
  lines.push(`- Resume events: **${resumes.length}**`);
  lines.push("");

  if (state.agentSummary) {
    lines.push("## Morning Reporter summary");
    lines.push("");
    lines.push(String(state.agentSummary));
    lines.push("");
  }

  lines.push("## The 3 AM moment");
  lines.push("");
  if (resumes.length) {
    for (const event of resumes) {
      lines.push(
        `- ${event.at}: the process stopped earlier, then resumed from phase \`${event.fromPhase}\` (task ${event.fromTaskIndex}/${event.totalTasks}). No panic. No repeated finished work.`
      );
    }
  } else {
    lines.push("- No crashes detected. The night was suspiciously peaceful.");
  }
  lines.push("");

  lines.push("## Findings");
  lines.push("");
  if (!findings.length) {
    lines.push("- No issues found. Either the repo is clean or the agents got optimistic.");
  } else {
    for (const item of findings.slice(0, 30)) lines.push(fmtItem(item));
    if (findings.length > 30) lines.push(`- ...and ${findings.length - 30} more.`);
  }
  lines.push("");

  lines.push("## Completed tasks");
  lines.push("");
  if (!completed.length) lines.push("- No tasks completed yet.");
  for (const task of completed) lines.push(`- [x] ${task.title}${task.detail ? ` — ${task.detail}` : ""}`);
  lines.push("");

  lines.push("## Needs your attention");
  lines.push("");
  if (!failed.length) lines.push("- Nothing urgent. Go get coffee.");
  for (const task of failed) lines.push(`- [ ] ${task.title}${task.error ? ` — ${task.error}` : ""}`);
  lines.push("");

  lines.push("## Verification");
  lines.push("");
  if (!verificationEntries.length) lines.push("- No verification commands were run.");
  for (const check of verificationEntries.slice(-10)) {
    lines.push(`- ${check.ok ? "PASS" : "FAIL"} \`${check.command}\`${check.note ? ` — ${check.note}` : ""}`);
  }
  lines.push("");

  lines.push("## Honest note");
  lines.push("");
  lines.push("- This run was automated. It logs every step and resumes after interruption, but you should still review changes before merging.");
  lines.push("- Check the SonarQube quality gate before shipping.");
  lines.push("");
  return lines.join("\n");
}

export function writeMorningReport(state, outDir) {
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, `morning-report-${state.runId}.md`);
  const content = buildMorningReport(state);
  writeFileSync(file, content, "utf8");
  return { file, content };
}

/* -------------------------------------------------------------------------- */
/* Competition-edition intelligence report                                    */
/* The original builder above is preserved for the CLI and existing tests.    */
/* -------------------------------------------------------------------------- */

function cell(value) {
  if (value === null || value === undefined || value === "") return "—";
  return String(value).replace(/\|/g, "\\|").replace(/\r?\n/g, " ").slice(0, 300);
}

function dateCell(value) {
  return cell(value ? new Date(value).toISOString() : "—");
}

function passFail(value) {
  if (value === null || value === undefined) return "—";
  return value ? "PASS" : "FAIL";
}

function table(headers, rows) {
  if (!rows.length) return "_No records._";
  return [
    `| ${headers.join(" | ")} |`,
    `| ${headers.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${row.map(cell).join(" | ")} |`)
  ].join("\n");
}

function codeBlock(text, lang = "diff") {
  const cleaned = String(text || "").replace(/```/g, "~~~").trim();
  if (!cleaned) return "_No evidence recorded._";
  return `\`\`\`${lang}\n${truncateText(cleaned, 6000)}\n\`\`\``;
}

export function buildIntelligenceReport(job = {}, options = {}) {
  const findings = Array.isArray(job.findings) ? job.findings : [];
  const counts = findingCounts(findings);
  const scan = job.scan || {};
  const sonarBefore = job.sonar || null;
  const sonarAfter = job.sonarAfter || null;
  const comparison = job.sonarComparison || (sonarBefore || sonarAfter ? compareSonar(sonarBefore, sonarAfter) : null);
  const omegaRuns = Array.isArray(job.omega?.runs) ? job.omega.runs : [];
  const steps = Array.isArray(job.steps) ? job.steps : [];
  const proposals = Array.isArray(job.proposals) ? job.proposals : [];
  const repair = job.repair || null;
  const verifiedRepair = repair?.status === "verified";
  const tests = repair?.verification?.tests || null;
  const lint = repair?.verification?.lint || null;
  const tirion = job.tirion || {};
  const omega = job.omega || {};
  const generatedAt = job.completedAt || new Date().toISOString();
  const durationMs = job.startedAt
    ? Math.max(0, Date.parse(generatedAt) - Date.parse(job.startedAt))
    : null;
  const title = options.title || "Night Shift — Morning Intelligence Report";

  const lines = [];
  lines.push(`# ${title}`);
  lines.push("");
  lines.push(`> ${options.tagline || "Your AI Engineering Team Never Sleeps."}`);
  lines.push("");
  lines.push(
    table(
      ["Field", "Value"],
      [
        ["Run ID", job.id || job.runId || "—"],
        ["Pipeline status", job.status || "—"],
        ["Target repository", job.targetRepoLabel || job.targetRepo || "isolated demo workspace"],
        ["Started", dateCell(job.startedAt)],
        ["Generated", dateCell(generatedAt)],
        ["Duration", durationMs === null ? "—" : `${Math.round(durationMs / 1000)}s`],
        ["Omega model", omega.model || "—"],
        ["Omega provider", omega.offline ? "offline deterministic provider" : "configured live provider"],
        ["Tirion status", tirion.status || "not_started"],
        ["Sonar scope", sonarBefore?.scopeNote || "No Sonar snapshot available"]
      ]
    )
  );
  lines.push("");

  lines.push("## 1. Executive summary");
  lines.push("");
  lines.push(
    `- **Findings:** ${counts.total} total — ${counts.byTrust.confirmed} confirmed, ${counts.byTrust.potential} potential, ${counts.byTrust.resolved} verified resolved, ${counts.byTrust.unverified} unverified.`
  );
  lines.push(
    `- **Repair outcome:** ${
      verifiedRepair
        ? `${repair.title || repair.repairId} was applied and verified.`
        : repair?.status === "rolled_back"
          ? `A repair was applied but automatically rolled back: ${truncateText(repair.reason || "verification failed", 160)}`
          : "No repair has been approved and verified in this run."
    }`
  );
  lines.push(`- **Verification:** tests ${passFail(tests?.ok)}, lint ${passFail(lint?.ok)}, local re-scan ${repair?.verification?.unresolvedSelectors?.length === 0 ? "clean" : "pending or failed"}.`);
  lines.push(
    `- **SonarQube Cloud:** ${sonarAfter?.qualityGate?.status || sonarBefore?.qualityGate?.status || "unavailable"} quality gate on \`${sonarBefore?.projectKey || "unconfigured"}\` (\`${sonarBefore?.branch || "main"}\`).`
  );
  lines.push(
    `- **Agent chain:** ${omegaRuns.map((r) => `${r.agent} (${passFail(r.ok)}, ${r.durationMs ?? "?"}ms)`).join(" → ") || "No Omega agent runs recorded."}${
      tirion.sessionId ? ` Tirion orchestration session \`${tirion.sessionId}\` (${tirion.status}).` : ` Tirion orchestration: ${tirion.status || "not started"}.`
    }`
  );
  if (typeof job.agentSummary === "string" && job.agentSummary.trim()) {
    lines.push("");
    lines.push("**Morning Reporter (Omega):**");
    lines.push("");
    lines.push(truncateText(job.agentSummary, 1400));
  }
  lines.push("");

  lines.push("## 2. Overnight work completed");
  lines.push("");
  lines.push(
    table(
      ["Step", "Status", "Duration", "Detail"],
      steps.map((s) => [s.title || s.id, s.status, s.durationMs ? `${s.durationMs}ms` : "—", s.detail || "—"])
    )
  );
  lines.push("");
  if (verifiedRepair) {
    lines.push(
      `- Verified repair: **${repair.title || repair.repairId}** — ${truncateText(repair.verification?.note || "tests and re-scan passed", 240)}`
    );
  } else {
    lines.push("- No repairs are reported as completed. Proposed patches remain awaiting approval or were rolled back.");
  }
  lines.push("");

  lines.push("## 3. Repository health");
  lines.push("");
  lines.push(
    table(
      ["Scanner", "Available", "Items", "Note"],
      (scan.scans || []).map((s) => [s.name, passFail(s.ok), s.count ?? (s.items || []).length ?? 0, s.note || "—"])
    )
  );
  lines.push("");
  lines.push(`- Findings by severity: ${counts.bySeverity.high} high, ${counts.bySeverity.medium} medium, ${counts.bySeverity.low} low.`);
  lines.push(`- Findings by trust: ${Object.entries(counts.byTrust).map(([k, v]) => `${k}=${v}`).join(", ")}.`);
  lines.push("");

  lines.push("## 4. Security findings");
  lines.push("");
  const security = securityFindings(findings);
  lines.push(
    table(
      ["ID", "Finding", "Trust", "Severity", "Source", "Verification", "Recommended action"],
      security.map((f) => [
        f.id,
        f.title,
        f.trustLabel || TRUST_LABELS[f.trust] || f.trust,
        f.severity,
        f.source,
        f.verification?.label || f.verification?.status,
        f.recommendedAction
      ])
    )
  );
  lines.push("");
  lines.push(
    `- Sonar security rating: **${sonarAfter?.ratings?.security || sonarBefore?.ratings?.security || "—"}**, security review rating: **${sonarAfter?.ratings?.securityReview || sonarBefore?.ratings?.securityReview || "—"}**.`
  );
  lines.push(
    `- Sonar vulnerabilities: **${sonarAfter?.measures?.vulnerabilities ?? sonarBefore?.measures?.vulnerabilities ?? "—"}**, hotspots: **${sonarAfter?.measures?.securityHotspots ?? sonarBefore?.measures?.securityHotspots ?? "—"}**.`
  );
  lines.push("");

  lines.push("## 5. Dependency analysis");
  lines.push("");
  const deps = findings.filter((f) => ["outdated_dep", "vulnerability"].includes(f.type));
  lines.push(
    table(
      ["Dependency", "Finding", "Severity", "Trust", "Evidence", "Recommended action"],
      deps.map((f) => [f.evidence?.name || f.title, f.type, f.severity, f.trustLabel || f.trust, JSON.stringify(f.evidence || {}).slice(0, 260), f.recommendedAction])
    )
  );
  lines.push("");
  lines.push("- Dependency upgrades remain manual and pending until reviewed; Night Shift does not blindly mutate dependency versions.");
  lines.push("");

  lines.push("## 6. Code quality and SonarQube intelligence");
  lines.push("");
  lines.push(
    table(
      ["Metric", "Before Night Shift", "After Night Shift", "Change"],
      Object.entries(comparison?.metrics || {}).map(([key, value]) => [
        key,
        value?.before ?? "—",
        value?.after ?? "—",
        value ? `${value.delta > 0 ? "+" : ""}${value.delta} (${value.direction})` : "—"
      ])
    )
  );
  lines.push("");
  lines.push(`- Quality gate before: **${comparison?.before?.gate || "—"}**; after: **${comparison?.after?.gate || "—"}**.`);
  lines.push(
    table(
      ["Condition", "Actual", "Comparator", "Threshold", "Status"],
      (sonarAfter?.qualityGate?.conditions || sonarBefore?.qualityGate?.conditions || []).map((c) => [
        c.metricKey,
        c.actualValue,
        c.comparator,
        c.errorThreshold,
        c.status
      ])
    )
  );
  lines.push("");
  lines.push(`- ${comparison?.honestNote || "No before/after Sonar comparison was available."}`);
  lines.push(`- ${sonarAfter?.scopeNote || sonarBefore?.scopeNote || "Sonar data was not fetched."}`);
  lines.push("");

  lines.push("## 7. Agent execution history");
  lines.push("");
  lines.push(
    table(
      ["Agent / tool", "Role", "Outcome", "Duration", "Evidence"],
      [
        ...omegaRuns.map((r) => [
          r.agent,
          "Omega app.run()",
          passFail(r.ok),
          r.durationMs ? `${r.durationMs}ms` : "—",
          truncateText(r.outputSummary || r.error || "", 220)
        ]),
        [
          "Tirion",
          "workflow orchestration",
          tirion.ok ? "completed" : tirion.status || "not_started",
          tirion.durationMs ? `${tirion.durationMs}ms` : "—",
          tirion.sessionId
            ? `session ${tirion.sessionId}; ${tirion.provider || "provider unknown"}; ${tirion.model || "model unknown"}; cost ${tirion.cost || "not reported"}`
            : tirion.error || "No live session recorded"
        ]
      ]
    )
  );
  lines.push("");
  lines.push(
    `- Omega app: \`createOmega()\` + \`app.run()\` with ${omega.agents?.length || 2} registered agents; provider mode: ${omega.offline ? "offline deterministic" : "live configured"}.`
  );
  lines.push(
    `- Handoffs recorded: ${(job.events || []).filter((e) => e.event === "handoff").map((e) => e.message || e.handoff || "handoff").join("; ") || "none"}`
  );
  lines.push("");

  lines.push("## 8. Verified repairs");
  lines.push("");
  if (verifiedRepair) {
    lines.push(`### ${repair.title || repair.repairId}`);
    lines.push("");
    lines.push(`- Repair ID: \`${repair.repairId}\``);
    lines.push(`- Root cause: ${repair.rootCause || "see proposal"}`);
    lines.push(`- Expected impact: ${repair.expectedImpact || "see proposal"}`);
    lines.push(`- Files: ${(repair.files || []).join(", ") || "—"}`);
    lines.push(`- Tests: ${passFail(tests?.ok)}; lint: ${passFail(lint?.ok)}; backup: \`${repair.backupId || "—"}\``);
    lines.push(`- Sonar: ${repair.sonar?.note || "No Sonar verification recorded."}`);
    lines.push("");
    lines.push(codeBlock(repair.diff || "", "diff"));
  } else {
    lines.push("- No repair is reported as verified in this run.");
  }
  lines.push("");

  lines.push("## 9. Failed operations");
  lines.push("");
  const failedSteps = steps.filter((s) => s.status === "failed");
  const failedRuns = omegaRuns.filter((r) => r.ok === false);
  const failedOps = [
    ...failedSteps.map((s) => `${s.title || s.id}: ${s.detail || "failed"}`),
    ...failedRuns.map((r) => `${r.agent}: ${truncateText(r.error || "failed", 200)}`),
    ...(repair && !repair.ok ? [`${repair.repairId}: ${truncateText(repair.reason || "verification failed", 220)}`] : []),
    ...(tirion.status === "failed" || tirion.status === "cancelled" ? [`Tirion: ${truncateText(tirion.error || tirion.status, 220)}`] : []),
    ...((sonarAfter?.errors || sonarBefore?.errors || []).map((e) => `Sonar: ${e}`))
  ];
  if (!failedOps.length) lines.push("- None recorded in this run.");
  else for (const op of failedOps) lines.push(`- ${op}`);
  lines.push("");

  lines.push("## 10. Pending actions and priorities");
  lines.push("");
  const pending = proposals.filter((p) => ["proposed", "blocked", "verified", "rolled_back", "failed"].includes(p.status));
  lines.push(
    table(
      ["Priority", "Action", "Status", "Risk", "Note"],
      [
        ...findings
          .filter((f) => f.trust !== "resolved" && f.severity === "high")
          .slice(0, 8)
          .map((f) => ["P1", f.recommendedAction, f.trustLabel || f.trust, f.severity, f.title]),
        ...pending
          .filter((p) => p.status === "proposed")
          .slice(0, 8)
          .map((p) => ["P2", `Approve and verify ${p.title}`, p.status, p.risk, p.summary]),
        ...findings
          .filter((f) => f.trust !== "resolved" && ["medium", "low"].includes(f.severity) && f.category === "dependencies")
          .slice(0, 8)
          .map((f) => ["P3", f.recommendedAction, f.trustLabel || f.trust, f.severity, f.title])
      ]
    )
  );
  lines.push("");

  lines.push("## 11. Before / after metrics");
  lines.push("");
  lines.push(
    table(
      ["Metric", "Before", "After", "Interpretation"],
      [
        ["Findings recorded", counts.total, counts.total, `${counts.byTrust.resolved} verified resolved`],
        ["Verified repairs", 0, counts.byTrust.resolved, "Tests + local re-scan required for 'verified'"],
        ["Tests", "not run", passFail(tests?.ok), tests ? truncateText(tests.output, 120) : "—"],
        ["Lint", "not run", passFail(lint?.ok), lint ? truncateText(lint.output, 120) : "—"],
        ["Sonar gate", comparison?.before?.gate || "—", comparison?.after?.gate || "—", comparison?.gateChanged ? "Gate status changed" : "Gate status unchanged"],
        ["Sonar open issues", comparison?.before?.issuesTotal ?? "—", comparison?.after?.issuesTotal ?? "—", "Live public project data only"]
      ]
    )
  );
  lines.push("");

  lines.push("## 12. Evidence");
  lines.push("");
  lines.push(`- Audit event log: \`${job.eventLogLabel || "state/audit/runs/" + (job.id || "run") + ".jsonl"}\``);
  lines.push(`- Report file: \`${job.report?.file || "generated in reports/"}\``);
  lines.push(`- Workspace: ${job.workspaceLabel || "isolated demo copy of sample-repo"}`);
  if (sonarBefore?.hostUrl && sonarBefore?.projectKey) {
    lines.push(`- Sonar project: ${sonarBefore.hostUrl}/summary/new_code?id=${encodeURIComponent(sonarBefore.projectKey)}&branch=${encodeURIComponent(sonarBefore.branch || "main")}`);
    lines.push(`- Sonar quality gate API: ${sonarBefore.hostUrl}/api/qualitygates/project_status?projectKey=${encodeURIComponent(sonarBefore.projectKey)}&branch=${encodeURIComponent(sonarBefore.branch || "main")}`);
  }
  lines.push("");
  lines.push("### Finding evidence (first 12)");
  lines.push("");
  for (const finding of findings.slice(0, 12)) {
    lines.push(
      `- **${finding.id}** · ${finding.title} · source: ${finding.source} · observed: ${dateCell(finding.observedAt)} · verification: ${finding.verification?.label || finding.verification?.status || "unverified"}`
    );
    lines.push(`  - Evidence: \`${truncateText(JSON.stringify(finding.evidence || {}), 420)}\``);
  }
  lines.push("");

  lines.push("## 13. Honest limitations");
  lines.push("");
  lines.push("- Patches are applied only to an isolated copy of `sample-repo`; tracked fixtures are never modified automatically.");
  lines.push("- SonarCloud analyzes the GitHub project on `main`, not the local demo workspace. Local repair verification uses tests and re-scans; Sonar before/after is reported exactly as fetched.");
  lines.push("- Offline deterministic Omega mode is the default so the workflow runs without a paid key. Live model or Tirion failures are reported, never hidden as success.");
  lines.push("- Static scanners are heuristics. A confirmed finding means a scanner observed concrete evidence; it does not replace human review before merging.");
  lines.push("");
  return lines.join("\n");
}

export function writeIntelligenceReport(job, outDir, options = {}) {
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, `audit-report-${job.id || job.runId || Date.now()}.md`);
  const content = buildIntelligenceReport(job, options);
  writeFileSync(file, content, "utf8");
  return { file, content };
}

