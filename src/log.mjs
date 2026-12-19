import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

export function createLogger({ runsDir, runId }) {
  mkdirSync(runsDir, { recursive: true });
  const file = join(runsDir, `${runId}.log`);
  const log = (level, message, data) => {
    const entry = {
      ts: new Date().toISOString(),
      level,
      message,
      ...(data === undefined ? {} : { data })
    };
    const line = JSON.stringify(entry);
    appendFileSync(file, line + "\n");
    const pretty = `[${entry.ts}] ${level.toUpperCase()} ${message}`;
    if (level === "error") console.error(pretty);
    else console.log(pretty);
    return entry;
  };
  return {
    file,
    info: (message, data) => log("info", message, data),
    warn: (message, data) => log("warn", message, data),
    error: (message, data) => log("error", message, data),
    step: (message, data) => log("step", message, data)
  };
}
