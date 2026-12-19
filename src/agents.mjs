import { agent, createOmega, createProviderFromModel } from "@future-agi/omega-core";

const OFFLINE_PROVIDER_ID = "nightshift-offline";
const OFFLINE_MODEL = `${OFFLINE_PROVIDER_ID}:planner`;

export const PLANNER_ID = "night-auditor";
export const REPORTER_ID = "morning-reporter";

const GEMINI_MODEL_PREFERENCE = [
  "gemini-2.5-flash",
  "gemini-2.0-flash",
  "gemini-2.0-flash-lite",
  "gemini-1.5-flash"
];

function hasGeminiKey() {
  return Boolean(process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY);
}

function normalizeGeminiModel(model) {
  const m = String(model || "").trim();
  if (!m) return "";
  if (m.includes(":")) return m;
  return `google:${m}`;
}

async function listGeminiModels() {
  const key = process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY;
  if (!key) return [];
  const url = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Gemini model list failed (${res.status})`);
  const data = await res.json();
  return (data.models || [])
    .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes("generateContent"))
    .map((m) => String(m.name || "").replace(/^models\//, ""))
    .filter(Boolean);
}

async function pickGeminiModel() {
  const models = await listGeminiModels();
  for (const preferred of GEMINI_MODEL_PREFERENCE) {
    if (models.includes(preferred)) return normalizeGeminiModel(preferred);
  }
  const fallback = models.find((m) => m.startsWith("gemini-") && !m.includes("pro-exp") && !m.includes("deprecated"));
  if (fallback) return normalizeGeminiModel(fallback);
  throw new Error("No compatible Gemini model found for generateContent.");
}

async function verifyProvider(provider) {
  const result = await provider.generate({
    messages: [{ role: "user", content: "Reply with OK only." }]
  });
  const text = typeof result?.content === "string" ? result.content.trim() : "";
  if (!text) throw new Error("Provider connectivity check returned empty response.");
  return true;
}

/**
 * Deterministic provider for the no-API-key demo path.
 * It keeps the hackathon demo reproducible while still running through Omega.
 */
function offlineProvider() {
  return {
    id: OFFLINE_MODEL,
    supports: ["text", "tool-calls", "json-mode"],
    generate: async (request) => {
      const messages = request.messages || [];
      const lastUser = [...messages].reverse().find((message) => message.role === "user");
      const raw = lastUser?.content;
      const text = typeof raw === "string" ? raw : JSON.stringify(raw ?? "");

      if (text.includes("Return ONLY JSON")) {
        const match = text.match(/FINDINGS_JSON:\n([\s\S]*)$/);
        let findings = [];
        try {
          findings = match ? JSON.parse(match[1]) : [];
        } catch {
          findings = [];
        }

        const tasks = findings.slice(0, 12).map((finding, index) => {
          const id = `task-${index + 1}`;
          if (finding.type === "outdated_dep") {
            return {
              id,
              kind: "report_outdated_dep",
              title: `Review outdated dependency ${finding.name}`,
              target: finding.name,
              detail: `${finding.name} is ${finding.current} (wanted ${finding.wanted}, latest ${finding.latest})`
            };
          }
          if (finding.type === "vulnerability") {
            return {
              id,
              kind: "report_vulnerability",
              title: `Review vulnerability in ${finding.name}`,
              target: finding.name,
              detail: `${finding.name} severity ${finding.severity}`
            };
          }
          if (finding.type === "todo") {
            return {
              id,
              kind: "report_todo",
              title: `Triage ${finding.tag} in ${finding.file}:${finding.line}`,
              target: `${finding.file}:${finding.line}`,
              detail: finding.text
            };
          }
          if (finding.type === "missing_script") {
            return {
              id,
              kind: "report_missing_script",
              title: `Add missing ${finding.name} script`,
              target: finding.name,
              detail: finding.note
            };
          }
          if (finding.type === "sonar_issue") {
            return {
              id,
              kind: "report_sonar_issue",
              title: `Review Sonar issue ${finding.key || finding.rule}`,
              target: finding.key || finding.rule,
              detail: finding.message
            };
          }
          return {
            id,
            kind: "report_generic",
            title: `Review finding ${index + 1}`,
            target: finding.name || "unknown",
            detail: JSON.stringify(finding).slice(0, 160)
          };
        });

        return { content: JSON.stringify({ tasks }) };
      }

      return {
        content:
          "Night Shift offline mode: scan complete. " +
          "Review the morning report for details."
      };
    }
  };
}

export function resolveModelConfig() {
  const explicit = (process.env.OMEGA_MODEL || "").trim();
  if (explicit) return { model: explicit, offline: false, source: "OMEGA_MODEL" };
  return { model: OFFLINE_MODEL, offline: true, source: "offline-default" };
}

export async function resolveRuntimeConfig(cliModel = "") {
  const explicit = String(cliModel || process.env.OMEGA_MODEL || "").trim();
  if (explicit) {
    const model = normalizeGeminiModel(explicit);
    return { model, offline: false, source: cliModel ? "cli" : "OMEGA_MODEL" };
  }

  if (hasGeminiKey()) {
    const model = await pickGeminiModel();
    return { model, offline: false, source: "google-gemini-auto" };
  }

  return { model: OFFLINE_MODEL, offline: true, source: "offline-default" };
}

export function createAgents(model) {
  const planner = agent({
    id: PLANNER_ID,
    name: "Night Auditor",
    instructions:
      "You are the Night Auditor. You receive raw repository maintenance findings. " +
      "Return a compact JSON object with a 'tasks' array. Each task has id, kind, title, target, detail. " +
      "Prioritize security/vulnerability items first, then outdated deps, then TODOs. " +
      "Do not invent findings that were not provided.",
    model
  });

  const reporter = agent({
    id: REPORTER_ID,
    name: "Morning Reporter",
    instructions:
      "You are the Morning Reporter. Write a short, honest, human-friendly morning summary (3-6 sentences) " +
      "based only on the provided state. Mention what was done, what failed, and what needs attention.",
    model
  });

  return { planner, reporter };
}

/**
 * One Omega application registry for both agents. This is the proof that the
 * submitted project runs on Omega, not just on a standalone script.
 */
export async function createOmegaApp(modelConfig) {
  const agents = createAgents(modelConfig.model);
  let providers;
  if (modelConfig.offline) {
    providers = [offlineProvider()];
  } else {
    const provider = createProviderFromModel(modelConfig.model);
    if (modelConfig.verify !== false) {
      await verifyProvider(provider);
    }
    providers = [provider];
  }

  const app = createOmega({
    providers,
    agents: [agents.planner, agents.reporter],
    defaultAgent: PLANNER_ID
  });

  return { app, agents, model: modelConfig.model, offline: Boolean(modelConfig.offline) };
}

export async function planTasksWithAgent(app, planner, findings) {
  const prompt =
    "Turn these findings into an actionable overnight task list. " +
    "Return ONLY JSON with shape: {\"tasks\":[{\"id\":\"task-1\",\"kind\":\"...\",\"title\":\"...\",\"target\":\"...\",\"detail\":\"...\"}]}. " +
    "Keep it small and safe.\n\nFINDINGS_JSON:\n" +
    JSON.stringify(findings, null, 2);

  const result = await app.run(PLANNER_ID, prompt);
  const text =
    typeof result?.content === "string"
      ? result.content
      : JSON.stringify(result?.content ?? {});

  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end === -1 || end < start) return [];

  try {
    const parsed = JSON.parse(text.slice(start, end + 1));
    const tasks = Array.isArray(parsed.tasks) ? parsed.tasks : [];
    return tasks.map((task, index) => ({
      id: String(task.id || `task-${index + 1}`),
      kind: String(task.kind || "report_generic"),
      title: String(task.title || `Task ${index + 1}`),
      target: String(task.target || ""),
      detail: String(task.detail || "")
    }));
  } catch {
    return [];
  }
}

export async function summarizeWithAgent(app, reporter, state) {
  const summary = {
    runId: state.runId,
    targetRepo: state.targetRepo,
    status: state.status,
    findingsCount: (state.findings || []).length,
    completedCount: (state.completedTasks || []).length,
    failedCount: (state.failedTasks || []).length,
    resumes: (state.history || []).filter((event) => event.event === "resumed").length,
    completed: (state.completedTasks || []).slice(-5).map((task) => task.title),
    failed: (state.failedTasks || []).slice(-5).map((task) => ({
      title: task.title,
      error: task.error
    }))
  };

  const prompt =
    "Summarize this night shift run for the morning report:\n" +
    JSON.stringify(summary, null, 2);

  try {
    const result = await app.run(REPORTER_ID, prompt);
    return typeof result?.content === "string" ? result.content.trim() : "";
  } catch (error) {
    return `Summary unavailable (${error.message}). See the structured report for details.`;
  }
}
