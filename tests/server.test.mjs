import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../src/server.mjs";

test("dashboard server exposes health, demo, live and protects bad paths", async () => {
  const dataRoot = mkdtempSync(join(tmpdir(), "night-shift-server-basic-"));
  const { server, url } = await startServer({ port: 0, dataRoot });
  try {
    const health = await (await fetch(`${url}/api/health`)).json();
    assert.equal(health.ok, true);

    const demo = await (await fetch(`${url}/api/demo`)).json();
    assert.equal(demo.mode, "demo");
    assert.ok(Array.isArray(demo.logEntries));

    const live = await fetch(`${url}/api/live?stateDir=../outside`);
    assert.equal(live.status, 400);

    const missingApi = await fetch(`${url}/api/nope`);
    assert.equal(missingApi.status, 404);

    const report = await (await fetch(`${url}/api/report`)).json();
    assert.equal(report.ok, true);
    assert.equal(report.status, "no_report");
    assert.match(report.note, /No report file is available yet/);

    const page = await fetch(`${url}/`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Night Shift/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    rmSync(dataRoot, { recursive: true, force: true });
  }
});
