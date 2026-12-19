#!/usr/bin/env node
import { main } from "./night-shift.mjs";

main().catch((error) => {
  console.error("Night Shift failed:", error.message);
  console.error(error.stack);
  process.exit(1);
});
