import { hashShort, redactValue, truncateText } from "./util.mjs";

const SOURCE_NAMES = {
  outdated_deps: "npm outdated",
  npm_audit: "npm audit",
  todos: "repository static scan (TODO/FIXME)",
  missing_scripts: "package.json manifest scan",
  missing_tests: "static test-reference scan",
  code_patterns: "static code pattern scan",
  sonarqube: "SonarQube API"
};

export const TRUST_LABELS = {
  confirmed: "Confirmed finding",
  potential: "Potential finding",
  resolved: "Resolved finding",
  unverified: "Unverified finding"
};

function normalizeSeverity(value, type) {
  const raw = String(value || "").toLowerCase();
  if (["blocker", "critical", "high"].includes(raw)) return "high";
  if (["major", "medium", "moderate"].includes(raw)) return "medium";
  if (["minor", "low", "info", "low"].includes(raw)) return "low";
  if (type === "vulnerability") return "medium";
  if (type === "outdated_dep" || type === "missing_script") return "low";
  return "medium";
}

function describe(item, type) {
  if (type === "vulnerability") return `Vulnerability in ${item.name || "dependency"}`;
  if (type === "outdated_dep") return `Outdated dependency ${item.name || "package"}`;
  if (type === "todo") return `${item.tag || "TODO"} in ${item.file || "file"}${item.line ? `:${item.line}` : ""}`;
  if (type === "missing_script") return `Missing "${item.name}" script`;
  if (type === "missing_tests") return item.name === "test suite" ? "No test suite discovered" : `Untested export ${item.name}`;
  if (type === "sonar_issue") return truncateText(item.message || item.rule || "Sonar issue", 140);
  if (type === "security_pattern") return `${item.rule || "security pattern"} in ${item.file || "file"}${item.line ? `:${item.line}` : ""}`;
  if (type === "code_smell") return `${item.rule || "code smell"} in ${item.file || "file"}${item.line ? `:${item.line}` : ""}`;
  return type.replace(/_/g, " ");
}

function rootCause(item, type) {
  if (type === "vulnerability") {
    const via = Array.isArray(item.via) && item.via.length ? ` via ${item.via.join(", ")}` : "";
    return `npm audit reports a ${item.severity || "unknown"}-severity advisory for ${item.name || "a dependency"}${via}. The affected version range declared in the dependency graph is the direct cause.`;
  }
  if (type === "outdated_dep") {
    return `${item.name || "Dependency"} resolves to ${item.current ?? "unknown"}; the registry reports wanted ${item.wanted ?? "unknown"} and latest ${item.latest ?? "unknown"}. The manifest range or pin is behind the published version.`;
  }
  if (type === "todo") {
    return `${item.tag || "TODO"} marker at ${item.file || "unknown"}${item.line ? `:${item.line}` : ""} is a tracked unfinished engineering task: ${item.text || "no description"}.`;
  }
  if (type === "missing_script") {
    return `package.json does not declare a "${item.name}" script, so the corresponding check cannot be invoked with a standard npm command.`;
  }
  if (type === "missing_tests") {
    if (item.name === "test suite") return "No files matching the test-file patterns were found in the static repository scan.";
    return `The exported symbol "${item.name}" in ${item.file || "unknown"} is not referenced in any discovered test file (static reference check, no runtime coverage claim).`;
  }
  if (type === "sonar_issue") {
    return `SonarQube reports ${item.rule || "an issue"}${item.line ? ` at ${item.component || "component"}:${item.line}` : ""}: ${truncateText(item.message || "no message", 200)}`;
  }
  if (type === "security_pattern") {
    return `Static scan matched the ${item.rule || "security"} pattern in ${item.file || "file"}:${item.line || "?"}: ${truncateText(item.text || "", 140)}`;
  }
  if (type === "code_smell") {
    return `Static scan matched the ${item.rule || "maintainability"} pattern in ${item.file || "file"}:${item.line || "?"}: ${truncateText(item.text || "", 140)}`;
  }
  return "Finding was produced by a repository scan; inspect the raw evidence below.";
}

function recommendedAction(item, type) {
  if (type === "vulnerability") return "Review the npm audit advisory, upgrade to a patched version, then re-run tests and npm audit before merging.";
  if (type === "outdated_dep") return "Review the release notes and update the declared range deliberately; verify with tests and lint rather than blind npm audit fix.";
  if (type === "todo") return "Triage the marker, implement or schedule the work, and remove the marker only after verification.";
  if (type === "missing_script") return `Add a "${item.name}" script to package.json and confirm it runs locally and in CI.`;
  if (type === "missing_tests") return item.name === "test suite" ? "Add a real test suite and wire it to npm test." : `Add a focused test that exercises ${item.name}.`;
  if (type === "sonar_issue") return "Open the issue in SonarQube, confirm the rule context, remediate on a branch, then let the Sonar scan verify the fix.";
  if (type === "security_pattern") return "Review the matched pattern manually and replace unsafe dynamic execution with a constrained implementation.";
  if (type === "code_smell") return "Apply the safe deterministic repair when available; otherwise refactor manually and re-run checks.";
  return "Review the raw evidence and decide an action explicitly.";
}

function baseFinding(type, item, { source, now, expectedTrust, category }) {
  const keyParts = [type, source, item.name || item.rule || item.key || "", item.file || item.component || "", item.line || "", item.text || item.message || ""];
  const trust = expectedTrust || (["todo", "missing_tests"].includes(type) ? "potential" : "confirmed");
  const verification =
    trust === "confirmed"
      ? { status: "unverified", label: "Scanner-confirmed; local verification pending", checkedAt: null, note: null }
      : { status: "unverified", label: "Unverified finding", checkedAt: null, note: null };
  return {
    id: `F-${hashShort(keyParts.join("|"))}`,
    type,
    title: describe(item, type),
    category: category || (["vulnerability", "security_pattern"].includes(type) || (type === "sonar_issue" && ["VULNERABILITY", "SECURITY_HOTSPOT"].includes(item.issueType)) ? "security" : "maintainability"),
    severity: normalizeSeverity(item.severity, type),
    trust,
    trustLabel: TRUST_LABELS[trust],
    source,
    observedAt: item.creationDate || item.observedAt || now,
    evidence: redactValue({ ...item, scanner: source }),
    rootCause: rootCause(item, type),
    recommendedAction: recommendedAction(item, type),
    verification,
    file: item.file || (item.component ? String(item.component).split(":").pop() : null) || null,
    line: item.line ?? null
  };
}

export function normalizeFindings(scans = [], options = {}) {
  const now = options.now || new Date().toISOString();
  const out = [];
  const seen = new Set();

  const push = (finding) => {
    if (seen.has(finding.id)) return;
    seen.add(finding.id);
    out.push(finding);
  };

  for (const scan of scans) {
    const source = SOURCE_NAMES[scan.name] || scan.name || "repository scan";
    for (const item of scan.items || []) {
      push(baseFinding(item.type || "generic", item, { source, now }));
    }
  }

  const sonar = options.sonar;
  if (sonar?.ok) {
    for (const issue of sonar.issues || []) {
      const type = "sonar_issue";
      push(
        baseFinding(
          type,
          { ...issue, issueType: issue.type || "CODE_SMELL" },
          {
            source: "SonarQube Cloud issues API",
            now,
            expectedTrust: issue.type === "SECURITY_HOTSPOT" ? "potential" : "confirmed",
            category: issue.type === "VULNERABILITY" || issue.type === "SECURITY_HOTSPOT" ? "security" : issue.type === "BUG" ? "reliability" : "maintainability"
          }
        )
      );
    }
    if (sonar.hotspotsAvailable) {
      for (const hotspot of sonar.hotspots || []) {
        push(
          baseFinding(
            "sonar_issue",
            { ...hotspot, rule: hotspot.ruleKey, message: hotspot.message, issueType: "SECURITY_HOTSPOT" },
            { source: "SonarQube Cloud hotspots API", now, expectedTrust: "potential", category: "security" }
          )
        );
      }
    }
  }

  return out.slice(0, options.limit || 80);
}

export function findingMatches(finding, selector = {}) {
  if (selector.type && finding.type !== selector.type) return false;
  if (selector.file && finding.file !== selector.file) return false;
  if (selector.name && finding.evidence?.name !== selector.name) return false;
  if (selector.tag && finding.evidence?.tag !== selector.tag) return false;
  if (selector.rule && finding.evidence?.rule !== selector.rule) return false;
  const haystack = `${finding.title} ${finding.evidence?.text || ""} ${finding.evidence?.message || ""} ${finding.rootCause}`.toLowerCase();
  if (selector.textIncludes && !haystack.includes(String(selector.textIncludes).toLowerCase())) return false;
  return true;
}

export function markFindingsResolved(findings = [], selectors = [], verification = {}) {
  const resolved = [];
  const updated = findings.map((finding) => {
    if (!selectors.some((selector) => findingMatches(finding, selector))) return finding;
    resolved.push(finding.id);
    return {
      ...finding,
      trust: "resolved",
      trustLabel: TRUST_LABELS.resolved,
      verification: {
        status: verification.status || "verified_resolved",
        label: "Verified resolved (tests + local re-scan)",
        checkedAt: verification.at || new Date().toISOString(),
        note: verification.note || "Patch applied to the isolated demo workspace; tests and local re-scan confirmed the marker/export issue is gone.",
        by: verification.by || "target repo tests + local re-scan"
      }
    };
  });
  return { findings: updated, resolved };
}

export function findingCounts(findings = []) {
  const byTrust = { confirmed: 0, potential: 0, resolved: 0, unverified: 0 };
  const bySeverity = { high: 0, medium: 0, low: 0 };
  const byCategory = { security: 0, reliability: 0, maintainability: 0, dependencies: 0, testing: 0 };
  for (const finding of findings) {
    if (byTrust[finding.trust] !== undefined) byTrust[finding.trust]++;
    if (bySeverity[finding.severity] !== undefined) bySeverity[finding.severity]++;
    if (byCategory[finding.category] !== undefined) byCategory[finding.category]++;
  }
  return {
    total: findings.length,
    byTrust,
    bySeverity,
    byCategory,
    security: findings.filter((f) => f.category === "security").length,
    dependencies: findings.filter((f) => f.type === "outdated_dep" || f.type === "vulnerability").length,
    testing: findings.filter((f) => f.type === "missing_tests").length
  };
}

export function securityFindings(findings = []) {
  return findings.filter((finding) => {
    if (finding.category === "security") return true;
    return ["vulnerability", "security_pattern"].includes(finding.type);
  });
}

export { TRUST_LABELS as default };
