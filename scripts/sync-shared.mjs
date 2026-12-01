// Copies the shared modules into the web app and the desktop client, and
// regenerates the client's bundled fallback catalog from app/catalog.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const copies = {
  "app/public/shared": ["entries.mjs", "catalog-ui.mjs", "catalog.css"],
  "app/server/shared": ["zip.mjs", "uc-discovery.mjs"],
  "client/src/shared": ["entries.mjs", "catalog-ui.mjs", "catalog.css", "zip.mjs", "uc-discovery.mjs"],
};
for (const [dest, files] of Object.entries(copies)) {
  fs.mkdirSync(path.join(root, dest), { recursive: true });
  for (const f of files) {
    const header = f.endsWith(".css") ? "/* Generated from shared/" + f + " by scripts/sync-shared.mjs. Do not edit. */\n" : "// Generated from shared/" + f + " by scripts/sync-shared.mjs. Do not edit.\n";
    fs.writeFileSync(path.join(root, dest, f), header + fs.readFileSync(path.join(root, "shared", f), "utf8"));
  }
}

// Built without a workspace: entries that need one are left out of the offline fallback.
process.env.DATABRICKS_HOST = "";
const { loadCurated } = await import(path.join(root, "app/server/catalog.mjs"));
const curated = await loadCurated();
const items = curated.items;
const fallback = {
  ...curated.meta,
  workspaceHost: "",
  generatedAt: null, // kept stable so rebuilding does not change the file
  warnings: ["Showing the catalog bundled with this app. Connect to the remote catalog for live Databricks MCP services and Unity Catalog skills."],
  counts: { total: items.length },
  items,
};
fs.writeFileSync(path.join(root, "client/src/fallback-catalog.json"), JSON.stringify(fallback, null, 2) + "\n");
console.log(`synced shared modules; fallback catalog has ${items.length} items`);
