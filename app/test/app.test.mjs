// Run with: npm test (from app/). No workspace access needed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.DATABRICKS_HOST = "https://example.cloud.databricks.com";
const { loadCurated } = await import("../server/catalog.mjs");
const { buildZip } = await import("../server/shared/zip.mjs");
const { buildClaudeCodeEntry, buildDesktopEntry } = await import("../public/shared/entries.mjs");

test("curated catalog is well formed", async () => {
  const { items } = await loadCurated();
  const ids = new Set();
  for (const it of items) {
    assert.ok(!ids.has(it.id), `duplicate id ${it.id}`);
    ids.add(it.id);
    for (const k of ["id", "kind", "name", "title", "description", "source", "category"]) assert.ok(it[k], `${it.id} is missing ${k}`);
    assert.match(it.name, /^[a-z0-9][a-z0-9._-]*$/);
    if (it.kind === "mcp") assert.ok(it.mcp?.transport, `${it.id} has no transport`);
  }
  const managed = items.find((i) => i.id === "databricks.managed.sql");
  assert.equal(managed.mcp.url, "https://example.cloud.databricks.com/api/2.0/mcp/sql");
});

test("plugins inline their skills and reference known or live items", async () => {
  const { items } = await loadCurated();
  const ids = new Set(items.map((i) => i.id));
  for (const p of items.filter((i) => i.kind === "plugin")) {
    for (const c of p.plugin.components) {
      if (c.ref) assert.ok(ids.has(c.ref) || c.ref.startsWith("system-ai."), `${p.id} references unknown ${c.ref}`);
      else {
        assert.equal(c.kind, "skill");
        assert.match(c.files["SKILL.md"], new RegExp(`^---\\nname: ${c.name}\\ndescription: .+\\n---`));
      }
    }
  }
});

test("every non-Databricks MCP item builds Claude Code and Desktop entries on macOS and Windows", async () => {
  const { items } = await loadCurated();
  for (const it of items.filter((i) => i.kind === "mcp" && i.mcp.auth !== "databricks")) {
    const inputs = Object.fromEntries((it.mcp.inputs || []).map((i) => [i.key, "v"]));
    const bridge = { command: "/Applications/Agents Catalog.app/Contents/MacOS/Agents Catalog", args: ["/x/agents-mcp-bridge.cjs"], env: { ELECTRON_RUN_AS_NODE: "1" } };
    for (const platform of ["darwin", "win32"]) {
      assert.ok(buildClaudeCodeEntry(it, { platform, inputs }));
      assert.ok(buildDesktopEntry(it, { platform, inputs, bridge }).command);
    }
  }
});

test("zip writer produces an archive unzip accepts", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agents-zip-"));
  const file = path.join(dir, "s.zip");
  fs.writeFileSync(file, buildZip({ "s/SKILL.md": "---\nname: s\n---\nhi", "s/ref/a.txt": Buffer.from([0, 1, 2, 255]) }));
  const out = execFileSync("unzip", ["-t", file]).toString();
  assert.match(out, /No errors detected/);
  execFileSync("unzip", ["-q", file, "-d", dir]);
  assert.equal(fs.readFileSync(path.join(dir, "s", "SKILL.md"), "utf8"), "---\nname: s\n---\nhi");
});

test("static server sends a JavaScript Content-Type for every module the page imports", async () => {
  process.env.AGENTS_NO_LISTEN = "1";
  const { MIME } = await import("../server/index.mjs");
  const pub = new URL("../public/", import.meta.url).pathname;
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  for (const f of walk(pub)) {
    const ext = path.extname(f);
    if ([".js", ".mjs"].includes(ext)) assert.match(MIME[ext] || "", /^text\/javascript/, `${path.relative(pub, f)} would be served as ${MIME[ext]}`);
    if ([".css", ".html", ".svg"].includes(ext)) assert.ok(MIME[ext], `no MIME type for ${ext}`);
  }
});

test("every facet count equals the number of results shown when it is clicked", async () => {
  const { facetEntries, filterItems } = await import("../public/shared/catalog-ui.mjs");
  const { items: curated } = await loadCurated();
  // Add live-style items so categories span several kinds, like the real catalog.
  const items = [
    ...curated,
    { id: "uc-skill.a.b.c", kind: "skill", name: "c", title: "C", source: "unity-catalog", category: "Skills", description: "" },
    { id: "uc-plugin.a.b", kind: "plugin", name: "p", title: "P", source: "unity-catalog", category: "Skills", description: "" },
    { id: "system-ai.dbsql", kind: "mcp", name: "s", title: "S", source: "databricks-system-ai", category: "Data", description: "" },
  ];
  const values = (f) => ["all", ...new Set(items.map((i) => i[f]))];
  for (const kind of values("kind"))
    for (const source of values("source"))
      for (const category of values("category"))
        for (const query of ["", "sql"]) {
          const filters = { kind, source, category, query };
          for (const field of ["kind", "source", "category"]) {
            for (const [value, count] of facetEntries(items, field, filters)) {
              const shown = filterItems(items, { ...filters, [field]: value }).length;
              assert.equal(count, shown, `${field}=${value} under ${JSON.stringify(filters)}: count ${count}, shown ${shown}`);
              if (value !== "all" && value !== filters[field]) assert.ok(count > 0, `${field}=${value} is listed with no results`);
            }
          }
        }
});

test("volume settings accept a full name or a /Volumes path", async () => {
  const { volumePath } = await import("../server/config.mjs");
  assert.equal(volumePath("main.agents_catalog.releases"), "/Volumes/main/agents_catalog/releases");
  assert.equal(volumePath("/Volumes/main/agents_catalog/config"), "/Volumes/main/agents_catalog/config");
  assert.equal(volumePath("bad"), "");
  assert.equal(volumePath(""), "");
});
