import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const outDir = join(root, "dist");
const uiDir = join(root, "ui");

if (!existsSync(uiDir)) throw new Error("ui/ directory is required for build.");
rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });
cpSync(uiDir, join(outDir, "ui"), { recursive: true });

const files = ["index.html", "styles.css", "app.js"].map((name) => {
  const full = join(outDir, "ui", name);
  const content = readFileSync(full, "utf8");
  return {
    path: relative(root, full).replace(/\\/g, "/"),
    bytes: Buffer.byteLength(content),
    sha256: createHash("sha256").update(content).digest("hex")
  };
});

const manifest = {
  name: "night-shift-final-competition-edition",
  builtAt: new Date().toISOString(),
  tagline: "Your AI Engineering Team Never Sleeps.",
  entry: "ui/index.html",
  pages: [
    "command",
    "integrations",
    "agents",
    "repository",
    "security",
    "repairs",
    "recovery",
    "replay",
    "report",
    "demo"
  ],
  dataPolicy: "All runtime data comes from the local API; unavailable values are shown as —.",
  files
};

writeFileSync(join(outDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
console.log(`Build complete: ${relative(root, outDir).replace(/\\/g, "/")} (${files.length} UI assets, ${manifest.pages.length} pages).`);
