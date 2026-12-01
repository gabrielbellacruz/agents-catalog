#!/usr/bin/env node
// Deploy (or update) the Agents Catalog Databricks App in any workspace. Safe to re-run.
//
//   node scripts/deploy.mjs --profile <databricks-cli-profile> --catalog <uc_catalog>
//
// Options:
//   --profile <name>          Databricks CLI profile for the target workspace (or DATABRICKS_CONFIG_PROFILE)
//   --catalog <name>          Unity Catalog catalog that will hold the app's schema (required)
//   --schema <name>           Schema for the app's volumes (default: agents_catalog)
//   --app-name <name>         App name, lowercase letters, digits and hyphens (default: agents-catalog)
//   --skill-schemas <list>    Comma-separated catalog.schema list to scan for UC skills; the app's
//                             service principal is granted USE CATALOG / USE SCHEMA on each
//   --github-repo <owner/repo> Repository linked from the download page (optional)
//   --installers <dir>        Upload the .dmg / .exe files in this folder to the releases volume
//   --write-client-defaults   Bake this deployment into client/src/defaults.json for branded builds
//
// Requires: Node 18+, Databricks CLI 0.250+ signed in to the workspace, permission to create apps,
// and CREATE SCHEMA on the catalog (or an existing schema you own).
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith("--")) continue;
    const key = argv[i].slice(2);
    const next = argv[i + 1];
    out[key] = next !== undefined && !next.startsWith("--") ? (i++, next) : true;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (args.help || args.h) {
  console.log(fs.readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 19).map((l) => l.replace(/^\/\/ ?/, "")).join("\n"));
  process.exit(0);
}
const profile = args.profile || process.env.DATABRICKS_CONFIG_PROFILE;
const catalog = args.catalog;
const schema = args.schema || "agents_catalog";
const appName = args["app-name"] || "agents-catalog";
const skillSchemas = String(args["skill-schemas"] || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

function fail(msg) {
  console.error(`\n✖ ${msg}`);
  process.exit(1);
}
if (!profile) fail("Pass --profile <databricks-cli-profile> (see `databricks auth profiles`).");
if (!catalog) fail("Pass --catalog <unity_catalog_catalog> to hold the app's schema and volumes.");
if (!/^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/.test(appName)) fail("--app-name must be 3-30 lowercase letters, digits or hyphens.");
for (const n of [catalog, schema]) if (!/^[A-Za-z0-9_-]+$/.test(n)) fail(`Invalid Unity Catalog name: ${n}`);
for (const s of skillSchemas) if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(s)) fail(`--skill-schemas entries must look like catalog.schema, got ${s}`);
if (args["github-repo"] && !/^[\w.-]+\/[\w.-]+$/.test(args["github-repo"])) fail("--github-repo must look like owner/repo");

const CLI = process.env.DATABRICKS_CLI || "databricks";
function db(cliArgs, { json = true, allowFail = false } = {}) {
  const full = [...cliArgs, "--profile", profile, ...(json ? ["-o", "json"] : [])];
  return new Promise((resolve, reject) => {
    execFile(CLI, full, { maxBuffer: 64 * 1024 * 1024, timeout: 30 * 60_000, windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        if (allowFail) return resolve(null);
        return reject(new Error(`databricks ${cliArgs.slice(0, 3).join(" ")} failed: ${String(stderr || err.message).trim()}`));
      }
      if (!json) return resolve(stdout);
      try {
        resolve(stdout.trim() ? JSON.parse(stdout) : {});
      } catch {
        resolve(stdout);
      }
    });
  });
}
const step = (msg) => console.log(`\n→ ${msg}`);
const ok = (msg) => console.log(`  ✓ ${msg}`);

async function main() {
  step(`Checking the Databricks CLI profile "${profile}"`);
  const who = await db(["auth", "describe"]).catch(() => null);
  const host = String(who?.details?.host || "").replace(/\/+$/, "");
  const user = who?.username;
  if (!host || !user) fail(`Profile "${profile}" is not signed in. Run: databricks auth login --host <workspace-url> --profile ${profile}`);
  ok(`${user} on ${host}`);

  step(`Preparing Unity Catalog schema ${catalog}.${schema}`);
  if (!(await db(["schemas", "get", `${catalog}.${schema}`], { allowFail: true }))) {
    await db(["schemas", "create", schema, catalog, "--comment", "Agents Catalog: desktop client downloads and catalog settings"]);
    ok("created schema");
  } else ok("schema exists");
  for (const v of ["releases", "config"]) {
    if (!(await db(["volumes", "read", `${catalog}.${schema}.${v}`], { allowFail: true }))) {
      await db(["volumes", "create", catalog, schema, v, "MANAGED"]);
      ok(`created volume ${v}`);
    } else ok(`volume ${v} exists`);
  }

  step("Writing catalog settings");
  const settingsPath = `dbfs:/Volumes/${catalog}/${schema}/config/catalog-settings.json`;
  const existing = await db(["fs", "cat", settingsPath], { json: false, allowFail: true });
  let current = {};
  try {
    current = existing ? JSON.parse(existing) : {};
  } catch {
    fail(`${settingsPath} is not valid JSON; fix or delete it, then re-run.`);
  }
  delete current.$schema;
  const next = {
    _docs: "Agents Catalog settings. See docs/CATALOG.md in the project repository.",
    ...current,
    settings: {
      ...(current.settings || {}),
      ...(skillSchemas.length ? { skillSchemas } : {}),
      ...(args["github-repo"] ? { githubRepo: args["github-repo"] } : {}),
    },
    hide: current.hide || [],
    items: current.items || [],
  };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agents-catalog-"));
  fs.writeFileSync(path.join(tmp, "catalog-settings.json"), JSON.stringify(next, null, 2) + "\n");
  await db(["fs", "cp", path.join(tmp, "catalog-settings.json"), settingsPath, "--overwrite"], { json: false });
  ok(existing ? "updated catalog-settings.json (your hide/items entries were kept)" : "created catalog-settings.json");

  step(`Preparing the app "${appName}"`);
  let app = await db(["apps", "get", appName], { allowFail: true });
  if (!app) {
    console.log("  creating the app (this takes a few minutes)…");
    app = await db(["apps", "create", appName, "--description", "MCP servers, plugins and skills for Claude Code and Claude Desktop"]);
    ok("created app");
  } else ok("app exists");
  const sp = app.service_principal_client_id;
  if (!sp) fail("The app has no service principal yet; wait a minute and re-run.");

  const resources = ["releases", "config"].map((v) => ({
    name: `${v}-volume`,
    uc_securable: { securable_full_name: `${catalog}.${schema}.${v}`, securable_type: "VOLUME", permission: "READ_VOLUME" },
  }));
  const keep = (app.resources || []).filter((r) => !resources.some((x) => x.name === r.name));
  await db(["apps", "create-update", appName, "--json", JSON.stringify({ update_mask: "resources", app: { resources: [...keep, ...resources] } })]);
  ok("attached the releases and config volumes as app resources");

  step("Granting the app's service principal read access");
  const grant = async (type, name, privileges) => {
    await db(["grants", "update", type, name, "--json", JSON.stringify({ changes: [{ principal: sp, add: privileges }] })]);
    ok(`${privileges.join(", ")} on ${type} ${name}`);
  };
  const catalogs = new Set([catalog, ...skillSchemas.map((s) => s.split(".")[0])]);
  for (const c of catalogs) await grant("catalog", c, ["USE_CATALOG"]);
  for (const s of new Set([`${catalog}.${schema}`, ...skillSchemas])) await grant("schema", s, ["USE_SCHEMA"]);
  for (const v of ["releases", "config"]) await grant("volume", `${catalog}.${schema}.${v}`, ["READ_VOLUME"]);

  step("Uploading and deploying the app source");
  const ws = `/Workspace/Users/${user}/apps/${appName}`;
  await db(["workspace", "mkdirs", ws], { json: false });
  await db(["sync", path.join(root, "app"), ws, "--full"], { json: false });
  ok(`uploaded to ${ws}`);
  const dep = await db(["apps", "deploy", appName, "--source-code-path", ws]);
  if (dep?.status?.state !== "SUCCEEDED") fail(`Deployment did not succeed: ${dep?.status?.message || JSON.stringify(dep)}`);
  ok(dep.status.message);

  if (args.installers) {
    step(`Uploading desktop installers from ${args.installers}`);
    const dir = path.resolve(String(args.installers));
    const files = fs.readdirSync(dir).filter((f) => /\.(dmg|exe|zip|AppImage|deb)$/.test(f) && !f.endsWith(".blockmap"));
    if (!files.length) console.log("  no installers found");
    for (const f of files) {
      await db(["fs", "cp", path.join(dir, f), `dbfs:/Volumes/${catalog}/${schema}/releases/${f}`, "--overwrite"], { json: false });
      ok(f);
    }
  }

  const final = await db(["apps", "get", appName]);
  const url = final.url;
  if (args["write-client-defaults"]) {
    fs.writeFileSync(path.join(root, "client", "src", "defaults.json"), JSON.stringify({ catalogUrl: url, databricksHost: host }, null, 2) + "\n");
    ok("wrote client/src/defaults.json for branded client builds");
  }

  console.log(`
✔ Agents Catalog is deployed.

  Catalog app URL:          ${url}
  Databricks workspace URL: ${host}

Next steps:
  1. Open the app URL and check the catalog loads. Share it with your users (grant them CAN_USE on the app).
  2. Users install the desktop client and paste the two URLs above into Settings on first launch.
     To skip that step, build branded installers: re-run with --write-client-defaults, then
     cd client && npm install && npm run dist:mac (or dist:win), and re-run with --installers client/dist.
  3. Customize the catalog in ${catalog}.${schema}.config/catalog-settings.json (see docs/CATALOG.md).`);
}

main().catch((e) => fail(e.message));
