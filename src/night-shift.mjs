import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { createLogger } from "./log.mjs";
import { createInitialState, loadState, saveState, nowIso } from "./state.mjs";
import { scanAudit, scanMissingScripts, scanOutdatedDeps, scanSonarIssues, scanTodos, runRepoCheck, readPackageJson } from "./tools.mjs";
import {
  PLANNER_ID,
  REPORTER_ID,
  createOmegaApp,
  planTasksWithAgent,
  resolveModelConfig,
  resolveRuntimeConfig,
  summarizeWithAgent
} from "./agents.mjs";
import { writeMorningReport } from "./report.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function parseArgs(argv) {
  const args = {
    target: "./sample-repo",
    stateDir: "./state",
    runsDir: "./runs",
    reportsDir: "./reports",
    maxCycles: 12,
    cycleMinutes: 30,
    demo: false,
    crashAfter: 0, // number of task executions before simulating crash
    durationHours: null,
    model: ""
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--target") args.target = argv[++i];
    else if (a === "--state-dir") args.stateDir = argv[++i];
    else if (a === "--runs-dir") args.runsDir = argv[++i];
    else if (a === "--reports-dir") args.reportsDir = argv[++i];
    else if (a === "--max-cycles") args.maxCycles = Number(argv[++i]);
    else if (a === "--cycle-minutes") args.cycleMinutes = Number(argv[++i]);
    else if (a === "--duration-hours") args.durationHours = Number(argv[++i]);
    else if (a === "--demo") args.demo = true;
    else if (a === "--crash-after") args.crashAfter = Number(argv[++i]);
    else if (a === "--model") args.model = argv[++i];
    else if (a === "--help" || a === "-h") args.help = true;
  }
  if (args.durationHours) {
    args.maxCycles = Math.max(1, Math.ceil((args.durationHours * 60) / Math.max(1, args.cycleMinutes)));
  }
  if (args.demo) {
    args.cycleMinutes = 0.05; // 3 seconds between cycles in demo
    if (!argv.includes("--max-cycles") && !argv.includes("--duration-hours")) args.maxCycles = 1;
  }
  return args;
}

function printHelp() {
  console.log(`Night Shift - Omega agent crew for overnight repo maintenance

Usage:
  node src/index.mjs [options]

Options:
  --target <path>          Target repo to maintain (default: ./sample-repo)
  --state-dir <path>       State directory (default: ./state)
  --runs-dir <path>        Run logs directory (default: ./runs)
  --reports-dir <path>     Morning reports directory (default: ./reports)
  --max-cycles <n>         Number of maintenance cycles (default: 12)
  --cycle-minutes <n>      Minutes between cycles (default: 30)
  --duration-hours <n>     Convenience: total hours to run (computes cycles)
  --demo                   Fast demo mode (1 short cycle)
  --crash-after <n>        Simulate a crash after N task executions (for pull-the-plug demo)
  --model <id>             Model id (e.g. google:gemini-2.5-flash). Optional.
  --help                   Show this help

Environment:
  OMEGA_MODEL              Real model id, e.g. google:gemini-2.5-flash (optional)
  GOOGLE_API_KEY           Gemini API key (or GEMINI_API_KEY)
  OPENAI_API_KEY / etc.    Provider key for other model vendors
  SONARQUBE_URL            Optional SonarQube base URL
  SONARQUBE_TOKEN          Optional SonarQube token
  SONARQUBE_PROJECT_KEY    Optional SonarQube project key
`);
}

function makeTaskKey(task) {
  return `${task.kind}::${task.target}::${task.title}`;
}

async function executeTask(task, state, logger) {
  // Safe, demo-friendly "execution": record/triage the task and optionally run checks.
  // We intentionally avoid destructive auto-edits; we produce actionable report items.
  if (task.kind === "report_outdated_dep") {
    return { ok: true, detail: `Flagged for update review (${task.target}). Suggested: npm install ${task.target}@latest (after tests).` };
  }
  if (task.kind === "report_vulnerability") {
    return { ok: true, detail: `Flagged vulnerability for review (${task.target}). Suggested: npm audit fix / upgrade dependency.` };
  }
  if (task.kind === "report_todo") {
    return { ok: true, detail: `Triaged TODO/FIXME (${task.target}) into morning report.` };
  }
  if (task.kind === "report_missing_script") {
    return { ok: true, detail: `Flagged missing script (${task.target}). Suggested: add a ${task.target} script to package.json.` };
  }
  if (task.kind === "report_sonar_issue") {
    return { ok: true, detail: `Flagged SonarQube issue (${task.target}) for remediation.` };
  }
  return { ok: true, detail: `Recorded finding (${task.target || task.title}).` };
}

export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) {
    printHelp();
    return;
  }

  const targetRepo = resolve(args.target);
  const stateDir = resolve(args.stateDir);
  const runsDir = resolve(args.runsDir);
  const reportsDir = resolve(args.reportsDir);

  if (!existsSync(targetRepo)) {
    throw new Error(`Target repo not found: ${targetRepo}`);
  }

  let state = loadState(stateDir);
  const resumed = Boolean(state && state.status === "running");
  if (!state) {
    state = createInitialState({
      targetRepo,
      maxCycles: args.maxCycles,
      cycleMinutes: args.cycleMinutes,
      demo: args.demo
    });
    state = saveState(stateDir, state);
  } else {
    // Keep CLI args as source of truth for limits when restarting.
    state.maxCycles = args.maxCycles;
    state.cycleMinutes = args.cycleMinutes;
    state.demo = args.demo;
    state.status = "running";
  }

  const logger = createLogger({ runsDir, runId: state.runId });
  logger.info("Night Shift starting", { targetRepo, resumed, runId: state.runId, pid: process.pid });
  console.log("");
  console.log("🌙  NIGHT SHIFT — Omega agent crew");
  console.log("   Repo maintenance while you sleep");
  console.log(`   Run: ${state.runId}`);
  console.log(`   Log: ${logger.file}`);
  console.log("");

  if (resumed) {
    const event = {
      event: "resumed",
      at: nowIso(),
      fromPhase: state.phase,
      fromTaskIndex: state.currentTaskIndex || 0,
      totalTasks: (state.tasks || []).length
    };
    state.history.push(event);
    state = saveState(stateDir, state);
    logger.warn("Resumed from previous saved state", event);
    console.log(`RESUME: continuing from phase=${state.phase} task=${state.currentTaskIndex}/${(state.tasks || []).length}`);
  } else {
    logger.info("Fresh run created", { phase: state.phase, cycle: state.cycle });
  }

  let modelConfig;
  try {
    modelConfig = await resolveRuntimeConfig(args.model);
  } catch (error) {
    logger.warn("Live model auto-selection failed; falling back to offline mode", { error: error.message });
    modelConfig = { ...resolveModelConfig(), source: "offline-fallback" };
  }
  logger.info("Model configuration", { ...modelConfig, hasGoogleKey: Boolean(process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY) });
  if (modelConfig.offline) {
    console.log("Model: offline deterministic planner (set OMEGA_MODEL or GOOGLE_API_KEY for a live Gemini model).");
  } else {
    console.log(`Model: ${modelConfig.model} (${modelConfig.source})`);
  }

  let app;
  let agents;
  try {
    ({ app, agents } = await createOmegaApp(modelConfig));
  } catch (error) {
    logger.warn("Live provider initialization failed; falling back to offline mode", { error: error.message, model: modelConfig.model });
    modelConfig = { ...resolveModelConfig(), source: "offline-fallback" };
    ({ app, agents } = await createOmegaApp(modelConfig));
    console.log("Model: offline deterministic planner (live provider unavailable).");
  }
  logger.info("Omega app ready", {
    agents: [PLANNER_ID, REPORTER_ID],
    model: modelConfig.model,
    offline: modelConfig.offline
  });

  let shuttingDown = false;
  const onSignal = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.warn("Received shutdown signal; saving state for resume", { signal, phase: state.phase, taskIndex: state.currentTaskIndex });
    state.status = "paused";
    state.lastError = `Interrupted by ${signal}`;
    state = saveState(stateDir, state);
    console.log(`PAUSED: state saved. Re-run the same command to resume from phase=${state.phase}.`);
    process.exit(0);
  };
  process.on("SIGINT", () => onSignal("SIGINT"));
  process.on("SIGTERM", () => onSignal("SIGTERM"));

  let taskExecutionsThisProcess = 0;

  while (state.cycle <= state.maxCycles) {
    logger.step(`Cycle ${state.cycle} phase=${state.phase}`);

    if (state.phase === "scan") {
      logger.info("Scanning target repo", { targetRepo: state.targetRepo });
      const scans = [
        await scanOutdatedDeps(state.targetRepo),
        await scanAudit(state.targetRepo),
        scanTodos(state.targetRepo),
        scanMissingScripts(state.targetRepo),
        await scanSonarIssues()
      ];
      state.findings = scans.flatMap((s) => s.items || []);
      state.scanSummary = scans.map(({ name, ok, note, items }) => ({ name, ok, note, count: (items || []).length }));
      state.lastCompletedStep = "scan";
      state.phase = "plan";
      state.currentTaskIndex = 0;
      state.tasks = [];
      state = saveState(stateDir, state);
      logger.info("Scan complete", { findings: state.findings.length, scans: state.scanSummary });
      continue;
    }

    if (state.phase === "plan") {
      logger.info("Planner agent building task list", { findings: state.findings.length });
      let tasks = [];
      try {
        tasks = await planTasksWithAgent(app, agents.planner, state.findings);
      } catch (error) {
        logger.error("Planner agent failed; falling back to deterministic tasks", { error: error.message });
      }
      if (!tasks.length) {
        // Deterministic fallback
        tasks = (state.findings || []).slice(0, 12).map((f, i) => ({
          id: `task-${i + 1}`,
          kind: f.type === "outdated_dep" ? "report_outdated_dep" :
                f.type === "vulnerability" ? "report_vulnerability" :
                f.type === "todo" ? "report_todo" :
                f.type === "missing_script" ? "report_missing_script" :
                f.type === "sonar_issue" ? "report_sonar_issue" : "report_generic",
          title: `Handle ${f.type}: ${f.name || f.file || f.key || i + 1}`,
          target: f.name || f.file || f.key || "",
          detail: f.message || f.text || f.note || ""
        }));
      }
      // Deduplicate against completed tasks from previous cycles.
      const doneKeys = new Set((state.completedTasks || []).map(makeTaskKey));
      state.tasks = tasks.filter((t) => !doneKeys.has(makeTaskKey(t)));
      state.currentTaskIndex = 0;
      state.lastCompletedStep = "plan";
      state.phase = state.tasks.length ? "execute" : "verify";
      state = saveState(stateDir, state);
      logger.info("Plan complete", { tasks: state.tasks.length });
      continue;
    }

    if (state.phase === "execute") {
      const total = state.tasks.length;
      if (state.currentTaskIndex >= total) {
        state.phase = "verify";
        state.lastCompletedStep = "execute";
        state = saveState(stateDir, state);
        logger.info("Execution phase complete", { completed: state.completedTasks.length, failed: state.failedTasks.length });
        continue;
      }

      const task = state.tasks[state.currentTaskIndex];
      logger.step(`Executing task ${state.currentTaskIndex + 1}/${total}`, { id: task.id, title: task.title, kind: task.kind });

      // Pull-the-plug demo hook: simulate a sudden crash after N task executions.
      if (args.crashAfter > 0 && taskExecutionsThisProcess >= args.crashAfter) {
        logger.error("Simulated crash (pull-the-plug demo). Exiting without cleanup.", {
          taskExecutionsThisProcess,
          crashAfter: args.crashAfter,
          nextTask: task.title
        });
        console.error("SIMULATED CRASH: process exiting mid-job. Re-run the same command to resume.");
        process.exit(2);
      }

      let result;
      try {
        result = await executeTask(task, state, logger);
      } catch (error) {
        result = { ok: false, detail: "", error: error.message };
      }

      taskExecutionsThisProcess++;
      const record = { ...task, at: nowIso(), detail: result.detail || task.detail, error: result.error || null };
      if (result.ok) state.completedTasks.push(record);
      else state.failedTasks.push(record);

      state.currentTaskIndex += 1;
      state.lastCompletedStep = `task:${task.id}`;
      state = saveState(stateDir, state);
      logger.info(result.ok ? "Task completed" : "Task failed", { id: task.id, title: task.title, ok: result.ok, detail: result.detail, error: result.error });

      // Small delay to make logs/demo readable.
      await sleep(args.demo ? 500 : 1000);
      continue;
    }

    if (state.phase === "verify") {
      logger.info("Running verification checks");
      const pkg = readPackageJson(state.targetRepo);
      const checks = [];
      const scripts = pkg?.scripts || {};
      if (scripts.test) checks.push("npm run test --if-present");
      if (scripts.lint) checks.push("npm run lint --if-present");
      // Always do a lightweight sanity check.
      checks.push("node -e \"console.log('night-shift verify ok')\"");

      for (const command of checks) {
        const started = nowIso();
        const r = await runRepoCheck(state.targetRepo, command);
        const entry = { at: started, command, ok: r.ok, note: r.output.slice(0, 300) };
        state.verifications.push(entry);
        state = saveState(stateDir, state);
        logger.info("Verification result", entry);
        if (args.demo) await sleep(200);
      }

      state.lastCompletedStep = "verify";
      state.phase = "report";
      state = saveState(stateDir, state);
      continue;
    }

    if (state.phase === "report") {
      logger.info("Reporter agent generating morning summary");
      let agentSummary = "";
      try {
        agentSummary = await summarizeWithAgent(app, agents.reporter, state);
      } catch (error) {
        agentSummary = `Summary unavailable: ${error.message}`;
      }
      state.agentSummary = agentSummary;
      const report = writeMorningReport({ ...state, agentSummary }, reportsDir);
      state.reports.push({ at: nowIso(), file: report.file, cycle: state.cycle });
      state.lastCompletedStep = "report";
      state.phase = "sleep";
      state = saveState(stateDir, state);
      logger.info("Morning report written", { file: report.file });
      console.log("\n=== Morning summary ===\n" + (agentSummary || "(no summary)") + "\n");
      console.log(`Report: ${report.file}`);
      continue;
    }

    if (state.phase === "sleep") {
      const endOfRun = state.cycle >= state.maxCycles;
      if (endOfRun) {
        state.status = "completed";
        state.lastCompletedStep = "done";
        state = saveState(stateDir, state);
        logger.info("Night Shift completed", { cycles: state.cycle, runId: state.runId });
        console.log("Night Shift complete.");
        return;
      }

      const ms = Math.max(1000, Math.round(state.cycleMinutes * 60 * 1000));
      logger.info("Cycle complete; sleeping before next cycle", { cycle: state.cycle, sleepMs: ms, nextCycle: state.cycle + 1 });
      state.cycle += 1;
      state.phase = "scan";
      state.findings = [];
      state.tasks = [];
      state.currentTaskIndex = 0;
      state = saveState(stateDir, state); // checkpoint before sleeping
      console.log(`Sleeping ${ms}ms before next cycle... (Ctrl+C to pause/resume later)`);
      await sleep(ms);
      continue;
    }

    // Unknown phase recovery
    logger.warn("Unknown phase; resetting to scan", { phase: state.phase });
    state.phase = "scan";
    state = saveState(stateDir, state);
  }

  state.status = "completed";
  state = saveState(stateDir, state);
  logger.info("Night Shift finished", { runId: state.runId });
}
