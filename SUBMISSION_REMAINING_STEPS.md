# Submission Remaining Steps (Manual / External)

These items cannot be honestly completed by the agent without real execution, credentials, or human submission actions. Do **not** fabricate any evidence.

## Already prepared in this safe copy
- Premium redesigned UI (Command Center, Risk Intelligence, Shift Timeline, Morning Briefing) using real data.
- `npm run verify` passed (lint + 20/20 tests + build).
- Recovery logic/tests passed (`tests/recovery.test.mjs`).
- Honest audit: `HACKATHON_REQUIREMENTS_AUDIT.md`.
- Local evidence screenshots: `docs/evidence/screenshots/command-center.png`, `docs/evidence/screenshots/morning-briefing.png`.
- License: `LICENSE`.

## 1) Genuine 6+ hour unattended Omega run (REQUIRED)
- Run during the official hackathon window on the target machine.
- Use real Omega/Night Shift run (not simulated timestamps).
- Preserve raw evidence: run ID, start/end time, `runs/*.log`, `state/*.json`, morning report output, agent activity/errors.
- Existing artifact in repo (`runs/night-shift-1797445029529.log`, `state/6h/night-shift-state.json`) shows a long run but **status is not cleanly completed** (`status=running`, cycle 11/12). Do not present it as a clean completed 6-hour success unless you rerun/verify.

Suggested (confirm env first):
```powershell
cd "C:\Users\shahi\OneDrive\Documents\Default Project\night-shift-hackathon-redesign"
npm run dev
# start the real audit/run from UI/API and leave unattended 6+ hours
```

## 2) SonarQube / SonarCloud quality gate (original event gate)
- Run actual analysis for the event project/main branch with real credentials.
- Do not weaken or bypass the quality gate.
- Save proof: analysis URL, quality gate screenshot, date/time.

## 3) Pull-the-plug recovery demo (real evidence)
- Start a real run.
- Interrupt it (stop process / close app).
- Show checkpoint/state preserved.
- Restart and resume from last valid checkpoint.
- Verify no duplicate/inconsistent task execution.
- Record screen/log evidence for demo.

## 4) Public GitHub repository
- Create/push a public repo (do not commit secrets).
- Confirm README, LICENSE, setup/env docs, architecture, Tirion/Omega explanation, screenshots, real evidence links.
- Avoid destructive git commands.

## 5) Demo video (<= 3 min)
Show real flow only:
1. Night Shift intro
2. Tirion usage
3. Actual Omega agents running
4. Real execution activity
5. Pull-the-plug
6. Recovery
7. Morning Report / final results

## 6) Final submission / social
- Submit public GitHub repo URL.
- Submit SonarQube project URL.
- Submit genuine 6-hour execution log.
- Submit demo video.
- Complete feedback form.
- Verify Omega GitHub star + required social post (per event rules).

## Safety rules
- No fake logs/results/timestamps.
- No secrets in repo.
- No destructive git operations.
- Keep original project folder unchanged.
