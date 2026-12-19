import { readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const files = [];

for (const dir of ["src", "tests", "scripts"]) {
  const full = join(root, dir);
  if (!readdirSync(full, { withFileTypes: true }).length) continue;
  for (const entry of readdirSync(full, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith(".mjs")) files.push(join(full, entry.name));
  }
}
for (const file of ["ui/app.js"]) {
  const full = join(root, file);
  files.push(full);
}

for (const file of files) {
  execFileSync(process.execPath, ["--check", file], { cwd: root, stdio: "inherit" });
}

console.log(`Syntax check passed for ${files.length} JavaScript files.`);
