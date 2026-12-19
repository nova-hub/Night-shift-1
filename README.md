# Night Shift — Dependency & Repo Health Night Crew

[![Quality Gate Status](https://sonarcloud.io/api/project_badges/measure?project=nova-hub_night-shift&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=nova-hub_night-shift&branch=main)
[![CI](https://github.com/nova-hub/night-shift/actions/workflows/ci.yml/badge.svg)](https://github.com/nova-hub/night-shift/actions/workflows/ci.yml)

> Built for the **WeMakeDevs Night Shift Hackathon** (Dec 17–23, 2026).  
> **Build it with Tirion. Run it on Omega. Check it with SonarQube. Wake up to a morning report.**

Night Shift is a small crew of AI agents that takes the boring “repo maintenance” chore off your plate overnight. It scans a target repository for outdated dependencies, vulnerabilities, `TODO`/`FIXME` debt, missing scripts, and optional SonarQube issues. It triages those findings into a task list, records each step, runs verification checks, and leaves a Markdown morning report.

It is **crash-safe**: if the process is stopped mid-job, it saves state after every step and resumes from the last saved checkpoint when restarted.

---

## Tool chain used for the hackathon

| Tool | Role in this project |
| --- | --- |
| **Tirion** | AI coding agent used to build and improve this repository. Proof: Tirion session + edits in the demo. |
| **Omega** | Agent runtime inside the project. `createOmega()` registers the two agents and `app.run()` executes them. |
| **SonarQube Cloud** | Quality gate and code checks on `main`. Optional issue ingestion is also supported. |
| **GitHub Actions** | Runs `check`, `tests`, and an optional SonarQube scan on every push/PR. |

---

## What it does

**Chore:** nightly dependency and repo-health maintenance.

1. **Scan** the target repo:
   - `npm outdated`
   - `npm audit`
   - `TODO` / `FIXME` markers
   - missing `test` / `lint` scripts
   - open SonarQube issues (when configured)
2. **Plan** with the Night Auditor Omega agent.
3. **Execute** safe triage actions and save a checkpoint after every task.
4. **Verify** with the target repo’s `test` / `lint` scripts.
5. **Report** with the Morning Reporter Omega agent.
6. **Repeat** in cycles for a 6+ hour unattended run.

The executor is intentionally conservative: it flags and records actions instead of making risky blind edits. For real repos, review the morning report before applying suggested fixes.

---

## Agents

- **Night Auditor** (`night-auditor`) — turns raw findings into a prioritized JSON task list.
- **Morning Reporter** (`morning-reporter`) — writes a short, honest human summary of the night.

Both are defined with Omega’s `agent()` and run through one Omega app created with `createOmega()`.

---

## Project structure

```text
.
├── src/
│   ├── index.mjs          # CLI entry point
│   ├── night-shift.mjs    # Crash-safe orchestrator (the night loop)
│   ├── agents.mjs         # Omega app + Night Auditor + Morning Reporter
│   ├── tools.mjs          # Scanners, SonarQube API, verification commands
│   ├── state.mjs          # Atomic JSON checkpoint save/load
│   ├── log.mjs            # Timestamped JSONL logger
│   └── report.mjs         # Morning report generator
├── tests/
│   └── night-shift.test.mjs
├── sample-repo/           # Small demo repo with intentional issues
├── docs/example-run/      # Example log + morning report
├── runs/                  # Real run logs (JSONL)
├── state/                 # Saved checkpoint
├── reports/               # Generated morning reports
├── .github/workflows/ci.yml
├── sonar-project.properties
├── .env.example
└── README.md
```

---

## Requirements

- Node.js **22.18+**
- npm
- Optional: an LLM provider key for real Omega model reasoning
- Optional: SonarQube Cloud account/token

---

## Setup

```powershell
cd "C:\Users\shahi\OneDrive\Documents\Default Project\night-shift-hackathon"
npm install
```

Optional real LLM mode:

```powershell
Copy-Item .env.example .env
```

Then edit `.env`:

```env
OMEGA_MODEL=openai:gpt-4o-mini
OPENAI_API_KEY=your_key_here
```

If `OMEGA_MODEL` is unset, Night Shift runs in **offline deterministic mode** with no API key needed. The agents still run through Omega, using a built-in scripted provider.

---

## Run it

### Quick demo

```powershell
npm run demo
```

### Simulated crash (pull-the-plug demo)

```powershell
npm run demo:crash
```

### Resume from saved step

```powershell
npm run demo:resume
```

You should see:

```text
RESUME: continuing from phase=execute task=1/5
```

### 6-hour unattended run

```powershell
npm start -- --target ./sample-repo --duration-hours 6 --cycle-minutes 30
```

### Help

```powershell
node src/index.mjs --help
```

---

## Logs, state, and morning report

- **Run log:** `runs/night-shift-<timestamp>.log` (JSONL)
- **Checkpoint:** `state/night-shift-state.json`
- **Morning report:** `reports/morning-report-<runId>.md`

The morning report includes findings, completed tasks, needs-attention items, verification results, and the “3 AM moment” resume history.

---

## 3-minute demo video script

Show these in order:

1. **Tirion** open on `night-shift-hackathon`, with a prompt asking it to improve the README or demo script.
2. **SonarQube Cloud** project page or CI check visible with quality gate passing on `main`.
3. Start Night Shift:
   ```powershell
   npm run demo
   ```
4. Show logs being appended in `runs/`.
5. Pull the plug:
   ```powershell
   npm run demo:crash
   ```
6. Restart:
   ```powershell
   npm run demo:resume
   ```
7. Show the resume line and the generated **morning report** in `reports/`.

Keep the video under **3 minutes**.

---

## Tirion setup (before the hackathon starts)

1. Open Tirion and open this folder:
   ```text
   C:\Users\shahi\OneDrive\Documents\Default Project\night-shift-hackathon
   ```
2. Run setup:
   ```text
   /setup
   ```
3. Choose a provider you own: GitHub Copilot, ChatGPT, Claude plan, or an API key.
4. Choose a model and complete sign-in.
5. Paste this prompt into Tirion to create visible project work:
   ```text
   Read this repository. Add a clear 3-minute demo script and a submission checklist to README.md. Keep all commands accurate. Do not break the existing tests.
   ```
6. Run the checks in Tirion:
   ```powershell
   npm run check
   npm test
   ```

---

## SonarQube Cloud setup

1. Push this repository to a **public GitHub repo**.
2. Sign in to SonarQube Cloud and import that repo.
3. Update `sonar-project.properties` with your real values:
   ```properties
   sonar.projectKey=your_user_night-shift
   sonar.organization=your_user
   ```
4. Add repository secret `SONAR_TOKEN` in GitHub Actions.
5. In Tirion, connect SonarQube:
   - terminal: `/config vortex`
   - desktop: Config → Vortex
6. Confirm the quality gate passes on `main`.

Optional issue ingestion:

```env
SONARQUBE_URL=https://sonarcloud.io
SONARQUBE_TOKEN=your_token
SONARQUBE_PROJECT_KEY=your_project_key
```

---

## How Omega is used

- `createOmega()` creates one app with both agents and a provider registry.
- `app.run(agentId, prompt)` runs the Night Auditor and Morning Reporter.
- `agent()` defines each agent’s instructions and model.
- `createProviderFromModel()` builds the live provider when `OMEGA_MODEL` is set.
- Offline mode uses a deterministic provider so the demo works without a key.
- The orchestrator saves state after each step, so Omega-powered work resumes safely after interruption.

---

## Verified proof links

- **Public repo:** https://github.com/nova-hub/night-shift
- **CI passing on `main`:** https://github.com/nova-hub/night-shift/actions/workflows/ci.yml
- **SonarQube Cloud quality gate:** https://sonarcloud.io/summary/new_code?id=nova-hub_night-shift&branch=main
- **Example run log:** `docs/example-run/sample-night-shift.log`
- **Example morning report:** `docs/example-run/sample-morning-report.md`

## Submission checklist

- [x] Public GitHub repo with this project
- [x] README explains what it does and how to run it
- [ ] Tirion used to build/improve the project
- [x] SonarQube Cloud connected, quality gate passing on `main`
- [ ] 6+ hour run log saved in `runs/`
- [ ] Demo video ≤ 3 minutes showing Tirion + SonarQube + agents + pull-the-plug
- [ ] Feedback form submitted
- [ ] Bonus: share morning report / social post

---

## Notes

- Review all suggested dependency/security changes before merging.
- SonarQube quality gate status should be checked before shipping.
- This project does not claim a prize; it is built to satisfy the stated hackathon requirements.
