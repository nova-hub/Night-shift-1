# AGENTS.md — Night Shift hackathon project

## Project goal

Night Shift is a crash-safe Omega agent crew for overnight dependency and repo-health maintenance. It must be built with Tirion, run on Omega, and checked by SonarQube Cloud.

## Rules for Tirion

1. Keep the project runnable with:
   ```powershell
   npm install
   npm run check
   npm test
   ```
2. Keep the two Omega agents:
   - `night-auditor` — plans findings into tasks.
   - `morning-reporter` — writes the morning summary.
3. Keep `createOmega()` in `src/agents.mjs` as the app entry point.
4. Do not remove checkpoint saving in `src/state.mjs`.
5. Do not write real secrets into files. Use `.env` or GitHub Actions secrets only.
6. Do not edit `runs/*.log`, `state/night-shift-state.json`, or `docs/example-run/*`.
7. Prefer small, reviewable changes. Do not make destructive auto-fixes to dependencies.
8. Keep README commands accurate for PowerShell on Windows.
9. If you change code, update tests and run `npm run check` and `npm test`.
10. If you change Sonar config, keep `sonar.sources=src` and `sonar.tests=tests`.

## Useful commands

```powershell
npm run demo
npm run demo:crash
npm run demo:resume
npm start -- --target ./sample-repo --duration-hours 6 --cycle-minutes 30
```

## Hackathon proof needed

- Tirion session editing this repo.
- SonarQube Cloud quality gate passing on `main`.
- 6+ hour run log in `runs/`.
- Pull-the-plug resume shown in log/report.
- Demo video under 3 minutes.
