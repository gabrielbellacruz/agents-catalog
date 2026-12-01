#!/usr/bin/env node
// Bake a default catalog into desktop client builds, so users skip the first-run setup.
//   node scripts/configure-client.mjs --catalog-url https://<app>.databricksapps.com --host https://<workspace>
// Run with no flags to clear the defaults (users then enter the values on first launch).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith("--") ? [...acc, [a.slice(2), all[i + 1] ?? ""]] : acc), []),
);
const clean = (u) => String(u || "").trim().replace(/\/+$/, "");
for (const [k, v] of Object.entries({ "catalog-url": args["catalog-url"], host: args.host })) {
  if (v && !/^https:\/\/[^\s/]+/.test(v)) {
    console.error(`--${k} must be an https:// URL`);
    process.exit(1);
  }
}
const defaults = { catalogUrl: clean(args["catalog-url"]), databricksHost: clean(args.host) };
const file = path.join(root, "client", "src", "defaults.json");
fs.writeFileSync(file, JSON.stringify(defaults, null, 2) + "\n");
console.log(`Wrote ${path.relative(root, file)}:`, defaults);
console.log("Build the installers with: cd client && npm run dist:mac   (or dist:win)");
