import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { parseJsonLines, redactText, runCommand, truncateText } from "./util.mjs";

const DEFAULT_PROMPT = "Reply with exactly: NIGHT_SHIFT_TIRION_OK";
const SESSION_ID_PATTERN = /sess_[a-f0-9]{8,}/i;

let verificationInFlight = false;

export function resolveTirionBin(env = process.env) {
  if (env.TIRION_BIN) return env.TIRION_BIN;
  if (process.platform === "win32" && env.LOCALAPPDATA) {
    const local = join(env.LOCALAPPDATA, "Programs", "tirion", "tirion.exe");
    if (existsSync(local)) return local;
  }
  return process.platform === "win32" ? "tirion.exe" : "tirion";
}

function argsWithWorkspace(workspace, args) {
  return ["-C", workspace, ...args];
}

async function tirionExec(bin, args, { cwd, timeoutMs = 15000, env } = {}) {
  const result = await runCommand(bin, args, { cwd, timeoutMs, env, maxOutput: 150000 });
  return {
    ...result,
    unavailable: Boolean(result.error && /ENOENT|not found/i.test(result.error)),
    safeError: result.error ? redactText(result.error) : null
  };
}

export function parseVersion(text) {
  const match = String(text || "").match(/tirion\s+([0-9][^\s]*)/i);
  return match ? match[1] : null;
}

export function parseProvidersList(text) {
  const providers = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    if (!/^[a-z0-9_-]/i.test(line.trim())) continue;
    const parts = line.trim().split(/\s{2,}/).map((p) => p.trim()).filter(Boolean);
    if (parts.length < 2) continue;
    const name = parts[0].replace(/\s*\(.*\)$/, "");
    const status = parts[1];
    providers.push({
      name,
      configured: /^\+\s*ok/i.test(status) || /\bok\b/i.test(status),
      status: /^\+\s*ok/i.test(status) || /\bok\b/i.test(status) ? "configured" : "not configured"
    });
  }
  return providers;
}

export function parseSessionsList(text, limit = 8) {
  const sessions = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    const id = line.match(/(sess_[a-f0-9]{8,})/i)?.[1];
    if (!id) continue;
    const parts = line.trim().split(/\s{2,}/).map((p) => p.trim()).filter(Boolean);
    const status = parts[1] || "unknown";
    const started = parts[2] || "—";
    const branch = parts[3] || "—";
    const provider = parts[4] || "—";
    const events = Number(parts[5]) || 0;
    const task = parts.slice(6).join(" ") || "—";
    sessions.push({
      id,
      status,
      started,
      branch,
      provider,
      events,
      task: truncateText(task, 160)
    });
  }
  return sessions.slice(0, limit);
}

export function parseSessionShow(text) {
  const out = {};
  for (const line of String(text || "").split(/\r?\n/)) {
    const match = line.match(/^\s{2}([a-z][a-z0-9 ]*?)\s{2,}(.*)$/i);
    if (!match) continue;
    const key = match[1].trim().toLowerCase().replace(/\s+/g, "_");
    out[key] = match[2].trim();
  }
  return {
    status: out.status || null,
    started: out.started || null,
    ended: out.ended || null,
    providerProfile: out.provider_profile || null,
    vendor: out.vendor || null,
    model: out.model || null,
    mode: out.mode || null,
    events: Number(out.events) || 0,
    eventWarnings: Number(out.event_warnings) || 0,
    redactions: Number(out.redactions) || 0,
    cost: out.cost || null,
    callPricing: out.call_pricing || null,
    resume: out.resume || null,
    firstTask: out.first_task || null,
    summary: out.summary || null,
    id: out.id || null
  };
}

export function parseResultJson(text) {
  const objects = parseJsonLines(text);
  return objects.length ? objects[objects.length - 1] : null;
}

async function readConfigValue(bin, workspace, key, env) {
  const result = await tirionExec(
    bin,
    argsWithWorkspace(workspace, ["config", "show", key, "--json"]),
    { timeoutMs: 10000, env }
  );
  const parsed = parseJsonLines(result.stdout)[0];
  const value = parsed?.data?.value;
  if (!value || value === "—" || value === "-") return null;
  return { value: String(value), source: parsed?.data?.source || null };
}

export async function getTirionStatus({ workspace, env = process.env } = {}) {
  const checkedAt = new Date().toISOString();
  const bin = resolveTirionBin(env);
  const errors = [];

  const [versionResult, providersResult, roleResult, sessionsResult] = await Promise.all([
    tirionExec(bin, ["--version"], { timeoutMs: 8000, env }),
    tirionExec(bin, ["providers", "list"], { timeoutMs: 12000, env }),
    tirionExec(bin, argsWithWorkspace(workspace, ["config", "show", "roles.build", "--json"]), {
      timeoutMs: 10000,
      env
    }),
    tirionExec(bin, argsWithWorkspace(workspace, ["sessions", "list"]), {
      timeoutMs: 12000,
      env
    })
  ]);

  if (!versionResult.ok) {
    errors.push(versionResult.safeError || versionResult.stderr?.trim() || "Tirion version check failed");
    return {
      ok: false,
      available: false,
      cli: { command: "tirion", version: null },
      authentication: { configured: false, providers: [] },
      buildRole: { role: null, profile: null, baseModel: null, source: null },
      recentSessions: [],
      headlessReady: false,
      honestStatus: "Tirion CLI is unavailable on this machine. Live orchestration is not verified; Night Shift falls back to its deterministic pipeline.",
      errors: errors.map((e) => truncateText(redactText(e), 240)),
      checkedAt,
      evidence: []
    };
  }

  const version = parseVersion(versionResult.stdout) || parseVersion(versionResult.stderr);
  const providers = parseProvidersList(providersResult.stdout);
  const configuredProviders = providers.filter((p) => p.configured);
  const sessions = parseSessionsList(sessionsResult.stdout);
  const role = parseJsonLines(roleResult.stdout)[0]?.data?.value;
  const roleSource = parseJsonLines(roleResult.stdout)[0]?.data?.source;
  let buildRole = { role: null, profile: null, baseModel: null, source: roleSource || null };

  if (role && role !== "—" && role !== "-") {
    const [modelResult, profileResult] = await Promise.all([
      readConfigValue(bin, workspace, `model_profiles.${role}.base_model`, env),
      readConfigValue(bin, workspace, `model_profiles.${role}.provider_profile`, env)
    ]);
    buildRole = {
      role: String(role),
      profile: profileResult?.value || null,
      baseModel: modelResult?.value || null,
      source: modelResult?.source || roleSource || null
    };
  }

  const headlessReady = configuredProviders.length > 0;
  const completedSessions = sessions.filter((s) => s.status === "completed").length;
  const honestStatus = headlessReady
    ? `Tirion CLI ${version || "installed"} is available; ${configuredProviders.map((p) => p.name).join(", ")} authentication configured${buildRole.baseModel ? `; Build role uses ${buildRole.baseModel}` : ""}. ${completedSessions} completed session(s) in recent history.`
    : `Tirion CLI ${version || "installed"} is available but no provider is configured. Headless orchestration is unavailable until sign-in.`;

  return {
    ok: true,
    available: true,
    cli: { command: "tirion", version },
    authentication: {
      configured: headlessReady,
      providers: configuredProviders.map((p) => p.name),
      providerCount: configuredProviders.length
    },
    buildRole,
    recentSessions: sessions,
    headlessReady,
    completedSessions,
    honestStatus,
    errors: errors.map((e) => truncateText(redactText(e), 240)),
    checkedAt,
    evidence: [
      "tirion --version",
      "tirion providers list",
      "tirion config show roles.build --json",
      "tirion sessions list"
    ]
  };
}

/**
 * Performs a real paid-capable headless Tirion turn. Only call this from an
 * explicit user action; never on page load.
 */
export async function verifyTirionHeadless({
  workspace,
  env = process.env,
  prompt = DEFAULT_PROMPT,
  timeoutSec = Number(env.NIGHT_SHIFT_TIRION_TIMEOUT || 45)
} = {}) {
  if (verificationInFlight) {
    return {
      ok: false,
      status: "busy",
      error: "A Tirion verification call is already running.",
      honestStatus: "Tirion verification is already running; no second session was created.",
      verifiedAt: new Date().toISOString()
    };
  }
  verificationInFlight = true;
  const verifiedAt = new Date().toISOString();
  const startedAt = Date.now();
  const bin = resolveTirionBin(env);
  const safePrompt = truncateText(String(prompt || DEFAULT_PROMPT), 1200);

  try {
    const result = await tirionExec(
      bin,
      argsWithWorkspace(workspace, [
        "--access",
        "workspace",
        "--timeout",
        String(Math.max(10, Math.min(180, Number(timeoutSec) || 45))),
        "--format",
        "result-json",
        "--quiet",
        "--prompt",
        safePrompt
      ]),
      { timeoutMs: (Math.max(10, Number(timeoutSec) || 45) + 20) * 1000, env }
    );

    if (result.unavailable) {
      return {
        ok: false,
        status: "unavailable",
        error: "Tirion CLI not found. No live session was created.",
        honestStatus: "Tirion CLI not found; no live session was created and no success is claimed.",
        verifiedAt,
        durationMs: Date.now() - startedAt
      };
    }

    const combined = `${result.stdout}\n${result.stderr}`;
    const sessionId = parseResultJson(result.stdout)?.session_id || combined.match(SESSION_ID_PATTERN)?.[1] || null;
    const json = parseResultJson(result.stdout);
    const status = json?.outcome?.status || (result.ok ? "completed" : "failed");
    const pricing = Array.isArray(json?.usage?.pricing_status) ? json.usage.pricing_status[0] : null;
    const provider =
      (typeof json?.provider === "string" ? json.provider : json?.provider?.name) ||
      pricing?.provider ||
      null;
    const model = json?.configured_model || json?.model || pricing?.model || null;

    let session = null;
    if (sessionId) {
      const show = await tirionExec(
        bin,
        argsWithWorkspace(workspace, ["sessions", "show", sessionId]),
        { timeoutMs: 12000, env }
      );
      if (show.ok) session = parseSessionShow(show.stdout);
    }

    const verified = status === "completed" && result.code === 0;
    const errorText = verified
      ? null
      : truncateText(
          redactText(
            json?.error?.message ||
              json?.incomplete?.reason ||
              result.stderr ||
              result.safeError ||
              `Tirion exited with code ${result.code ?? "unknown"}`
          ),
          400
        );

    return {
      ok: verified,
      status: verified ? "completed" : status === "cancelled" ? "cancelled" : "failed",
      sessionId: sessionId || session?.id || null,
      provider: session?.vendor || provider,
      model: session?.model || model,
      cost: session?.cost || null,
      callPricing: session?.callPricing || null,
      exitCode: result.code,
      timedOut: result.timedOut || status === "cancelled" && result.timedOut,
      durationMs: Date.now() - startedAt,
      eventCount: session?.events || 0,
      sessionSummary: session?.summary || truncateText(safePrompt, 200),
      error: errorText,
      prompt: truncateText(safePrompt, 200),
      evidence: sessionId
        ? `Real headless Tirion session ${sessionId} retrieved with 'tirion sessions show'.`
        : "No session id was returned by the CLI.",
      verifiedAt,
      honestStatus: verified
        ? "A real headless Tirion session completed successfully."
        : "Tirion did not complete the headless call; no success is claimed."
    };
  } finally {
    verificationInFlight = false;
  }
}

/**
 * Orchestration step used by the audit pipeline. The prompt asks the real
 * Tirion agent to order the deterministic repairs; the reply is recorded as
 * evidence but never treated as a code change.
 */
export async function orchestrateWithTirion({
  workspace,
  env = process.env,
  findings = [],
  repairs = [],
  timeoutSec = Number(env.NIGHT_SHIFT_TIRION_TIMEOUT || 45)
} = {}) {
  const findingLines = findings
    .slice(0, 10)
    .map((f, i) => `${i + 1}. [${f.trust}/${f.severity}] ${f.type}: ${f.title || f.name || f.file || "finding"}`)
    .join("\n");
  const repairLines = repairs
    .slice(0, 10)
    .map((r, i) => `${i + 1}. ${r.title || r.id}`)
    .join("\n");
  const prompt = [
    "You are the orchestrator for Night Shift, a safe overnight engineering pipeline.",
    "Do not use tools and do not modify any files.",
    "Using only the information below, reply in two sentences with the safest order to process the deterministic repairs and one risk to watch.",
    "",
    `Findings:\n${findingLines || "(none)"}`,
    "",
    `Proposed safe repairs:\n${repairLines || "(none)"}`
  ].join("\n");

  const result = await verifyTirionHeadless({ workspace, env, prompt, timeoutSec });
  return {
    ...result,
    role: "workflow-orchestration",
    handoff: "tirion → omega",
    decisionSource: result.ok ? "real-tirion-session" : "deterministic-fallback"
  };
}

export function tirionBinaryLabel(bin = resolveTirionBin()) {
  return basename(bin);
}
