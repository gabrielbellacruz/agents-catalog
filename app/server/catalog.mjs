// Builds the catalog served by the app: curated items from catalog/catalog.json
// merged with live Databricks data (Unity Catalog MCP services and skills).
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HOST, apiFetch, apiGetJson, encodePath, getToken } from "./databricks.mjs";
import { SETTINGS_FILE } from "./config.mjs";
import { countItems, listMcpServices, listSkills, mapLimit, mergeItems } from "./shared/uc-discovery.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CATALOG_DIR = path.join(ROOT, "catalog");
const CACHE_TTL_MS = Number(process.env.CATALOG_CACHE_TTL_MS || 5 * 60_000);
// Extra "catalog.schema" entries to scan for skills, on top of catalog-settings.json. Empty = scan everything visible.
const ENV_SKILL_SCHEMAS = (process.env.SKILL_SCHEMAS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

export async function loadCurated() {
  const raw = JSON.parse(await readFile(path.join(CATALOG_DIR, "catalog.json"), "utf8"));
  const items = [];
  for (const item of raw.items) {
    if (!HOST && JSON.stringify(item).includes("{{DATABRICKS_HOST}}")) continue; // needs a workspace
    const copy = structuredClone(item);
    if (copy.mcp?.url) copy.mcp.url = copy.mcp.url.replaceAll("{{DATABRICKS_HOST}}", HOST);
    if (copy.mcp?.url?.startsWith(HOST) && HOST) copy.workspaceHost = HOST;
    if (copy.kind === "plugin") {
      for (const comp of copy.plugin.components) {
        if (comp.kind === "skill" && comp.path) {
          comp.files = await readSkillDir(path.join(CATALOG_DIR, comp.path));
          delete comp.path;
        }
      }
    }
    if (copy.kind === "skill" && copy.skill?.path) {
      copy.skill.files = await readSkillDir(path.join(CATALOG_DIR, copy.skill.path));
      delete copy.skill.path;
    }
    items.push(copy);
  }
  return { meta: { name: raw.name, description: raw.description, version: raw.version }, items };
}

async function readSkillDir(dir, prefix = "") {
  const files = {};
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) Object.assign(files, await readSkillDir(full, rel));
    else files[rel] = await readFile(full, "utf8");
  }
  return files;
}

/**
 * catalog-settings.json in the config volume:
 * { "settings": { "skillSchemas": ["cat.schema"], "githubRepo": "owner/repo" },
 *   "hide": ["item.id"], "items": [ ...catalog items to add or replace... ] }
 */
async function loadSettingsFile() {
  if (!SETTINGS_FILE) return null;
  try {
    const res = await apiFetch(`/api/2.0/fs/files${encodePath(SETTINGS_FILE)}`);
    return JSON.parse(await res.text());
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
}

/** Databricks-managed MCP servers (/api/2.0/mcp/...) are a workspace preview; hide them where it is off. */
async function managedMcpEnabled() {
  if (!HOST) return false;
  try {
    const res = await fetch(`${HOST}/api/2.0/mcp/sql`, {
      method: "POST",
      headers: { Authorization: `Bearer ${await getToken()}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "agents-catalog", version: "1" } } }),
      signal: AbortSignal.timeout(10_000),
    });
    const text = await res.text();
    if (res.status === 404 || /not enabled/i.test(text)) return false;
    return res.ok;
  } catch {
    return true; // unknown: keep the entries visible
  }
}

let cache = null;
let building = null;

export async function getCatalog({ refresh = false } = {}) {
  if (!refresh && cache && Date.now() - cache.builtAt < CACHE_TTL_MS) return cache.value;
  if (!building) {
    building = buildCatalog()
      .then((value) => {
        cache = { value, builtAt: Date.now() };
        return value;
      })
      .finally(() => {
        building = null;
      });
  }
  return building;
}

async function buildCatalog() {
  const curated = await loadCurated();
  const warnings = [];
  const getJson = (p) => apiGetJson(p, { timeoutMs: 15_000 });
  let file = null;
  try {
    file = await loadSettingsFile();
  } catch (e) {
    warnings.push(`Catalog settings unavailable: ${e.message}`);
  }
  const settings = file?.settings || {};
  const skillSchemas = [...new Set([...(settings.skillSchemas || []), ...ENV_SKILL_SCHEMAS])];
  const [mcp, skills, managed] = await Promise.allSettled([
    listMcpServices({ getJson, host: HOST }),
    listSkills({ getJson, host: HOST, schemas: skillSchemas }),
    managedMcpEnabled(),
  ]);
  if (mcp.status === "rejected") warnings.push(`MCP services unavailable: ${mcp.reason.message}`);
  if (skills.status === "rejected") warnings.push(`Unity Catalog skills unavailable: ${skills.reason.message}`);
  const hidden = new Set(file?.hide || []);
  const managedOff = managed.status === "fulfilled" && managed.value === false;
  let items = mergeItems(
    mcp.status === "fulfilled" ? mcp.value : [],
    skills.status === "fulfilled" ? skills.value : [],
    curated.items,
    file?.items,
  ).filter((i) => !hidden.has(i.id) && !(managedOff && i.source === "databricks-managed"));
  items = mergeItems(items);
  return {
    ...curated.meta,
    workspaceHost: HOST,
    generatedAt: new Date().toISOString(),
    warnings,
    hidden: [...hidden],
    settings: { githubRepo: settings.githubRepo || null, skillSchemas },
    counts: countItems(items),
    items,
  };
}

/** Download every file of a Unity Catalog skill bundle as { relativePath: Buffer }. */
export async function fetchUcSkillFiles({ catalog, schema, securable }) {
  for (const part of [catalog, schema, securable]) {
    if (!/^[A-Za-z0-9._-]+$/.test(part)) throw new Error("Invalid skill name");
  }
  const root = `Skills/${catalog}/${schema}/${securable}`;
  const prefix = `/${root}/`;
  const files = [];
  const pending = [root];
  while (pending.length) {
    const dir = pending.shift();
    let pageToken;
    do {
      const q = pageToken ? `?page_token=${encodeURIComponent(pageToken)}` : "";
      const data = await apiGetJson(`/api/2.0/fs/directories/${encodePath(dir)}${q}`);
      for (const e of data.contents || []) {
        if (e.is_directory) pending.push(e.path.replace(/^\/+|\/+$/g, ""));
        else files.push(e.path.slice(prefix.length));
      }
      pageToken = data.next_page_token;
    } while (pageToken);
    if (files.length > 500) throw new Error("Skill bundle has too many files");
  }
  const out = {};
  const fetched = await mapLimit(files, 8, async (rel) => {
    const res = await apiFetch(`/api/2.0/fs/files/${encodePath(`${root}/${rel}`)}`);
    return [rel, Buffer.from(await res.arrayBuffer())];
  });
  for (const r of fetched) {
    if (!r.ok) throw r.error;
    out[r.value[0]] = r.value[1];
  }
  return out;
}

export function findItem(catalog, id) {
  return catalog.items.find((i) => i.id === id);
}
