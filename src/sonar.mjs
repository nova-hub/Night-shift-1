import { redactText, truncateText } from "./util.mjs";

export const SONAR_METRICS = [
  "alert_status",
  "bugs",
  "vulnerabilities",
  "code_smells",
  "coverage",
  "duplicated_lines_density",
  "duplicated_blocks",
  "duplicated_lines",
  "security_hotspots",
  "security_hotspots_reviewed",
  "reliability_rating",
  "security_rating",
  "sqale_rating",
  "security_review_rating",
  "ncloc",
  "sqale_index",
  "complexity",
  "cognitive_complexity"
];

export function resolveSonarConfig(options = {}, env = process.env) {
  const hostUrl = String(
    options.hostUrl || env.SONAR_HOST_URL || env.SONARQUBE_URL || "https://sonarcloud.io"
  ).replace(/\/+$/, "");
  const projectKey = String(options.projectKey || env.SONAR_PROJECT_KEY || env.SONARQUBE_PROJECT_KEY || "nova-hub_night-shift");
  const branch = String(options.branch || env.SONAR_BRANCH || env.SONARQUBE_BRANCH || "main");
  const token = options.token || env.SONAR_TOKEN || env.SONARQUBE_TOKEN || null;
  return { hostUrl, projectKey, branch, token: token || null };
}

function authHeaders(token) {
  if (!token) return {};
  const basic = Buffer.from(`${token}:`).toString("base64");
  return { Authorization: `Basic ${basic}` };
}

async function fetchJson(url, { token, timeoutMs = 15000, fetchImpl = globalThis.fetch }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1000, timeoutMs));
  try {
    const response = await fetchImpl(url, {
      headers: { Accept: "application/json", ...authHeaders(token) },
      signal: controller.signal
    });
    const text = await response.text();
    if (!response.ok) {
      return { ok: false, status: response.status, data: null, error: `HTTP ${response.status}` };
    }
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {
      return { ok: false, status: response.status, data: null, error: "Invalid JSON response" };
    }
    return { ok: true, status: response.status, data };
  } catch (error) {
    return {
      ok: false,
      status: null,
      data: null,
      error: error?.name === "AbortError" ? "Request timed out" : redactText(error?.message || "Request failed")
    };
  } finally {
    clearTimeout(timer);
  }
}

function buildUrl(hostUrl, path, params) {
  const url = new URL(`${hostUrl}${path}`);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, String(value));
  }
  return url.toString();
}

function numberOrNull(value) {
  if (value === undefined || value === null || value === "") return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function ratingLabel(value) {
  const num = numberOrNull(value);
  if (num === null) return null;
  return ["A", "B", "C", "D", "E"][Math.max(0, Math.min(4, Math.round(num) - 1))];
}

function shortComponent(component, projectKey) {
  if (!component) return null;
  const prefix = `${projectKey}:`;
  return String(component).startsWith(prefix) ? String(component).slice(prefix.length) : String(component);
}

function mapIssue(issue, projectKey) {
  return {
    key: issue.key || null,
    rule: issue.rule || null,
    type: issue.type || null,
    severity: issue.severity || null,
    status: issue.status || null,
    message: truncateText(issue.message || "", 500),
    component: shortComponent(issue.component || issue.project, projectKey),
    line: issue.line ?? issue.secondaryLocations?.[0]?.line ?? null,
    creationDate: issue.creationDate || null,
    updateDate: issue.updateDate || null,
    debt: issue.debt || null,
    tags: Array.isArray(issue.tags) ? issue.tags.slice(0, 6) : [],
    cleanCodeAttribute: issue.cleanCodeAttribute || null
  };
}

function mapHotspot(hotspot, projectKey) {
  return {
    key: hotspot.key || null,
    message: truncateText(hotspot.message || "", 400),
    component: shortComponent(hotspot.component || hotspot.project, projectKey),
    line: hotspot.line ?? null,
    status: hotspot.status || null,
    priority: hotspot.priority || null,
    ruleKey: hotspot.ruleKey || null,
    securityCategory: hotspot.securityCategory || null,
    vulnerabilityProbability: hotspot.vulnerabilityProbability || null,
    creationDate: hotspot.creationDate || null
  };
}

function measuresMap(component) {
  const out = {};
  for (const measure of component?.measures || []) {
    const key = measure.metric?.replace(/[_-]([a-z])/g, (_, c) => c.toUpperCase()) || measure.metric;
    const numeric = numberOrNull(measure.value);
    out[measure.metric] = numeric;
    if (key) out[key] = numeric;
  }
  return out;
}

export async function fetchSonarIntelligence(options = {}, env = process.env) {
  const config = resolveSonarConfig(options, env);
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const timeoutMs = options.timeoutMs || 15000;
  const fetchedAt = new Date().toISOString();
  const common = { branch: config.branch };

  const [gateResult, measuresResult, issuesResult, hotspotsResult] = await Promise.all([
    fetchJson(
      buildUrl(config.hostUrl, "/api/qualitygates/project_status", {
        projectKey: config.projectKey,
        branch: config.branch
      }),
      { token: config.token, timeoutMs, fetchImpl }
    ),
    fetchJson(
      buildUrl(config.hostUrl, "/api/measures/component", {
        component: config.projectKey,
        branch: config.branch,
        metricKeys: SONAR_METRICS.join(",")
      }),
      { token: config.token, timeoutMs, fetchImpl }
    ),
    fetchJson(
      buildUrl(config.hostUrl, "/api/issues/search", {
        componentKeys: config.projectKey,
        branch: config.branch,
        resolved: "false",
        ps: String(options.issuePageSize || 50)
      }),
      { token: config.token, timeoutMs, fetchImpl }
    ),
    fetchJson(
      buildUrl(config.hostUrl, "/api/hotspots/search", {
        projectKey: config.projectKey,
        branch: config.branch,
        ps: String(options.hotspotPageSize || 30)
      }),
      { token: config.token, timeoutMs, fetchImpl }
    )
  ]);

  const coreOk = gateResult.ok || measuresResult.ok;
  const errors = [];
  if (!gateResult.ok) errors.push(`quality gate: ${gateResult.error}`);
  if (!measuresResult.ok) errors.push(`measures: ${measuresResult.error}`);
  if (!issuesResult.ok) errors.push(`issues: ${issuesResult.error}`);
  if (!hotspotsResult.ok) errors.push(`hotspots: ${hotspotsResult.error}`);

  const projectStatus = gateResult.data?.projectStatus || null;
  const rawMeasures = measuresMap(measuresResult.data?.component);
  const issues = (issuesResult.data?.issues || []).map((i) => mapIssue(i, config.projectKey));
  const hotspots = (hotspotsResult.data?.hotspots || []).map((h) => mapHotspot(h, config.projectKey));

  return {
    ok: Boolean(coreOk),
    source: config.hostUrl.includes("sonarcloud.io") ? "SonarCloud public API (live fetch)" : "SonarQube API (live fetch)",
    authenticated: Boolean(config.token),
    hostUrl: config.hostUrl,
    projectKey: config.projectKey,
    branch: config.branch,
    fetchedAt,
    qualityGate: projectStatus
      ? {
          status: projectStatus.status || null,
          conditions: (projectStatus.conditions || []).map((c) => ({
            metricKey: c.metricKey,
            comparator: c.comparator,
            errorThreshold: c.errorThreshold,
            actualValue: c.actualValue,
            status: c.status
          }))
        }
      : { status: null, conditions: [] },
    measures: {
      bugs: rawMeasures.bugs ?? null,
      vulnerabilities: rawMeasures.vulnerabilities ?? null,
      codeSmells: rawMeasures.code_smells ?? rawMeasures.codeSmells ?? null,
      coverage: rawMeasures.coverage ?? null,
      duplicatedLinesDensity: rawMeasures.duplicated_lines_density ?? rawMeasures.duplicatedLinesDensity ?? null,
      duplicatedBlocks: rawMeasures.duplicated_blocks ?? rawMeasures.duplicatedBlocks ?? null,
      duplicatedLines: rawMeasures.duplicated_lines ?? rawMeasures.duplicatedLines ?? null,
      securityHotspots: rawMeasures.security_hotspots ?? rawMeasures.securityHotspots ?? null,
      securityHotspotsReviewed: rawMeasures.security_hotspots_reviewed ?? rawMeasures.securityHotspotsReviewed ?? null,
      reliabilityRating: rawMeasures.reliability_rating ?? rawMeasures.reliabilityRating ?? null,
      securityRating: rawMeasures.security_rating ?? rawMeasures.securityRating ?? null,
      maintainabilityRating: rawMeasures.sqale_rating ?? rawMeasures.sqaleRating ?? null,
      securityReviewRating: rawMeasures.security_review_rating ?? rawMeasures.securityReviewRating ?? null,
      ncloc: rawMeasures.ncloc ?? null,
      technicalDebtMinutes: rawMeasures.sqale_index ?? rawMeasures.technicalDebtMinutes ?? null,
      complexity: rawMeasures.complexity ?? null,
      cognitiveComplexity: rawMeasures.cognitive_complexity ?? rawMeasures.cognitiveComplexity ?? null,
      alertStatus: rawMeasures.alert_status ?? rawMeasures.alertStatus ?? null
    },
    ratings: {
      reliability: ratingLabel(rawMeasures.reliability_rating),
      security: ratingLabel(rawMeasures.security_rating),
      maintainability: ratingLabel(rawMeasures.sqale_rating),
      securityReview: ratingLabel(rawMeasures.security_review_rating)
    },
    issues,
    issuesTotal: numberOrNull(issuesResult.data?.total) ?? issues.length,
    issuesAvailable: issuesResult.ok,
    hotspots,
    hotspotsTotal: numberOrNull(hotspotsResult.data?.total) ?? hotspots.length,
    hotspotsAvailable: hotspotsResult.ok,
    errors: errors.slice(0, 6),
    honestStatus: coreOk
      ? "Live SonarQube/SonarCloud data fetched from the public project API."
      : "SonarQube API unavailable; no quality data is claimed.",
    scopeNote: `SonarCloud indexes the GitHub project ${config.projectKey} on branch '${config.branch}'. It does NOT index the local demo workspace; local repairs are verified with tests and re-scans until pushed and scanned.`
  };
}

export function summarizeSonar(intel) {
  if (!intel?.ok) {
    return {
      available: false,
      gate: null,
      bugs: null,
      vulnerabilities: null,
      codeSmells: null,
      duplication: null,
      hotspots: null,
      issuesTotal: null,
      ratings: null,
      fetchedAt: intel?.fetchedAt || null,
      note: intel?.honestStatus || "No Sonar data available"
    };
  }
  const m = intel.measures || {};
  return {
    available: true,
    gate: intel.qualityGate?.status || null,
    bugs: m.bugs,
    vulnerabilities: m.vulnerabilities,
    codeSmells: m.codeSmells,
    duplication: m.duplicatedLinesDensity,
    hotspots: m.securityHotspots,
    issuesTotal: intel.issuesTotal,
    ratings: intel.ratings || {},
    ncloc: m.ncloc,
    fetchedAt: intel.fetchedAt,
    note: intel.honestStatus
  };
}

function delta(before, after) {
  if (before === null || before === undefined || after === null || after === undefined) return null;
  const diff = Number(after) - Number(before);
  return {
    before: Number(before),
    after: Number(after),
    delta: diff,
    direction: diff < 0 ? "down" : diff > 0 ? "up" : "same"
  };
}

export function compareSonar(before, after) {
  const b = summarizeSonar(before);
  const a = summarizeSonar(after);
  const metrics = {};
  for (const key of ["bugs", "vulnerabilities", "codeSmells", "duplication", "hotspots", "issuesTotal"]) {
    metrics[key] = delta(b[key], a[key]);
  }
  return {
    available: b.available && a.available,
    before: b,
    after: a,
    metrics,
    gateChanged: b.gate !== a.gate,
    honestNote:
      b.available && a.available
        ? "Both snapshots came from the live Sonar API. Because the local demo workspace is not indexed by SonarCloud, unchanged values are expected until changes are pushed and scanned."
        : "A complete before/after comparison is unavailable because at least one Sonar API fetch failed."
  };
}
