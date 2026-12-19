import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const problems = [];

function read(relative) {
  const full = join(root, relative);
  if (!existsSync(full)) {
    problems.push(`Missing required file: ${relative}`);
    return "";
  }
  return readFileSync(full, "utf8").replace(/^\uFEFF/, "");
}

const sourceFiles = [
  "src/agents.mjs",
  "src/audit.mjs",
  "src/night-shift.mjs",
  "src/repair.mjs",
  "src/recovery.mjs",
  "src/report.mjs",
  "src/scanners.mjs",
  "src/server.mjs",
  "src/sonar.mjs",
  "src/tirion.mjs",
  "src/util.mjs",
  "ui/app.js"
];

const allText = sourceFiles.map(read).join("\n");
const secretPatterns = [
  [/AIza[0-9A-Za-z\-_]{10,}/, "Google API key literal"],
  [/sk-[A-Za-z0-9_-]{12,}/, "OpenAI-style key literal"],
  [/gh[pousr]_[A-Za-z0-9]{20,}/, "GitHub token literal"],
  [/squ_[A-Za-z0-9]{16,}/, "Sonar token literal"]
];
for (const [pattern, label] of secretPatterns) {
  if (pattern.test(allText)) problems.push(`Secret-like value found in source: ${label}`);
}

const codeOnly = allText.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g, "");
if (/\beval\s*\(/.test(codeOnly)) problems.push("eval() is not allowed in source or UI code.");
if (/\bauth\s+status\b/i.test(read("ui/app.js"))) problems.push("Raw Tirion auth status must not be exposed in the browser.");

const agents = read("src/agents.mjs");
if (!agents.includes("createOmega")) problems.push("src/agents.mjs must keep createOmega() as the app entry point.");
if (!agents.includes("app.run")) problems.push("Omega agents must execute through app.run().");
if (!agents.includes("night-auditor") || !agents.includes("morning-reporter")) problems.push("Both required Omega agents must remain registered.");

const state = read("src/state.mjs");
if (!state.includes("saveState")) problems.push("Checkpoint saving in src/state.mjs must remain available.");

const sonarConfig = read("sonar-project.properties");
if (!sonarConfig.includes("sonar.sources=src")) problems.push("sonar.sources must remain src.");
if (!sonarConfig.includes("sonar.tests=tests")) problems.push("sonar.tests must remain tests.");

const server = read("src/server.mjs");
const requiredRoutes = [
  "/api/health",
  "/api/demo",
  "/api/live",
  "/api/overview",
  "/api/integrations",
  "/api/integrations/tirion/verify",
  "/api/sonar",
  "/api/agents",
  "/api/repository",
  "/api/repository/scan",
  "/api/security",
  "/api/repairs",
  "/api/repairs/apply",
  "/api/repairs/rollback",
  "/api/repairs/reset",
  "/api/audit/status",
  "/api/audit/start",
  "/api/audit/events",
  "/api/recovery/status",
  "/api/recovery/start",
  "/api/recovery/history",
  "/api/replay",
  "/api/report",
  "/api/report/download",
  "/api/demo/reset"
];
for (const route of requiredRoutes) {
  if (!server.includes(`"${route}"`)) problems.push(`Missing API route: ${route}`);
}

const ui = read("ui/index.html");
if (!ui.includes("/styles.css") || !ui.includes("/app.js")) problems.push("UI entry point must reference styles.css and app.js.");
const app = read("ui/app.js");
const routeIds = ["command", "integrations", "agents", "repository", "security", "repairs", "recovery", "replay", "report", "demo"];
for (const id of routeIds) {
  if (!app.includes(`id: "${id}"`)) problems.push(`Missing UI route: ${id}`);
}
if (!app.includes("approval-confirm")) problems.push("Repair approval must require an explicit human confirmation.");
if (!app.includes("window.print")) problems.push("Report page must support print/PDF.");
if (!app.includes("/api/report/download")) problems.push("Report page must support download.");

const packageJson = JSON.parse(read("package.json"));
for (const script of ["start", "ui", "check", "test", "lint", "build"]) {
  if (!packageJson.scripts?.[script]) problems.push(`package.json is missing the ${script} script.`);
}

if (problems.length) {
  console.error("Lint failed:");
  for (const problem of problems) console.error(`- ${problem}`);
  process.exit(1);
}

console.log(`Lint passed: ${sourceFiles.length} source files, ${requiredRoutes.length} API routes, ${routeIds.length} UI pages.`);
