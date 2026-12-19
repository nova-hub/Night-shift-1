/* NIGHT SHIFT — Final Competition Edition UI
 * Every value shown here comes from the local API. Missing data is shown as —.
 */

const ROUTES = [
  { id: "command", label: "Command Center", icon: "⌁", title: "Command Center", eyebrow: "Live control surface", subtitle: "Real run state, findings, pipeline progress, and honest verification status." },
  { id: "integrations", label: "Integration Observatory", icon: "⇄", title: "Integration Observatory", eyebrow: "Tirion · Omega · SonarQube", subtitle: "Real CLI status, real agent runtime, and live public Sonar data — no fabricated success." },
  { id: "agents", label: "Agent Control Room", icon: "◈", title: "Agent Control Room", eyebrow: "Omega app.run()", subtitle: "Night Auditor and Morning Reporter execution history with structured inputs and outputs." },
  { id: "repository", label: "Repository Intelligence", icon: "▤", title: "Repository Intelligence", eyebrow: "Isolated demo workspace", subtitle: "Static and registry-backed scans with evidence, trust labels, and recommended actions." },
  { id: "security", label: "Security Center", icon: "◇", title: "Security Center", eyebrow: "Findings with evidence", subtitle: "Security findings and Sonar ratings, labeled by trust and verification status." },
  { id: "repairs", label: "Repair Approval Center", icon: "✎", title: "Repair Approval Center", eyebrow: "Human approval gate", subtitle: "Review real diffs, root causes, and expected impact before any patch is applied." },
  { id: "recovery", label: "Checkpoint & Recovery Lab", icon: "⟳", title: "Checkpoint & Recovery Lab", eyebrow: "Pull the plug. Resume.", subtitle: "Interrupted run, saved checkpoint, resumed tasks, duplicate check, and recovery verification." },
  { id: "replay", label: "Shift Replay", icon: "▷", title: "Shift Replay", eyebrow: "Timeline from JSONL", subtitle: "Replay audit events, overnight logs, and recovery steps from real local records." },
  { id: "report", label: "Morning Intelligence Report", icon: "☀", title: "Morning Intelligence Report", eyebrow: "Evidence-led summary", subtitle: "Executive summary, verified repairs, Sonar scope, failed operations, and evidence links." },
  { id: "demo", label: "Competition Demo Mode", icon: "★", title: "Competition Demo Mode", eyebrow: "Under three minutes", subtitle: "A repeatable judge script that follows the real pipeline without pretending results." }
];

const state = {
  route: "command",
  data: {},
  loading: false,
  loadToken: 0,
  repoFilter: { severity: "all", trust: "all" },
  securityFilter: { trust: "all" },
  replayFilter: "all",
  replayIndex: null,
  replayTimer: null
};

const $ = (id) => document.getElementById(id);
const root = () => $("page-root");

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function valueOrDash(value) {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "object") return escapeHtml(JSON.stringify(value));
  return escapeHtml(value);
}

function fmtTime(iso, { seconds = false } = {}) {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return escapeHtml(iso);
  return escapeHtml(date.toLocaleString(undefined, seconds ? { hour12: false } : { hour: "2-digit", minute: "2-digit", month: "short", day: "numeric" }));
}

function duration(start, end) {
  if (!start) return "—";
  const a = new Date(start).getTime();
  const b = end ? new Date(end).getTime() : Date.now();
  if (!Number.isFinite(a) || !Number.isFinite(b)) return "—";
  const ms = Math.max(0, b - a);
  if (ms < 1000) return `${ms}ms`;
  const secs = Math.round(ms / 1000);
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ${secs % 60}s`;
  return `${Math.floor(mins / 60)}h ${mins % 60}m`;
}

function statusClass(status) {
  const s = String(status || "").toLowerCase();
  if (["ok", "completed", "verified", "done", "available", "pass", "confirmed", "resolved", "success"].includes(s)) return "ok";
  if (["running", "awaiting_approval", "awaiting", "potential", "warn", "partial", "fallback", "unverified", "not_checked"].includes(s)) return "warn";
  if (["failed", "error", "rolled_back", "high", "cancelled", "unavailable", "verification_failed"].includes(s)) return "error";
  return "info";
}

function badge(status, label) {
  const cls = statusClass(status);
  return `<span class="badge ${cls}">${escapeHtml(label ?? status ?? "unknown")}</span>`;
}

function trustBadge(finding) {
  return badge(finding.trust, finding.trustLabel || finding.trust || "unverified");
}

function severityBadge(severity) {
  const s = String(severity || "unknown").toLowerCase();
  return `<span class="badge ${["high", "critical"].includes(s) ? "error" : s === "medium" ? "warn" : "info"}">${escapeHtml(s)}</span>`;
}

function card({ title, sub = "", actions = "", body = "", className = "" }) {
  return `<article class="card ${className}">
    ${title ? `<div class="card-head"><div><h2 class="card-title">${escapeHtml(title)}</h2>${sub ? `<p class="card-sub">${sub}</p>` : ""}</div>${actions ? `<div class="card-actions">${actions}</div>` : ""}</div>` : ""}
    ${body}
  </article>`;
}

function stat({ label, value, note = "", icon = "", badgeHtml = "" }) {
  return `<article class="card stat">
    ${icon ? `<span class="stat-icon">${escapeHtml(icon)}</span>` : ""}
    <span class="stat-label">${escapeHtml(label)}</span>
    <span class="stat-value">${value}</span>
    ${badgeHtml || ""}
    <span class="stat-note">${note}</span>
  </article>`;
}

function table(headers, rows, { emptyMessage = "No records available." } = {}) {
  if (!rows.length) return `<div class="empty">${escapeHtml(emptyMessage)}</div>`;
  return `<div class="table-wrap"><table><thead><tr>${headers.map((h) => `<th>${escapeHtml(h)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
}

function kv(entries) {
  return `<dl class="kv">${entries.map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd>${v}</dd>`).join("")}</dl>`;
}

function alert(message, type = "") {
  return `<div class="alert ${type}">${message}</div>`;
}

function empty(message) {
  return `<div class="empty">${escapeHtml(message)}</div>`;
}

function bar(label, count, max, tone = "") {
  const pct = max > 0 ? Math.max(0, Math.min(100, Math.round((count / max) * 100))) : 0;
  return `<div class="bar-row"><span class="bar-label">${escapeHtml(label)}</span><span class="bar-track"><span class="bar-fill ${tone}" style="width:${pct}%"></span></span><span class="bar-value">${escapeHtml(count)}</span></div>`;
}

function statusTimeline(steps) {
  if (!steps?.length) return empty("No pipeline steps have been recorded for this audit.");
  return `<div class="timeline">${steps.map((step, i) => {
    const cls = statusClass(step.status);
    const symbol = step.status === "done" ? "✓" : step.status === "failed" ? "!" : step.status === "running" ? "•" : String(i + 1);
    return `<div class="timeline-item">
      <span class="timeline-dot ${cls}">${symbol}</span>
      <div class="timeline-body">
        <div class="timeline-title">${escapeHtml(step.title || step.id)} ${badge(step.status)}</div>
        ${step.detail ? `<div class="timeline-detail">${escapeHtml(step.detail)}</div>` : ""}
        <div class="timeline-time">${step.durationMs ? `${step.durationMs}ms · ` : ""}${fmtTime(step.startedAt)}${step.completedAt ? ` → ${fmtTime(step.completedAt)}` : ""}</div>
      </div>
    </div>`;
  }).join("")}</div>`;
}

function coloredDiff(diff) {
  if (!diff) return empty("No diff was generated for this proposal.");
  const lines = String(diff).split(/\r?\n/).map((line) => {
    const cls = line.startsWith("+") && !line.startsWith("+++") ? "diff-add" : line.startsWith("-") && !line.startsWith("---") ? "diff-del" : "";
    return `<span class="${cls}">${escapeHtml(line)}</span>`;
  });
  return `<pre>${lines.join("\n")}</pre>`;
}

function safeAttr(value) {
  return escapeHtml(value).replaceAll("\n", " ");
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { Accept: "application/json", ...(options.body ? { "Content-Type": "application/json" } : {}), ...(options.headers || {}) }
  });
  const text = await response.text();
  let data;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text.slice(0, 300) };
  }
  if (!response.ok) {
    throw new Error(data?.error || data?.raw || `Request failed (${response.status})`);
  }
  return data;
}

function post(path, body = {}) {
  return api(path, { method: "POST", body: JSON.stringify(body) });
}

function toast(message, type = "") {
  const node = document.createElement("div");
  node.className = `toast ${type}`;
  node.innerHTML = message;
  $("toast-stack").appendChild(node);
  setTimeout(() => node.remove(), 6000);
}

function openModal(html) {
  const modalRoot = $("modal-root");
  modalRoot.hidden = false;
  modalRoot.innerHTML = `<div class="modal" role="dialog" aria-modal="true">${html}</div>`;
}

function closeModal() {
  const modalRoot = $("modal-root");
  modalRoot.hidden = true;
  modalRoot.innerHTML = "";
}

function parseHash() {
  const aliases = { integration: "integrations", repair: "repairs", agent: "agents", reports: "report" };
  const raw = String(location.hash || "").replace(/^#\/?/, "").split("?")[0];
  const id = aliases[raw] || raw;
  return ROUTES.some((r) => r.id === id) ? id : "command";
}

function renderNav() {
  const items = ROUTES.map((route, i) => `
    <button class="nav-item ${state.route === route.id ? "active" : ""}" type="button" data-route="${route.id}" title="${escapeHtml(route.label)}">
      <span class="nav-icon">${route.icon}</span><span>${escapeHtml(route.label)}</span><span class="nav-index">${String(i + 1).padStart(2, "0")}</span>
    </button>`).join("");
  $("nav").innerHTML = `<div class="nav-section">Operations</div>${items.slice(0, 5)}<div class="nav-section">Assurance & proof</div>${items.slice(5)}`;
  $("mobile-nav").innerHTML = ROUTES.map((route) => `<button class="nav-item ${state.route === route.id ? "active" : ""}" type="button" data-route="${route.id}"><span class="nav-icon">${route.icon}</span><span>${escapeHtml(route.label)}</span></button>`).join("");
}

function setRoute(id, pushHash = true) {
  const route = ROUTES.find((r) => r.id === id) || ROUTES[0];
  if (state.replayTimer) {
    clearInterval(state.replayTimer);
    state.replayTimer = null;
  }
  state.route = route.id;
  state.replayIndex = null;
  if (pushHash && location.hash !== `#/${route.id}`) location.hash = `#/${route.id}`;
  $("page-eyebrow").textContent = route.eyebrow;
  $("page-title").textContent = route.title;
  $("page-subtitle").textContent = route.subtitle;
  renderNav();
  loadPage(true);
  window.scrollTo({ top: 0, behavior: "instant" in window ? "instant" : "auto" });
}

function showLoading() {
  root().innerHTML = `<div class="loading-card"><span class="spinner"></span> Loading real project data…</div>`;
}

function showError(error) {
  root().innerHTML = card({
    title: "Could not load this page",
    sub: "The UI only shows data that the local API actually returned.",
    body: alert(`<strong>Request failed:</strong> ${escapeHtml(error.message)}`, "error")
  });
}

async function loadPage(force = false) {
  const token = ++state.loadToken;
  if (force || !state.data[state.route]) showLoading();
  try {
    const loaders = {
      command: loadCommand,
      integrations: loadIntegrations,
      agents: loadAgents,
      repository: loadRepository,
      security: loadSecurity,
      repairs: loadRepairs,
      recovery: loadRecovery,
      replay: loadReplay,
      report: loadReport,
      demo: loadDemo
    };
    await loaders[state.route]();
    if (token !== state.loadToken) return;
    const renderers = {
      command: renderCommand,
      integrations: renderIntegrations,
      agents: renderAgents,
      repository: renderRepository,
      security: renderSecurity,
      repairs: renderRepairs,
      recovery: renderRecovery,
      replay: renderReplay,
      report: renderReport,
      demo: renderDemo
    };
    destroyViz();
    renderers[state.route]();
    $("source-badge").textContent = state.route === "command" || state.route === "demo" ? "Live local + labeled demo" : "Live local data";
    // Mount signature visuals after DOM is ready.
    if (state.route === 'command') {
      const ov = state.data.command?.overview || {};
      const counts = ov.findings || {};
      mountHeroViz({ findings: counts.total || 0, status: ov.run?.status || 'idle' });
    }
    if (state.route === 'security') {
      const sec = state.data.security?.security || {};
      const by = sec.counts?.bySeverity || {};
      mountThreatViz({ total: sec.counts?.total || 20, critical: by.critical || 0, high: by.high || 0 });
    }
  } catch (error) {
    if (token === state.loadToken) showError(error);
  }
}

async function loadCommand() {
  const [overview, live] = await Promise.all([api("/api/overview"), api("/api/live")]);
  state.data.command = { overview, live };
}

async function loadIntegrations() {
  state.data.integrations = await api("/api/integrations?refresh=1");
}

async function loadAgents() {
  state.data.agents = await api("/api/agents");
}

async function loadRepository() {
  state.data.repository = await api("/api/repository");
}

async function loadSecurity() {
  const [security, integrations] = await Promise.all([api("/api/security"), api("/api/integrations")]);
  state.data.security = { security, integrations };
}

async function loadRepairs() {
  state.data.repairs = await api("/api/repairs");
}

async function loadRecovery() {
  const [status, history] = await Promise.all([api("/api/recovery/status"), api("/api/recovery/history")]);
  state.data.recovery = { status: status.job, history: history.history };
}

async function loadReplay() {
  state.data.replay = await api("/api/replay");
}

async function loadReport() {
  const [report, overview, live, repairs, findings, sonar, auditStatus, replay] = await Promise.all([
    api("/api/report").catch(() => ({ ok: false })),
    api("/api/overview").catch(() => ({ ok: false })),
    api("/api/live").catch(() => ({ ok: false })),
    api("/api/repairs").catch(() => ({ ok: false, items: [] })),
    api("/api/security").catch(() => ({ ok: false, findings: [] })),
    api("/api/sonar").catch(() => ({ ok: false, sonar: {} })),
    api("/api/audit/status").catch(() => ({ ok: false, job: null })),
    api("/api/replay").catch(() => ({ ok: false, events: [] }))
  ]);
  state.data.report = { report, overview, live, repairs, findings, sonar, audit: auditStatus.job || auditStatus.audit || null, replay };
}

async function loadDemo() {
  state.data.demo = { overview: await api("/api/overview") };
}

function mountHeroViz(metrics) {
  const el = document.getElementById('hero-viz');
  if (el && window.NSViz && window.NSViz.mountHero) window.NSViz.mountHero(el, metrics);
}
function mountThreatViz(summary) {
  const el = document.getElementById('threat-viz');
  if (el && window.NSViz && window.NSViz.mountThreat) window.NSViz.mountThreat(el, summary);
}
function destroyViz() {
  if (window.NSViz) {
    if (window.NSViz.destroyHero) window.NSViz.destroyHero();
    if (window.NSViz.destroyThreat) window.NSViz.destroyThreat();
  }
}

function renderCommand() {
  const { overview, live } = state.data.command;
  const audit = overview.audit;
  const counts = overview.findings || { total: 0, byTrust: {}, bySeverity: {} };
  const logs = (live.logEntries || []).slice(-8).reverse();
  const resumed = (live.state?.history || []).filter((h) => h.event === "resumed");
  const gate = overview.sonar?.gate || "—";
  const activeOps = (audit?.steps || []).filter(s => s.status === 'running' || s.status === 'active').length;
  const doneSteps = (audit?.steps || []).filter(s => s.status === 'done' || s.status === 'completed' || s.status === 'passed').length;
  const totalSteps = (audit?.steps || []).length || 0;

  root().innerHTML = `
    <div class="hero-command card">
      <div class="hero-command-grid">
        <div class="hero-copy">
          <div class="hero-kicker"><span class="pulse-dot"></span>LIVE AI OPERATIONS / NIGHT SHIFT CORE</div>
          <h2 class="hero-title">Autonomous <span class="glow-word">Neural Command</span></h2>
          <p class="hero-lead">A live command surface for scanning, reasoning, repair approval, recovery and reporting. Every signal below is backed by real project state.</p>
          <div class="hero-metrics">
            <div class="hero-metric"><span class="hero-metric-label">System health</span><span class="hero-metric-value">${escapeHtml(String(overview.run.status || 'unknown'))}</span></div>
            <div class="hero-metric"><span class="hero-metric-label">Active operations</span><span class="hero-metric-value">${activeOps}</span></div>
            <div class="hero-metric"><span class="hero-metric-label">Completed steps</span><span class="hero-metric-value">${doneSteps}/${totalSteps || '—'}</span></div>
            <div class="hero-metric"><span class="hero-metric-label">Findings</span><span class="hero-metric-value">${counts.total ?? 0}</span></div>
          </div>
          <div class="hero-actions">
            <button class="btn btn-primary" type="button" data-action="start-audit">Start audit</button>
            <button class="btn btn-ghost" type="button" data-route="integrations">Open observatory</button>
          </div>
        </div>
        <div class="hero-viz-wrap">
          <div class="hero-viz" id="hero-viz" aria-label="Neural network command visualization" role="img"></div>
          <div class="hero-viz-overlay">
            <div class="viz-tag top-left"><span class="viz-tag-label">AGENTS</span><span class="viz-tag-value">${(overview.agents?.omega?.runs?.length ?? 0) + ((overview.agents?.tirion?.sessions?.length ?? 0))} runs</span></div>
            <div class="viz-tag top-right"><span class="viz-tag-label">SONAR</span><span class="viz-tag-value">${escapeHtml(String(gate))}</span></div>
            <div class="viz-tag bottom-left"><span class="viz-tag-label">PIPELINE</span><span class="viz-tag-value">${escapeHtml(String(audit?.currentStep || overview.run.status || 'idle'))}</span></div>
            <div class="viz-tag bottom-right"><span class="viz-tag-label">REPAIRS</span><span class="viz-tag-value">${overview.repairs?.verified ?? 0} verified</span></div>
          </div>
        </div>
      </div>
    </div>

    <div class="grid grid-4">
      ${stat({ label: "Pipeline", value: `<span style="font-size:19px">${valueOrDash(overview.run.status)}</span>`, note: audit ? `Audit ${audit.id}` : (live.state?.runId || "No audit started"), badgeHtml: badge(overview.run.status) })}
      ${stat({ label: "Findings", value: counts.total ?? 0, note: `${counts.byTrust?.confirmed ?? 0} confirmed · ${counts.byTrust?.potential ?? 0} potential · ${counts.byTrust?.resolved ?? 0} resolved`, icon: "▤" })}
      ${stat({ label: "Verified repairs", value: overview.repairs?.verified ?? 0, note: `${overview.repairs?.rolledBack ?? 0} rolled back · ${overview.repairs?.failed ?? 0} failed`, icon: "✎" })}
      ${stat({ label: "Sonar gate", value: `<span style="font-size:19px">${valueOrDash(gate)}</span>`, note: overview.sonar?.fetchedAt ? `Fetched ${fmtTime(overview.sonar.fetchedAt)}` : "Open Integration Observatory to fetch live data", badgeHtml: badge(gate) })}
    </div>

    ${audit?.status === "awaiting_approval" ? alert(`<strong>Human approval required.</strong> The pipeline stopped before patch execution. Review a real diff in the <button class="btn btn-sm btn-amber" type="button" data-route="repairs">Repair Approval Center</button>.`, "warn") : ""}

    <div class="section-title">Autonomous pipeline</div>
    <div class="grid grid-2">
      ${card({
        title: "Pipeline progress",
        sub: audit ? `Current step: ${escapeHtml(audit.currentStep || "—")}` : "Start the audit to run scan → findings → root cause → proposal → approval → verification → report.",
        actions: `<button class="btn btn-primary btn-sm" type="button" data-action="start-audit">Start audit</button><button class="btn btn-sm" type="button" data-action="reset-audit">Reset state</button>`,
        body: statusTimeline(audit?.steps || live.state?.steps) + (audit?.lastError ? alert(`<strong>Last error:</strong> ${escapeHtml(audit.lastError)}`, "error") : "")
      })}
      ${card({
        title: "Live overnight run",
        sub: "Read from local state and JSONL logs. The 6-hour run is never modified by the UI.",
        body: kv([
          ["Run ID", valueOrDash(live.state?.runId)],
          ["Status", badge(live.state?.status)],
          ["Cycle", valueOrDash(live.state?.cycle ? `${live.state.cycle}/${live.state.maxCycles}` : null)],
          ["Phase", valueOrDash(live.state?.phase)],
          ["Started", fmtTime(live.state?.startedAt)],
          ["Last update", fmtTime(live.state?.lastUpdatedAt)],
          ["Completed tasks", valueOrDash((live.state?.completedTasks || []).length)],
          ["Resume events", valueOrDash(resumed.length)]
        ]) + `<div style="margin-top:14px">${alert("SonarCloud indexes GitHub <code>main</code>, not this local demo workspace. Local verification uses tests and re-scans.", "")}</div>`
      })}
    </div>

    <div class="section-title">Evidence trail</div>
    <div class="grid grid-2">
      ${card({
        title: "Recent log events",
        sub: live.logPath ? escapeHtml(String(live.logPath).split(/[\\/]/).pop()) : "No log selected",
        actions: `<button class="btn btn-sm" type="button" data-route="replay">Open replay</button>`,
        body: logs.length ? `<div class="list">${logs.map((entry) => `<div class="list-item"><div class="list-row"><span class="list-title">${escapeHtml(entry.message || "Log event")}</span>${badge(entry.level)}</div><div class="list-meta">${fmtTime(entry.ts, { seconds: true })}</div>${entry.data ? `<div class="list-detail">${escapeHtml(JSON.stringify(entry.data).slice(0, 260))}</div>` : ""}</div>`).join("")}</div>` : empty("No log entries were found.")
      })}
      ${card({
        title: "Recovery checkpoint",
        sub: "Interrupt and resume are shown from real saved state, not a mock.",
        actions: `<button class="btn btn-sm" type="button" data-route="recovery">Open recovery lab</button>`,
        body: overview.recovery
          ? kv([
            ["Job", valueOrDash(overview.recovery.id)],
            ["Status", badge(overview.recovery.status)],
            ["Verified", valueOrDash(overview.recovery.verified === null ? "—" : overview.recovery.verified ? "yes" : "no")],
            ["Checkpoint tasks", valueOrDash((live.state?.completedTasks || []).length)],
            ["Last resume", resumed.length ? fmtTime(resumed[resumed.length - 1].at) : "—"]
          ])
          : empty("No recovery demo has been run yet.")
      })}
    </div>

    <div class="section-title">Quick actions</div>
    <div class="grid grid-4">
      ${card({ title: "Inspect integrations", sub: "Check the real Tirion CLI, Omega runtime, and Sonar API.", body: `<button class="btn btn-primary btn-sm" type="button" data-route="integrations">Open observatory</button>` })}
      ${card({ title: "Review findings", sub: "See scanner evidence and trust labels.", body: `<button class="btn btn-sm" type="button" data-route="repository">Open repository intelligence</button>` })}
      ${card({ title: "Approve safely", sub: "Diffs, root cause, tests, rollback.", body: `<button class="btn btn-amber btn-sm" type="button" data-route="repairs">Open approval center</button>` })}
      ${card({ title: "Read the morning report", sub: "Download or print the evidence-led report.", body: `<button class="btn btn-sm" type="button" data-route="report">Open report</button>` })}
    </div>`;
}

function renderIntegrations() {
  const d = state.data.integrations;
  const tirion = d.tirion || {};
  const omega = d.omega || {};
  const sonar = d.sonar || {};
  const sessions = (tirion.recentSessions || []).slice(0, 5);

  root().innerHTML = `
    ${alert("Integration checks are real. Tirion CLI status uses local metadata only; a live headless session is created only when you click <strong>Verify live Tirion</strong>. No auth output or token is sent to the browser.", "")}
    <div class="grid grid-3">
      ${card({
        title: "Tirion CLI",
        sub: "Workflow orchestration partner",
        actions: `<button class="btn btn-sm" type="button" data-action="refresh-integrations">Recheck</button><button class="btn btn-primary btn-sm" type="button" data-action="verify-tirion">Verify live Tirion</button>`,
        body: kv([
          ["Available", valueOrDash(tirion.available === undefined ? null : tirion.available ? "yes" : "no")],
          ["Version", valueOrDash(tirion.cli?.version)],
          ["Headless", badge(tirion.headlessReady ? "ready" : "unavailable")],
          ["Build role", valueOrDash(tirion.buildRole?.role)],
          ["Base model", valueOrDash(tirion.buildRole?.baseModel)],
          ["Completed sessions", valueOrDash(tirion.completedSessions ?? 0)],
          ["Checked", fmtTime(tirion.checkedAt)]
        ]) + `<div style="margin-top:12px">${alert(escapeHtml(tirion.honestStatus || "No Tirion status available."), tirion.available ? "ok" : "warn")}</div>`
      })}
      ${card({
        title: "Omega runtime",
        sub: "createOmega() + app.run()",
        actions: `<button class="btn btn-sm" type="button" data-action="refresh-agents">Recheck</button>`,
        body: kv([
          ["Ready", badge(omega.appReady ? "ok" : "unavailable")],
          ["Model", valueOrDash(omega.model)],
          ["Provider", omega.offline ? "offline deterministic" : "live configured"],
          ["Agents", valueOrDash((omega.agents || []).join(", "))],
          ["Entry point", valueOrDash(omega.entryPoint)],
          ["Checked", fmtTime(omega.checkedAt)]
        ]) + `<div style="margin-top:12px">${alert(escapeHtml(omega.honestStatus || "No Omega status available."), omega.ok ? "ok" : "warn")}</div>`
      })}
      ${card({
        title: "SonarQube Cloud",
        sub: "Live public API · GitHub main",
        actions: `<button class="btn btn-sm" type="button" data-action="refresh-sonar">Refresh data</button>`,
        body: kv([
          ["Gate", badge(sonar.qualityGate?.status || "unavailable")],
          ["Project", valueOrDash(sonar.config?.projectKey)],
          ["Branch", valueOrDash(sonar.config?.branch)],
          ["Bugs", valueOrDash(sonar.measures?.bugs)],
          ["Vulnerabilities", valueOrDash(sonar.measures?.vulnerabilities)],
          ["Code smells", valueOrDash(sonar.measures?.codeSmells)],
          ["Duplication", valueOrDash(sonar.measures?.duplicatedLinesDensity),],
          ["Open issues", valueOrDash(sonar.issuesTotal)],
          ["Fetched", fmtTime(sonar.fetchedAt)]
        ]) + `<div style="margin-top:12px">${alert(escapeHtml(sonar.scopeNote || sonar.honestStatus || "No Sonar data available."), sonar.ok ? "ok" : "warn")}</div>`
      })}
    </div>

    <div class="section-title">Real handoff chain</div>
    <div class="chain">${(d.chain || []).map((node, i) => `
      ${i ? `<div class="chain-arrow">→</div>` : ""}
      <div class="chain-node">
        <div class="chain-node-title">${escapeHtml(node.from)} → ${escapeHtml(node.to)} ${badge(node.status)}</div>
        <div class="chain-node-role">${escapeHtml(node.role)}</div>
      </div>`).join("")}
    </div>

    <div class="section-title">Evidence</div>
    <div class="grid grid-2">
      ${card({
        title: "Recent Tirion sessions",
        sub: "Session IDs come from the local Tirion CLI, not generated by the UI.",
        body: sessions.length ? `<div class="list">${sessions.map((s) => `<div class="list-item"><div class="list-row"><span class="list-title mono">${escapeHtml(s.id)}</span>${badge(s.status)}</div><div class="list-meta">${escapeHtml(s.provider || "unknown provider")} · ${escapeHtml(s.started || "—")} · ${escapeHtml(String(s.events || 0))} events</div><div class="list-detail">${escapeHtml(s.task || "—")}</div></div>`).join("")}</div>` : empty("No recent Tirion sessions were returned.")
      })}
      ${card({
        title: "Sonar conditions",
        sub: "Only values returned by the live quality gate API are shown.",
        body: table(["Metric", "Actual", "Comparator", "Threshold", "Status"], (sonar.qualityGate?.conditions || []).map((c) => [
          `<span class="mono">${escapeHtml(c.metricKey)}</span>`, valueOrDash(c.actualValue), valueOrDash(c.comparator), valueOrDash(c.errorThreshold), badge(c.status)
        ]), { emptyMessage: "No quality gate conditions were returned." })
      })}
    </div>`;
}

function renderAgents() {
  const d = state.data.agents;
  const runtime = d.runtime || {};
  root().innerHTML = `
    <div class="grid grid-3">
      ${card({ title: "Omega app", sub: "Deterministic offline by default", body: kv([["Status", badge(runtime.ok ? "ok" : "unavailable")], ["Model", valueOrDash(runtime.model)], ["Mode", runtime.offline ? "offline deterministic" : "live configured"], ["Agents", valueOrDash((runtime.agents || []).join(", "))]]) + `<div style="margin-top:12px">${alert(escapeHtml(runtime.honestStatus || "No runtime status."), runtime.ok ? "ok" : "warn")}</div>` })}
      ${card({ title: "night-auditor", sub: "Night Auditor · planning", body: `<p class="card-sub">Turns normalized findings into structured tasks through <code>app.run()</code>.</p>${badge(runtime.ok ? "ready" : "fallback")}` })}
      ${card({ title: "morning-reporter", sub: "Morning Reporter · summary", body: `<p class="card-sub">Writes an agent summary that is included in the generated intelligence report.</p>${badge(runtime.ok ? "ready" : "fallback")}` })}
    </div>

    <div class="section-title">Execution history</div>
    ${card({
      title: "app.run() calls in the current audit",
      sub: "Every row is a recorded run with duration and output summary.",
      actions: `<button class="btn btn-sm" type="button" data-action="refresh-agents">Refresh</button>`,
      body: table(["Agent", "Mode", "Outcome", "Duration", "Output", "Time"], (d.runs || []).map((run) => [
        `<strong>${escapeHtml(run.agent)}</strong>`, valueOrDash(run.mode), badge(run.ok ? "ok" : "failed"), valueOrDash(run.durationMs ? `${run.durationMs}ms` : null), `<span class="truncate" title="${safeAttr(run.outputSummary || run.error || "")}">${escapeHtml(run.outputSummary || run.error || "—")}</span>`, fmtTime(run.at)
      ]), { emptyMessage: "No Omega app.run() calls recorded in the current audit." })
    })}

    <div class="section-title">Current plan</div>
    ${card({
      title: "Structured tasks from Night Auditor",
      body: table(["ID", "Kind", "Task", "Target", "Detail"], (d.plan || []).map((task) => [
        `<span class="mono">${escapeHtml(task.id)}</span>`, valueOrDash(task.kind), valueOrDash(task.title), valueOrDash(task.target), `<span class="truncate" title="${safeAttr(task.detail)}">${escapeHtml(task.detail || "—")}</span>`
      ]), { emptyMessage: "No plan is available yet. Start an audit from the Command Center." })
    })}`;
}

function filteredFindings(findings, filter) {
  return (findings || []).filter((f) => (filter.severity === "all" || f.severity === filter.severity) && (filter.trust === "all" || f.trust === filter.trust));
}

function findingsTable(findings) {
  return table(["Finding", "Trust", "Severity", "Source", "Observed", "Action"], findings.map((f) => [
    `<div><strong>${escapeHtml(f.title)}</strong><div class="list-meta mono">${escapeHtml(f.id)} · ${escapeHtml(f.type)}</div></div>`,
    trustBadge(f),
    severityBadge(f.severity),
    `<span class="truncate" title="${safeAttr(f.source)}">${escapeHtml(f.source)}</span>`,
    fmtTime(f.observedAt),
    `<details><summary class="list-title">Review</summary><div class="list-detail"><strong>Root cause:</strong> ${escapeHtml(f.rootCause)}<br><strong>Action:</strong> ${escapeHtml(f.recommendedAction)}<br><strong>Verification:</strong> ${escapeHtml(f.verification?.label || f.verification?.status || "unverified")}<pre style="margin-top:8px">${escapeHtml(JSON.stringify(f.evidence || {}, null, 2))}</pre></div></details>`
  ]), { emptyMessage: "No findings match the selected filters." });
}

function renderRepository() {
  const d = state.data.repository;
  const filter = state.repoFilter;
  const findings = filteredFindings(d.auditFindings?.length ? d.auditFindings : d.findings, filter);
  const counts = d.counts || { bySeverity: {}, byTrust: {} };
  const maxSeverity = Math.max(1, ...Object.values(counts.bySeverity || {}));
  const maxTrust = Math.max(1, ...Object.values(counts.byTrust || {}));

  root().innerHTML = `
    <div class="grid grid-4">
      ${stat({ label: "Findings", value: (d.auditFindings?.length ? d.auditFindings : d.findings || []).length, note: d.workspace?.label || "isolated demo workspace" })}
      ${stat({ label: "Confirmed", value: counts.byTrust?.confirmed ?? 0, note: "Scanner evidence recorded" })}
      ${stat({ label: "Potential", value: counts.byTrust?.potential ?? 0, note: "Static heuristic or hotspot" })}
      ${stat({ label: "Resolved", value: counts.byTrust?.resolved ?? 0, note: "Only after tests + re-scan" })}
    </div>

    <div class="section-title">Scan coverage</div>
    <div class="grid grid-2">
      ${card({ title: "Scanners", sub: d.scannedAt ? `Last quick scan ${fmtTime(d.scannedAt)}` : "No scan recorded", body: table(["Scanner", "Available", "Items", "Note"], (d.scans || []).map((s) => [valueOrDash(s.name), badge(s.ok ? "ok" : "unavailable"), valueOrDash(s.count), `<span class="truncate" title="${safeAttr(s.note)}">${escapeHtml(s.note)}</span>`]), { emptyMessage: "No scanners reported." }) })}
      ${card({
        title: "Finding distribution",
        body: `<div class="section-title" style="margin-top:0">By severity</div>${Object.entries(counts.bySeverity || {}).map(([k, v]) => bar(k, v, maxSeverity, k === "high" ? "red" : k === "medium" ? "amber" : "")).join("")}<div class="section-title">By trust</div>${Object.entries(counts.byTrust || {}).map(([k, v]) => bar(k, v, maxTrust, k === "resolved" ? "green" : "")).join("")}`
      })}
    </div>

    <div class="section-title">Findings with evidence</div>
    ${card({
      title: "Issue register",
      sub: "Every item has a source, observed timestamp, root cause, recommended action, and verification status.",
      actions: `<button class="btn btn-primary btn-sm" type="button" data-action="full-scan">Run full scan</button>`,
      body: `<div class="filters">
        <select id="filter-severity" aria-label="Filter by severity"><option value="all">All severities</option>${["high", "medium", "low"].map((s) => `<option value="${s}" ${filter.severity === s ? "selected" : ""}>${s}</option>`).join("")}</select>
        <select id="filter-trust" aria-label="Filter by trust"><option value="all">All trust labels</option>${["confirmed", "potential", "unverified", "resolved"].map((s) => `<option value="${s}" ${filter.trust === s ? "selected" : ""}>${s}</option>`).join("")}</select>
        <span class="badge">${findings.length} shown</span>
      </div>${findingsTable(findings)}`
    })}`;
}

function renderSecurity() {
  const d = state.data.security;
  const sec = d.security || {};
  const findings = (sec.findings || []).filter((f) => state.securityFilter.trust === "all" || f.trust === state.securityFilter.trust);
  const sonar = sec.sonar || {};
  const bySev = sec.counts?.bySeverity || {};
  root().innerHTML = `
    <div class="risk-hero card">
      <div class="risk-hero-grid">
        <div class="risk-copy">
          <div class="hero-kicker"><span class="pulse-dot amber"></span>RISK INTELLIGENCE / THREAT SIGNAL MAP</div>
          <h2 class="hero-title">Threat <span class="glow-word amber">Signal Surface</span></h2>
          <p class="hero-lead">Live security findings and Sonar signals mapped into a single risk view. Severity is color-coded; evidence stays traceable.</p>
          <div class="risk-legend">
            <span class="legend-item"><i class="legend-dot critical"></i>Critical/High</span>
            <span class="legend-item"><i class="legend-dot high"></i>Medium</span>
            <span class="legend-item"><i class="legend-dot low"></i>Low/Info</span>
          </div>
          <div class="hero-metrics">
            <div class="hero-metric"><span class="hero-metric-label">Critical</span><span class="hero-metric-value danger">${bySev.critical ?? 0}</span></div>
            <div class="hero-metric"><span class="hero-metric-label">High</span><span class="hero-metric-value amber">${bySev.high ?? 0}</span></div>
            <div class="hero-metric"><span class="hero-metric-label">Medium</span><span class="hero-metric-value">${bySev.medium ?? 0}</span></div>
            <div class="hero-metric"><span class="hero-metric-label">Low</span><span class="hero-metric-value good">${bySev.low ?? 0}</span></div>
          </div>
        </div>
        <div class="threat-viz-wrap">
          <div class="threat-viz" id="threat-viz" aria-label="Threat intelligence visualization" role="img"></div>
          <div class="threat-viz-overlay">
            <div class="viz-tag top-right"><span class="viz-tag-label">GATE</span><span class="viz-tag-value">${escapeHtml(String(sonar.gate || '—'))}</span></div>
            <div class="viz-tag bottom-left"><span class="viz-tag-label">HOTSPOTS</span><span class="viz-tag-value">${valueOrDash(sonar.hotspots)}</span></div>
          </div>
        </div>
      </div>
    </div>

    <div class="grid grid-4">
      ${stat({ label: "Security findings", value: sec.counts?.total ?? 0, note: `${sec.counts?.byTrust?.confirmed ?? 0} confirmed · ${sec.counts?.byTrust?.potential ?? 0} potential` })}
      ${stat({ label: "Sonar vulnerabilities", value: valueOrDash(sonar.bugs === null ? sonar.vulnerabilities : sonar.vulnerabilities), note: "Live GitHub main snapshot" })}
      ${stat({ label: "Security hotspots", value: valueOrDash(sonar.hotspots), note: "Live GitHub main snapshot" })}
      ${stat({ label: "Security rating", value: `<span style="font-size:19px">${valueOrDash(sonar.ratings?.security)}</span>`, note: `Review: ${sonar.ratings?.securityReview || "—"}`, badgeHtml: badge(sonar.ratings?.security || "unavailable") })}
    </div>

    ${alert(escapeHtml(sonar.note || "Sonar data is fetched from the live public API when available."), sonar.available ? "ok" : "warn")}

    ${card({
      title: "Security register",
      sub: "Potential and confirmed items are never labeled resolved without verification.",
      actions: `<select id="security-trust" aria-label="Filter security findings by trust"><option value="all">All trust labels</option>${["confirmed", "potential", "unverified", "resolved"].map((s) => `<option value="${s}" ${state.securityFilter.trust === s ? "selected" : ""}>${s}</option>`).join("")}</select>`,
      body: findingsTable(findings)
    })}`;
}

function renderRepairs() {
  const d = state.data.repairs;
  const proposals = d.proposals || [];
  const ledger = d.ledger || {};
  const awaiting = d.audit?.status === "awaiting_approval";

  root().innerHTML = `
    ${alert(`<strong>No patch is applied without explicit human approval.</strong> ${awaiting ? "The current audit is stopped at the approval gate." : "Start an audit from the Command Center to create a fresh proposal set."}`, awaiting ? "warn" : "")}
    <div class="grid grid-4">
      ${stat({ label: "Proposals", value: proposals.length, note: `${d.catalogSize || proposals.length} catalog entries` })}
      ${stat({ label: "Verified", value: ledger.verified ?? 0, note: "Tests + lint + local re-scan passed" })}
      ${stat({ label: "Rolled back", value: ledger.rolledBack ?? 0, note: "Automatic rollback on failed verification" })}
      ${stat({ label: "Failed", value: ledger.failed ?? 0, note: "No success claimed" })}
    </div>

    <div class="section-title">Safe patch proposals</div>
    <div class="grid grid-2">
      ${proposals.map((p) => {
        const canApply = p.status !== "verified" && p.status !== "applied";
        const canRollback = ["verified", "applied"].includes(p.status);
        return card({
          title: p.title,
          sub: `${escapeHtml(p.id)} · risk ${escapeHtml(p.risk)} · ${escapeHtml(p.category)}`,
          actions: `${badge(p.status)}${canApply ? `<button class="btn btn-amber btn-sm" type="button" data-action="apply-open" data-repair="${safeAttr(p.id)}" ${p.preconditionMet ? "" : "disabled"}>Approve & apply</button>` : ""}${canRollback ? `<button class="btn btn-danger btn-sm" type="button" data-action="rollback" data-repair="${safeAttr(p.id)}">Roll back</button>` : ""}`,
          body: `<div class="list-detail"><strong>Why:</strong> ${escapeHtml(p.rootCause)}</div>
            <div class="list-detail"><strong>Expected impact:</strong> ${escapeHtml(p.expectedImpact)}</div>
            <div class="list-detail"><strong>Files:</strong> ${escapeHtml((p.files || []).join(", ") || "—")}</div>
            ${p.preconditionMet ? "" : alert(`<strong>Blocked:</strong> ${escapeHtml(p.blockedReason || "Precondition not met.")}`, "warn")}
            <div style="margin-top:12px">${coloredDiff(p.diff)}</div>
            <div class="list-meta" style="margin-top:10px">Verification plan: ${escapeHtml((p.verificationPlan?.testCommand || "tests") + " + " + (p.verificationPlan?.lintCommand || "lint"))} · auto-rollback ${p.verificationPlan?.autoRollbackOnFailure ? "on" : "off"}</div>`
        });
      }).join("") || empty("No proposals are available.")}
    </div>

    <div class="section-title">Repair ledger</div>
    ${card({
      title: "History",
      sub: "Every apply, rollback, and reset is recorded.",
      actions: `<button class="btn btn-danger btn-sm" type="button" data-action="reset-repairs">Reset demo workspace</button>`,
      body: table(["Time", "Action", "Repair", "Outcome", "Note"], (ledger.history || []).slice().reverse().map((h) => [fmtTime(h.at), valueOrDash(h.action), valueOrDash(h.repairId), badge(h.ok ? "ok" : "failed"), `<span class="truncate" title="${safeAttr(h.reason || h.note)}">${escapeHtml(h.reason || h.note || "—")}</span>`]), { emptyMessage: "No repair actions have been recorded." })
    })}`;
}

function renderRecovery() {
  const d = state.data.recovery;
  const job = d.status;
  const verify = job?.verify;
  root().innerHTML = `
    <div class="grid grid-4">
      ${stat({ label: "Demo status", value: `<span style="font-size:19px">${valueOrDash(job?.status)}</span>`, note: job?.id || "No recovery run yet", badgeHtml: badge(job?.status || "not_checked") })}
      ${stat({ label: "Checkpoint tasks", value: valueOrDash(job?.crash?.checkpoint?.completedCount), note: "Completed before interruption" })}
      ${stat({ label: "After resume", value: valueOrDash(job?.resume?.state?.completedCount), note: `${job?.resume?.state?.resumeEvents ?? 0} resume event(s)` })}
      ${stat({ label: "Duplicates", value: valueOrDash(verify?.duplicateTaskKeys?.length), note: "Completed tasks must not be repeated" })}
    </div>

    <div class="grid grid-2">
      ${card({
        title: "Run the recovery lab",
        sub: "This starts a real CLI run, exits mid-job with code 2, then resumes from the saved checkpoint.",
        actions: `<button class="btn btn-primary btn-sm" type="button" data-action="recovery-start">Pull the plug & resume</button>`,
        body: `<div class="filters"><label class="check">Interrupt after
          <select id="crash-after"><option value="1">1 task</option><option value="2" selected>2 tasks</option><option value="3">3 tasks</option><option value="4">4 tasks</option></select>
        </label>${job?.status === "running" ? badge("running") : ""}</div>
        ${alert("The tracked sample-repo and existing overnight logs are never modified. Each demo uses its own isolated workspace.", "")}`
      })}
      ${card({
        title: "Recovery verification",
        sub: verify ? `Verified ${fmtTime(verify.at)}` : "No verification has run yet.",
        body: verify ? `<div class="list">
          ${[["Interrupt exit code", verify.crashExitCode === 2], ["Resume exit code", verify.resumeExitCode === 0], ["Checkpoint saved", verify.checkpointSaved], ["No duplicate tasks", verify.duplicateTaskKeys?.length === 0], ["Resume event recorded", verify.resumeEvents >= 1], ["Final run completed", verify.finalStatus === "completed"], ["Report generated", verify.reportGenerated]].map(([label, ok]) => `<div class="list-item list-row"><span class="list-title">${escapeHtml(label)}</span>${badge(ok ? "ok" : "failed")}</div>`).join("")}
        </div><div style="margin-top:12px">${alert(escapeHtml(verify.note), verify.verified ? "ok" : "error")}</div>` : empty("Run the demo to see real crash/resume evidence.")
      })}
    </div>

    <div class="section-title">Recovery steps</div>
    ${card({ title: "Execution trace", body: statusTimeline(job?.steps) })}

    <div class="section-title">Recovery history</div>
    ${card({
      title: "Previous demos",
      body: table(["Time", "Job", "Status", "Checkpoint", "Final", "Resume events", "Verified"], (d.history || []).map((h) => [fmtTime(h.at), `<span class="mono">${escapeHtml(h.jobId)}</span>`, badge(h.status), valueOrDash(h.checkpointCompleted), valueOrDash(h.finalCompleted), valueOrDash(h.resumeEvents), badge(h.verified ? "ok" : "failed")]), { emptyMessage: "No recovery history recorded yet." })
    })}`;
}

function renderReplay() {
  const d = state.data.replay || {};
  const all = d.events || [];
  const filtered = state.replayFilter === "all" ? all : all.filter((e) => e.source === state.replayFilter);
  const shown = state.replayIndex === null ? filtered : filtered.slice(0, state.replayIndex);
  const checkpoint = d.checkpoint || {};
  root().innerHTML = `
    <div class="brief-hero card">
      <div class="hero-kicker"><span class="pulse-dot"></span>SHIFT TIMELINE / OPERATIONAL REPLAY</div>
      <h2 class="hero-title">Shift <span class="glow-word">Timeline</span></h2>
      <p class="hero-lead">A chronological record of what Night Shift executed: scans, agent handoffs, approvals, verification, recovery and report generation.</p>
    </div>
    <div class="grid grid-4">
      ${stat({ label: "Total events", value: all.length, note: "From audit, overnight log, and recovery records" })}
      ${stat({ label: "Checkpoint tasks", value: valueOrDash(checkpoint.completedTasks), note: checkpoint.runId || "No run selected" })}
      ${stat({ label: "Resume events", value: valueOrDash(checkpoint.resumes), note: checkpoint.lastUpdatedAt ? `Updated ${fmtTime(checkpoint.lastUpdatedAt)}` : "—" })}
      ${stat({ label: "Playing", value: state.replayIndex === null ? "All" : `${Math.min(state.replayIndex, filtered.length)}/${filtered.length}`, note: state.replayTimer ? "Playback active" : "Paused" })}
    </div>

    ${card({
      title: "Timeline controls",
      sub: "Events are sorted by recorded timestamp. Filters never change the underlying records.",
      actions: `<button class="btn btn-sm" type="button" data-action="replay-play">Play from start</button><button class="btn btn-sm" type="button" data-action="replay-pause">Pause</button><button class="btn btn-sm" type="button" data-action="replay-all">Show all</button>`,
      body: `<div class="filters">${(d.sources || []).map((s) => `<button class="btn btn-sm ${state.replayFilter === s.id ? "btn-primary" : ""}" type="button" data-action="replay-filter" data-source="${safeAttr(s.id)}">${escapeHtml(s.label)} (${s.count})</button>`).join("")}<button class="btn btn-sm ${state.replayFilter === "all" ? "btn-primary" : ""}" type="button" data-action="replay-filter" data-source="all">All</button></div>
        <div class="timeline">${shown.length ? shown.slice().reverse().map((e, i) => `<div class="timeline-item"><span class="timeline-dot ${statusClass(e.level)}">${i + 1}</span><div class="timeline-body"><div class="timeline-title">${escapeHtml(e.title)} ${badge(e.source)}</div>${e.detail ? `<div class="timeline-detail">${escapeHtml(e.detail)}</div>` : ""}<div class="timeline-time">${fmtTime(e.ts, { seconds: true })} · ${escapeHtml(e.agent || "system")}</div></div></div>`).join("") : empty("No events match this source.")}</div>`
    })}`;
}

function inlineMarkdown(text) {
  return escapeHtml(text)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
}

function renderMarkdown(markdown) {
  const lines = String(markdown || "").split(/\r?\n/);
  const out = [];
  let paragraph = [];
  let list = [];
  let inCode = false;
  let codeLines = [];
  let tableRows = [];

  const flushParagraph = () => {
    if (paragraph.length) {
      out.push(`<p>${paragraph.map(inlineMarkdown).join(" ")}</p>`);
      paragraph = [];
    }
  };
  const flushList = () => {
    if (list.length) {
      out.push(`<ul>${list.map((item) => `<li>${inlineMarkdown(item)}</li>`).join("")}</ul>`);
      list = [];
    }
  };
  const flushTable = () => {
    if (tableRows.length) {
      const rows = tableRows.filter((row, index) => index !== 1).map((row) => row.replace(/^\||\|$/g, "").split("|").map((cell) => cell.trim()));
      const head = rows[0] || [];
      const body = rows.slice(1) || [];
      out.push(`<div class="md-table-wrap"><table><thead><tr>${head.map((h) => `<th>${inlineMarkdown(h)}</th>`).join("")}</tr></thead><tbody>${body.map((row) => `<tr>${row.map((c) => `<td>${inlineMarkdown(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`);
      tableRows = [];
    }
  };

  for (const line of lines) {
    if (line.trim().startsWith("```")) {
      if (inCode) {
        out.push(`<pre>${escapeHtml(codeLines.join("\n"))}</pre>`);
        codeLines = [];
        inCode = false;
      } else {
        flushParagraph(); flushList(); flushTable();
        inCode = true;
      }
      continue;
    }
    if (inCode) { codeLines.push(line); continue; }
    if (line.trim().startsWith("|")) { flushParagraph(); flushList(); tableRows.push(line.trim()); continue; }
    flushTable();
    if (!line.trim()) { flushParagraph(); flushList(); continue; }
    const h = line.match(/^(#{1,3})\s+(.*)$/);
    if (h) { flushParagraph(); flushList(); const level = h[1].length; out.push(`<h${level}>${inlineMarkdown(h[2])}</h${level}>`); continue; }
    if (line.trim().startsWith("> ")) { flushParagraph(); flushList(); out.push(`<blockquote>${inlineMarkdown(line.trim().slice(2))}</blockquote>`); continue; }
    if (line.trim().startsWith("- ")) { flushParagraph(); list.push(line.trim().slice(2)); continue; }
    flushList();
    paragraph.push(line.trim());
  }
  flushParagraph(); flushList(); flushTable();
  if (inCode) out.push(`<pre>${escapeHtml(codeLines.join("\n"))}</pre>`);
  return out.join("\n");
}

function renderReport() {
  const d = state.data.report || {};
  const report = d.report || {};
  const overview = d.overview || {};
  const live = d.live || {};
  const run = overview.run || live.state || {};
  const findings = (d.findings && d.findings.findings) || [];
  const repairs = (d.repairs && (d.repairs.repairs || d.repairs.items)) || [];
  const audit = d.audit || overview.audit || null;
  const sonar = (d.sonar && (d.sonar.sonar || d.sonar)) || overview.sonar || {};
  const replayEvents = (d.replay && d.replay.events) || [];
  const counts = overview.findings || { total: 0, byTrust: {}, bySeverity: {}, byCategory: {} };

  const hasOvernight = Boolean((live.state && (live.state.startedAt || (live.state.completedTasks || []).length || (live.state.history || []).length)) || (audit && audit.startedAt) || replayEvents.length || findings.length || (report.reportText && !/no overnight activity/i.test(report.reportText)));
  const generatedAt = report.generatedAt || overview.generatedAt || null;
  const reportDate = generatedAt ? new Date(generatedAt) : new Date();
  const dateLabel = isNaN(reportDate.getTime()) ? 'Date unavailable' : reportDate.toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  const timeLabel = isNaN(reportDate.getTime()) ? '—' : reportDate.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

  const completedTasks = (live.state && live.state.completedTasks) || [];
  const failedVerifications = (live.state && live.state.verifications || []).filter(v => v && v.ok === false);
  const history = (live.state && live.state.history) || [];
  const resumes = history.filter(h => h.event === 'resumed');
  const interrupts = history.filter(h => h.event === 'interrupted' || h.event === 'crash' || h.event === 'signal');
  const resumedOk = resumes.length > 0;
  const pendingApprovals = [];
  if (audit && audit.status === 'awaiting_approval') pendingApprovals.push({ title: 'Repair approval required', detail: 'Pipeline is paused before patch execution. Review the proposed diff and approve or reject.', route: 'repairs', severity: 'warn' });
  if (overview.run && overview.run.status === 'awaiting_approval') {
    if (!pendingApprovals.length) pendingApprovals.push({ title: 'Run awaiting approval', detail: 'An overnight run is paused for human review.', route: 'repairs', severity: 'warn' });
  }
  const unverified = findings.filter(f => (f.trust || f.trustLabel || '').toString().toLowerCase().includes('unverified') || f.status === 'unverified');
  if (unverified.length) pendingApprovals.push({ title: `${unverified.length} unverified finding(s)`, detail: 'These findings were detected but not fully verified. Review evidence before acting.', route: 'repository', severity: 'info' });

  const byCat = counts.byCategory || {};
  const catEntries = Object.entries(byCat).filter(([,v]) => Number(v) > 0);

  const repairHistory = repairs.flatMap(r => (r.history || []).map(h => ({ ...h, repairTitle: r.title || r.id || 'Repair' })));
  const recentRepairs = repairs.slice(0, 6);
  const failedRepairs = repairs.filter(r => (r.status || '').includes('fail') || (r.status || '').includes('rolled'));
  const verifiedRepairs = repairs.filter(r => (r.status || '').includes('verified') || (r.status || '').includes('applied'));

  const sonarAvailable = sonar && (sonar.available === true || sonar.fetchedAt || sonar.gate);
  const sonarGate = sonar.gate || sonar.qualityGate?.status || null;

  const recommendations = [];
  if (audit && audit.status === 'awaiting_approval') recommendations.push('Review the pending repair diff in Repair Approval Center before applying any code change.');
  if ((counts.byTrust?.potential || 0) > 0) recommendations.push('Triage potential findings: confirm real issues and dismiss false positives with evidence.');
  if ((counts.bySeverity?.high || 0) > 0 || (counts.bySeverity?.critical || 0) > 0) recommendations.push('Prioritize high/critical findings first; they carry the highest operational risk.');
  if (failedVerifications.length > 0) recommendations.push('Inspect failed verification steps and rerun after fixing the root cause.');
  if (!sonarAvailable) recommendations.push('Open Integration Observatory and fetch live Sonar data for an external quality signal.');
  if (recommendations.length === 0 && hasOvernight) recommendations.push('No urgent actions detected. Continue monitoring and keep the next scan scheduled.');
  if (!hasOvernight) recommendations.push('Start a Night Shift audit to generate the first overnight briefing.');

  function esc(s){ return escapeHtml(String(s ?? '')); }
  function badgeHtml(status){ return badge(status); }

  const greeting = `Good morning. Here is what Night Shift recorded.`;

  const attentionBlock = pendingApprovals.length
    ? `<div class="list">${pendingApprovals.map(a => `<div class="list-item"><div class="list-row"><span class="list-title">${esc(a.title)}</span><span class="badge ${a.severity === 'warn' ? 'awaiting_approval' : 'info'}">${a.severity === 'warn' ? 'needs attention' : 'review'}</span></div><div class="list-detail">${esc(a.detail)}</div><div style="margin-top:10px"><button class="btn btn-sm ${a.severity==='warn'?'btn-amber':''}" type="button" data-route="${esc(a.route)}">Open</button></div></div>`).join('')}</div>`
    : '<div class="empty">No pending approvals or urgent human actions detected from the current state.</div>';

  const findingsBlock = findings.length
    ? `<div class="list">${findings.slice(0, 12).map(f => {
        const sev = (f.severity || 'info').toLowerCase();
        return `<div class="list-item"><div class="list-row"><span class="list-title">${esc(f.title || f.message || f.id || 'Finding')}</span><span class="badge ${sev === 'critical' || sev === 'high' ? 'failed' : sev === 'medium' ? 'warn' : 'info'}">${esc(sev)}</span></div><div class="list-meta">${esc(f.category || 'uncategorized')} · trust: ${esc(f.trust || f.trustLabel || '—')} ${f.file ? '· ' + esc(f.file) : ''}</div><div class="list-detail">${esc(f.rootCause || f.evidence || f.recommendation || f.message || '').slice(0, 280)}</div></div>`;
      }).join('')}${findings.length > 12 ? `<div class="list-meta" style="padding:8px 4px">Showing 12 of ${findings.length} findings. Open Repository Intelligence for the full list.</div>` : ''}</div>`
    : '<div class="empty">No findings recorded.</div>';

  const repairsBlock = repairs.length
    ? `<div class="list">${recentRepairs.map(r => `<div class="list-item"><div class="list-row"><span class="list-title">${esc(r.title || r.id || 'Repair')}</span>${badgeHtml(r.status || 'proposed')}</div><div class="list-meta">${esc(r.category || r.type || 'repair')} ${r.risk ? '· risk: ' + esc(r.risk) : ''}</div><div class="list-detail">${esc((r.summary || r.rootCause || r.description || '')).slice(0, 260)}</div></div>`).join('')}</div>`
    : '<div class="empty">No repair proposals or repair actions recorded.</div>';

  const activitySource = replayEvents.length ? replayEvents : (history.map((h, i) => ({ id: 'h'+i, at: h.at || h.ts, type: h.event || h.type, message: h.message || h.detail || h.event, source: 'run-history', status: h.status || '' })));
  const activityBlock = activitySource.length
    ? `<div class="timeline">${activitySource.slice(-20).reverse().map(ev => {
        const st = (ev.status || ev.level || ev.type || '').toLowerCase();
        const dot = st.includes('fail') || st.includes('error') ? 'failed' : st.includes('done') || st.includes('complete') || st.includes('verified') || st.includes('pass') ? 'done' : st.includes('run') || st.includes('start') || st.includes('active') ? 'running' : '';
        return `<div class="timeline-item"><div class="timeline-dot ${dot}"></div><div class="timeline-content"><div class="timeline-title"><span>${esc(ev.message || ev.title || ev.type || 'Event')}</span>${ev.source ? `<span class="pill">${esc(ev.source)}</span>` : ''}</div><div class="timeline-meta">${esc(fmtTime(ev.at || ev.ts || ev.time, { seconds: true }))} ${ev.step ? '· step: ' + esc(ev.step) : ''}</div></div></div>`;
      }).join('')}</div>`
    : '<div class="empty">No overnight activity recorded.</div>';

  const failedBlock = (failedVerifications.length || failedRepairs.length)
    ? `<div class="list">${failedVerifications.map(v => `<div class="list-item"><div class="list-row"><span class="list-title">${esc(v.name || v.step || 'Verification')}</span><span class="badge failed">failed</span></div><div class="list-detail">${esc(v.reason || v.message || v.output || 'No reason captured').slice(0, 300)}</div></div>`).join('')}${failedRepairs.map(r => `<div class="list-item"><div class="list-row"><span class="list-title">${esc(r.title || r.id || 'Repair')}</span><span class="badge failed">${esc(r.status || 'failed')}</span></div><div class="list-detail">${esc(r.error || r.note || r.summary || 'No reason captured').slice(0, 300)}</div></div>`).join('')}</div>`
    : '<div class="empty">No failed tasks recorded in the current state.</div>';

  const resumeBlock = (interrupts.length || resumes.length)
    ? `<div class="list">${interrupts.map((h,i)=>`<div class="list-item"><div class="list-row"><span class="list-title">Interrupted</span><span class="badge warn">interrupted</span></div><div class="list-meta">${esc(fmtTime(h.at || h.ts, {seconds:true}))}</div><div class="list-detail">${esc(h.message || h.reason || h.event || 'Run interrupted.')}</div></div>`).join('')}${resumes.map((h,i)=>`<div class="list-item"><div class="list-row"><span class="list-title">Resumed</span><span class="badge ok">resumed</span></div><div class="list-meta">${esc(fmtTime(h.at || h.ts, {seconds:true}))}</div><div class="list-detail">${esc(h.message || 'Run resumed from checkpoint.')}</div></div>`).join('') || '<div class="empty">No resume event recorded after interruption.</div>'}</div>`
    : '<div class="empty">No interruptions recorded.</div>';

  root().innerHTML = `
    <div class="brief-hero card">
      <div class="hero-kicker"><span class="pulse-dot"></span>MORNING INTELLIGENCE / OVERNIGHT SUMMARY</div>
      <h2 class="hero-title">Good morning, <span class="glow-word">Operator</span></h2>
      <p class="hero-lead">${greeting} <span style="color:#d7ecff">Report date: ${esc(dateLabel)}</span> · Generated: ${esc(timeLabel)}. All values below come from actual Night Shift state, logs, findings and verification records.</p>
      <div class="hero-metrics">
        <div class="hero-metric"><span class="hero-metric-label">Tasks completed</span><span class="hero-metric-value good">${completedTasks.length}</span></div>
        <div class="hero-metric"><span class="hero-metric-label">Issues detected</span><span class="hero-metric-value amber">${counts.total ?? findings.length ?? 0}</span></div>
        <div class="hero-metric"><span class="hero-metric-label">Repairs verified</span><span class="hero-metric-value">${overview.repairs?.verified ?? verifiedRepairs.length ?? 0}</span></div>
        <div class="hero-metric"><span class="hero-metric-label">Needs attention</span><span class="hero-metric-value ${pendingApprovals.length ? 'amber' : 'good'}">${pendingApprovals.length}</span></div>
      </div>
    </div>

    ${!hasOvernight ? alert('<strong>No overnight activity recorded.</strong> There is no completed overnight run with recorded activity in the current state. Start an audit to generate real results.', 'warn') : ''}

    <div class="grid grid-2">
      ${card({ title: 'What needs your attention', sub: 'Human decisions and pending actions derived from real pipeline state.', body: attentionBlock })}
      ${card({ title: 'Overnight activity timeline', sub: 'Reconstructed from real logs, run history and replay events.', actions: `<button class="btn btn-sm" type="button" data-route="replay">Open full replay</button>`, body: activityBlock })}
    </div>

    <div class="section-title">Overnight results</div>
    <div class="grid grid-2">
      ${card({ title: 'Tasks completed overnight', sub: 'Completed tasks recorded in run state.', body: completedTasks.length ? `<div class="list">${completedTasks.map((t,i)=>`<div class="list-item"><div class="list-row"><span class="list-title">${esc(t.title || t.name || t.id || 'Task ' + (i+1))}</span><span class="badge ok">completed</span></div><div class="list-detail">${esc(t.detail || t.summary || t.message || '')}</div></div>`).join('')}</div>` : '<div class="empty">No completed tasks recorded for the current run.</div>' })}
      ${card({ title: 'New issues detected & categorized', sub: 'From real scan/audit findings.', body: `
        <div class="hero-metrics" style="margin-top:0;margin-bottom:14px;grid-template-columns:repeat(4,minmax(0,1fr))">
          <div class="hero-metric"><span class="hero-metric-label">Security</span><span class="hero-metric-value" style="font-size:20px">${byCat.security ?? 0}</span></div>
          <div class="hero-metric"><span class="hero-metric-label">Maintainability</span><span class="hero-metric-value" style="font-size:20px">${byCat.maintainability ?? 0}</span></div>
          <div class="hero-metric"><span class="hero-metric-label">Dependencies</span><span class="hero-metric-value" style="font-size:20px">${counts.dependencies ?? byCat.dependencies ?? 0}</span></div>
          <div class="hero-metric"><span class="hero-metric-label">Testing</span><span class="hero-metric-value" style="font-size:20px">${counts.testing ?? byCat.testing ?? 0}</span></div>
        </div>
        <details style="margin-top:6px"><summary style="cursor:pointer;color:#8fd8e6;font-size:12px;font-family:var(--mono)">Inspect findings (${findings.length})</summary><div style="margin-top:12px">${findingsBlock}</div></details>
      ` })}
    </div>

    <div class="grid grid-2" style="margin-top:18px">
      ${card({ title: 'Code changes, repairs & tests', sub: 'Repair proposals and verification outcomes from real records.', body: repairsBlock + (failedVerifications.length ? `<div style="margin-top:12px">${alert('<strong>Verification failures detected.</strong> See the failed tasks section below.', 'error')}</div>` : '') })}
      ${card({ title: 'SonarQube & security verification', sub: 'Live snapshot when available; never fabricated.', body: `
        ${kv([
          ['Quality gate', sonarGate ? badgeHtml(String(sonarGate)) : '—'],
          ['Bugs', valueOrDash(sonar.bugs)],
          ['Vulnerabilities', valueOrDash(sonar.vulnerabilities)],
          ['Code smells', valueOrDash(sonar.codeSmells)],
          ['Hotspots', valueOrDash(sonar.hotspots)],
          ['Fetched at', sonar.fetchedAt ? fmtTime(sonar.fetchedAt) : 'Not fetched'],
          ['Source', sonarAvailable ? (sonar.source || 'Sonar API') : 'No Sonar data available']
        ])}
        <div style="margin-top:12px">${alert(esc(sonar.note || (sonarAvailable ? 'Sonar snapshot loaded.' : 'No Sonar data available. Open Integration Observatory to fetch live results.')), sonarGate === 'OK' ? 'ok' : sonarAvailable ? 'warn' : 'warn')}</div>
      ` })}
    </div>

    <div class="grid grid-2" style="margin-top:18px">
      ${card({ title: 'Failed tasks & reasons', sub: 'Only real recorded failures are shown.', body: failedBlock })}
      ${card({ title: 'Interrupted / resumed tasks', sub: 'Checkpoint and resume evidence.', body: resumeBlock })}
    </div>

    <div class="section-title">Recommendations</div>
    <div class="grid grid-2">
      ${card({ title: 'Recommended next actions', sub: 'Generated from current real state.', body: `<div class="list">${recommendations.map((r,i)=>`<div class="list-item"><div class="list-row"><span class="list-title">${i+1}. ${esc(r)}</span></div></div>`).join('')}</div>` })}
      ${card({ title: 'Full report document', sub: `${report.file || 'structured report'} · ${report.generatedAt ? 'generated ' + fmtTime(report.generatedAt) : 'generation time unavailable'}`, actions: `<button class="btn btn-primary btn-sm" type="button" data-action="report-download">Download .md</button><button class="btn btn-sm" type="button" data-action="report-print">Print / PDF</button><button class="btn btn-sm" type="button" data-global="refresh">Refresh</button>`, body: `<details><summary style="cursor:pointer;color:#8fd8e6;font-size:12px;font-family:var(--mono)">Open full markdown report</summary><div class="markdown report-markdown" style="margin-top:14px">${renderMarkdown(report.reportText || 'No report text available.')}</div></details>` })}
    </div>`;
}

function renderDemo() {
  const overview = state.data.demo?.overview || {};
  const steps = [
    ["00:00–00:20", "Open <strong>Command Center</strong>. Point to the real run status, findings count, and local JSONL log. Say: “This is the live state file — not a slide.”"],
    ["00:20–00:50", "Open <strong>Integration Observatory</strong>. Show Tirion version, configured build role/model, Omega runtime, and Sonar gate. Click <strong>Verify live Tirion</strong> only if you want to create a real paid-capable session."],
    ["00:50–01:20", "Open <strong>Repository Intelligence</strong>. Expand one confirmed finding: source, timestamp, root cause, and recommended action. Run a full scan if time allows."],
    ["01:20–01:55", "Open <strong>Repair Approval Center</strong>. Show the real diff and click <strong>Approve & apply</strong> on one proposal. Check the approval box explicitly; tests, lint, re-scan, and automatic rollback are visible in the result."],
    ["01:55–02:20", "Open <strong>Checkpoint & Recovery Lab</strong>. Click <strong>Pull the plug & resume</strong>. Show exit code 2, saved checkpoint, resume event, zero duplicates, and verification."],
    ["02:20–02:45", "Open <strong>Shift Replay</strong> and step through the timeline from JSONL logs and audit events."],
    ["02:45–03:00", "Open <strong>Morning Intelligence Report</strong>. Show executive summary, before/after Sonar with scope note, failed operations, evidence links, then click <strong>Download .md</strong>."]
  ];
  root().innerHTML = `
    <div class="grid grid-4">
      ${stat({ label: "Judge time", value: "≤ 3 min", note: "Seven real product stops" })}
      ${stat({ label: "Run status", value: `<span style="font-size:19px">${valueOrDash(overview.run?.status)}</span>`, badgeHtml: badge(overview.run?.status) })}
      ${stat({ label: "Sonar gate", value: `<span style="font-size:19px">${valueOrDash(overview.sonar?.gate)}</span>`, badgeHtml: badge(overview.sonar?.gate) })}
      ${stat({ label: "Findings", value: valueOrDash(overview.findings?.total), note: "From real repository scans" })}
    </div>

    <div class="grid grid-2">
      ${card({
        title: "Three-minute judge script",
        sub: "Every step maps to a working button in the product.",
        body: steps.map(([time, text], i) => `<div class="script-step"><span class="script-num">${i + 1}</span><div class="script-content"><strong>${escapeHtml(time)}</strong> — ${text}</div></div>`).join("")
      })}
      ${card({
        title: "Demo controls",
        sub: "Reset is safe: the tracked sample repo and example artifacts are protected.",
        actions: `<button class="btn btn-primary btn-sm" type="button" data-action="start-audit">Start full audit</button><button class="btn btn-danger btn-sm" type="button" data-action="demo-reset">Reset demo</button>`,
        body: `<div class="list">
          <div class="list-item"><div class="list-row"><span class="list-title">1. Run the pipeline</span>${badge("human gate")}</div><div class="list-detail">Scan → findings → root cause → proposal → Omega plan → Tirion handoff → approval.</div><button class="btn btn-sm" type="button" data-route="repairs">Go to approval center</button></div>
          <div class="list-item"><div class="list-row"><span class="list-title">2. Prove recovery</span>${badge("real cli")}</div><div class="list-detail">Interrupt a demo run, resume from checkpoint, and verify no duplicated completed tasks.</div><button class="btn btn-sm" type="button" data-route="recovery">Go to recovery lab</button></div>
          <div class="list-item"><div class="list-row"><span class="list-title">3. Present the report</span>${badge("download")}</div><div class="list-detail">Evidence links, failed operations, Sonar scope, and honest limitations.</div><button class="btn btn-sm" type="button" data-route="report">Go to report</button></div>
        </div>${alert("Demo video and feedback forms are manual judge-side items; the product does not record or fabricate them.", "")}`
      })}
    </div>`;
}

async function startAudit() {
  const select = $("audit-tirion");
  const useTirion = select ? asBooleanClient(select.value, true) : true;
  toast("Starting real audit pipeline…");
  const result = await post("/api/audit/start", { useTirion, resetWorkspace: true });
  if (!result.ok) throw new Error(result.error || "Could not start audit");
  toast(`Audit started: ${escapeHtml(result.jobId)}`, "ok");
  await loadPage(true);
}

function asBooleanClient(value, fallback) {
  const v = String(value).toLowerCase();
  if (["true", "1", "yes", "on"].includes(v)) return true;
  if (["false", "0", "no", "off"].includes(v)) return false;
  return fallback;
}

async function openApproval(repairId) {
  const proposal = (state.data.repairs?.proposals || []).find((p) => p.id === repairId);
  if (!proposal) throw new Error("Proposal no longer available; refresh the page.");
  openModal(`<h2>Approve repair</h2>
    <p><strong>${escapeHtml(proposal.title)}</strong> · risk ${escapeHtml(proposal.risk)}</p>
    ${alert(`<strong>Root cause:</strong> ${escapeHtml(proposal.rootCause)}<br><strong>Expected impact:</strong> ${escapeHtml(proposal.expectedImpact)}`, "")}
    ${coloredDiff(proposal.diff)}
    <label class="check" style="margin-top:14px"><input type="checkbox" id="approval-confirm" /> I have reviewed this diff and approve applying it to the isolated demo workspace.</label>
    <div class="modal-actions"><button class="btn" type="button" data-action="close-modal">Cancel</button><button class="btn btn-primary" type="button" data-action="apply-confirm" data-repair="${safeAttr(repairId)}">Confirm approval & apply</button></div>`);
}

async function runAction(action, target) {
  switch (action) {
    case "close-modal": return closeModal();
    case "start-audit": return startAudit().catch((e) => toast(escapeHtml(e.message), "error"));
    case "reset-audit": {
      const result = await post("/api/audit/reset", {});
      toast(result.ok ? "Audit state reset." : escapeHtml(result.error || "Reset failed"), result.ok ? "ok" : "error");
      return loadPage(true);
    }
    case "refresh-integrations": return loadPage(true);
    case "refresh-agents": return loadPage(true);
    case "refresh-sonar": {
      const result = await post("/api/sonar", {});
      toast(result.ok ? `Sonar data refreshed at ${fmtTime(result.fetchedAt)}` : escapeHtml(result.error || "Sonar unavailable"), result.ok ? "ok" : "error");
      return loadPage(true);
    }
    case "verify-tirion": {
      openModal(`<h2>Verify live Tirion</h2><p>This creates a real headless Tirion session with a fixed, harmless prompt. It is not run automatically.</p><div id="tirion-verify-result">${alert("Waiting for CLI…", "warn")}</div><div class="modal-actions"><button class="btn" type="button" data-action="close-modal">Close</button></div>`);
      try {
        const result = await post("/api/integrations/tirion/verify", { prompt: "Reply with exactly: NIGHT_SHIFT_TIRION_OK" });
        $("tirion-verify-result").innerHTML = alert(`<strong>${result.ok ? "Session completed" : "No success claimed"}</strong><br>Session: ${escapeHtml(result.sessionId || "—")}<br>Provider: ${escapeHtml(result.provider || "—")} · Model: ${escapeHtml(result.model || "—")}<br>Duration: ${valueOrDash(result.durationMs ? `${result.durationMs}ms` : null)}<br>${escapeHtml(result.honestStatus || result.error || "")}`, result.ok ? "ok" : "error");
      } catch (error) {
        $("tirion-verify-result").innerHTML = alert(escapeHtml(error.message), "error");
      }
      return;
    }
    case "full-scan": {
      toast("Running full repository scan (npm registry checks may take a moment)…");
      const result = await post("/api/repository/scan", {});
      toast(`Full scan finished: ${result.findings?.length || 0} findings`, "ok");
      return loadPage(true);
    }
    case "apply-open": return openApproval(target.dataset.repair);
    case "apply-confirm": {
      const checkbox = $("approval-confirm");
      if (!checkbox?.checked) {
        toast("You must check the approval box before a patch is applied.", "error");
        return;
      }
      const repairId = target.dataset.repair;
      closeModal();
      toast(`Applying ${escapeHtml(repairId)} with verification and rollback guards…`);
      const result = await post("/api/repairs/apply", { repairId, approved: true });
      toast(result.ok ? `${escapeHtml(repairId)} verified. Report finalized.` : `${escapeHtml(repairId)} rolled back: ${escapeHtml(result.reason || "verification failed")}`, result.ok ? "ok" : "error");
      return loadPage(true);
    }
    case "rollback": {
      const result = await post("/api/repairs/rollback", { repairId: target.dataset.repair });
      toast(result.ok ? "Rollback restored the original files." : escapeHtml(result.error || "Rollback failed"), result.ok ? "ok" : "error");
      return loadPage(true);
    }
    case "reset-repairs":
    case "demo-reset": {
      const endpoint = action === "demo-reset" ? "/api/demo/reset" : "/api/repairs/reset";
      const result = await post(endpoint, {});
      toast(result.ok ? "Isolated demo workspace reset." : escapeHtml(result.error || "Reset failed"), result.ok ? "ok" : "error");
      return loadPage(true);
    }
    case "recovery-start": {
      const crashAfter = $("crash-after")?.value || "2";
      const result = await post("/api/recovery/start", { crashAfter: Number(crashAfter) });
      toast(result.ok ? "Recovery demo started. The CLI will interrupt and resume." : escapeHtml(result.error || "Could not start recovery demo"), result.ok ? "ok" : "error");
      setTimeout(() => loadPage(true), 1200);
      return;
    }
    case "replay-filter": {
      state.replayFilter = target.dataset.source || "all";
      state.replayIndex = null;
      return renderReplay();
    }
    case "replay-play": {
      const filtered = state.replayFilter === "all" ? (state.data.replay?.events || []) : (state.data.replay?.events || []).filter((e) => e.source === state.replayFilter);
      state.replayIndex = 0;
      if (state.replayTimer) clearInterval(state.replayTimer);
      state.replayTimer = setInterval(() => {
        state.replayIndex = Math.min(filtered.length, (state.replayIndex || 0) + 1);
        if (state.route !== "replay" || state.replayIndex >= filtered.length) {
          clearInterval(state.replayTimer);
          state.replayTimer = null;
        }
        if (state.route === "replay") renderReplay();
      }, 320);
      return renderReplay();
    }
    case "replay-pause": {
      if (state.replayTimer) clearInterval(state.replayTimer);
      state.replayTimer = null;
      return renderReplay();
    }
    case "replay-all": {
      if (state.replayTimer) clearInterval(state.replayTimer);
      state.replayTimer = null;
      state.replayIndex = null;
      return renderReplay();
    }
    case "report-download": {
      window.location.href = "/api/report/download";
      return;
    }
    case "report-print": {
      window.print();
      return;
    }
    default:
      return;
  }
}

document.addEventListener("click", async (event) => {
  const modalClose = event.target.closest("[data-action='close-modal']");
  const routeButton = event.target.closest("[data-route]");
  const globalButton = event.target.closest("[data-global]");
  const actionButton = event.target.closest("[data-action]");

  if (modalClose) {
    event.preventDefault();
    closeModal();
    return;
  }
  if (routeButton) {
    event.preventDefault();
    setRoute(routeButton.dataset.route);
    return;
  }
  if (globalButton) {
    event.preventDefault();
    if (globalButton.dataset.global === "refresh") await loadPage(true);
    return;
  }
  if (actionButton) {
    event.preventDefault();
    try {
      await runAction(actionButton.dataset.action, actionButton);
    } catch (error) {
      toast(escapeHtml(error.message), "error");
    }
  }
});

document.addEventListener("change", async (event) => {
  if (event.target.id === "filter-severity") {
    state.repoFilter.severity = event.target.value;
    renderRepository();
  } else if (event.target.id === "filter-trust") {
    state.repoFilter.trust = event.target.value;
    renderRepository();
  } else if (event.target.id === "security-trust") {
    state.securityFilter.trust = event.target.value;
    renderSecurity();
  }
});

$("modal-root").addEventListener("click", (event) => {
  if (event.target === $("modal-root")) closeModal();
});

window.addEventListener("hashchange", () => setRoute(parseHash(), false));

setInterval(() => {
  if (document.visibilityState !== "visible" || !$("modal-root").hidden) return;
  if (["command", "repairs", "recovery", "agents"].includes(state.route)) loadPage(false);
}, 8000);

setInterval(() => {
  $("footer-clock").textContent = new Date().toLocaleTimeString();
}, 1000);
$("footer-clock").textContent = new Date().toLocaleTimeString();

api("/api/health").then((health) => {
  $("sidebar-dot").className = "dot ok";
  $("sidebar-status").textContent = health.ok ? "Runtime online" : "Runtime unavailable";
}).catch(() => {
  $("sidebar-dot").className = "dot error";
  $("sidebar-status").textContent = "Runtime offline";
});

setRoute(parseHash(), false);
