// Generated from shared/uc-discovery.mjs by scripts/sync-shared.mjs. Do not edit.
// Live discovery of Unity Catalog MCP services and skills.
// `getJson(path)` performs an authenticated GET against the workspace REST API and
// returns parsed JSON. The server passes a service-principal client; the desktop
// client passes the signed-in user's client, so results follow that user's permissions.

export const SYSTEM_AI_META = {
  atlassian: { title: "Atlassian (system.ai)", category: "Project management", publisher: "Databricks · Atlassian" },
  github: { title: "GitHub (system.ai)", category: "Developer tools", publisher: "Databricks · GitHub" },
  slack: { title: "Slack (system.ai)", category: "Communication", publisher: "Databricks · Slack" },
  gmail: { title: "Gmail (system.ai)", category: "Productivity", publisher: "Databricks · Google" },
  google_calendar: { title: "Google Calendar (system.ai)", category: "Productivity", publisher: "Databricks · Google" },
  google_drive: { title: "Google Drive (system.ai)", category: "Productivity", publisher: "Databricks · Google" },
  microsoft_365: { title: "Microsoft 365 (system.ai)", category: "Productivity", publisher: "Databricks · Microsoft" },
  powerbi: { title: "Power BI (system.ai)", category: "BI & analytics", publisher: "Databricks · Microsoft" },
  tableau: { title: "Tableau (system.ai)", category: "BI & analytics", publisher: "Databricks · Salesforce" },
  web_search: { title: "Web Search (system.ai)", category: "Research", publisher: "Databricks" },
  sandbox: { title: "Code Sandbox (system.ai)", category: "Developer tools", publisher: "Databricks" },
  genie_one_mcp: { title: "Genie One (system.ai)", category: "Data", publisher: "Databricks" },
  dbsql: { title: "Databricks SQL (system.ai)", category: "Data", publisher: "Databricks" },
};

const SKIP_CATALOGS = new Set(["system", "samples", "__databricks_internal", "hive_metastore"]);

export function cleanComment(comment) {
  if (!comment) return "";
  return comment.replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1").replace(/\s+/g, " ").trim();
}

function firstUrl(comment) {
  const m = /\]\((https?:[^)]+)\)/.exec(comment || "");
  return m ? m[1] : undefined;
}

export function prettify(leaf) {
  return String(leaf)
    .split(/[_-]+/)
    .filter(Boolean)
    .map((w) => (w.length <= 3 ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1)))
    .join(" ");
}

/** Parse the `ucgw-migrate/v1 {json}` provenance comment that migrated skills carry. */
export function parseProvenance(comment) {
  const m = /^ucgw-migrate\/v\d+\s+(\{.*\})\s*$/.exec(comment || "");
  if (!m) return null;
  try {
    return JSON.parse(m[1]);
  } catch {
    return null;
  }
}

/** Run async `fn` over `items` with at most `limit` in flight. */
export async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      try {
        results[i] = { ok: true, value: await fn(items[i], i) };
      } catch (error) {
        results[i] = { ok: false, error };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

export async function listMcpServices({ getJson, host }) {
  const services = [];
  let pageToken;
  for (let page = 0; page < 20; page++) {
    const q = new URLSearchParams({ view: "BASIC", page_size: "100" });
    if (pageToken) q.set("page_token", pageToken);
    const data = await getJson(`/api/2.1/unity-catalog/mcp-services?${q}`);
    services.push(...(data.mcp_services || []));
    pageToken = data.next_page_token;
    if (!pageToken) break;
  }
  const seen = new Set();
  const items = [];
  for (const svc of services) {
    const fqn = String(svc.name || "").replace(/^mcp-services\//, "");
    if (!fqn || seen.has(fqn) || fqn.split(".").length !== 3) continue;
    seen.add(fqn);
    const [catalog, schema, leaf] = fqn.split(".");
    const isSystemAi = catalog === "system" && schema === "ai";
    const meta = (isSystemAi && SYSTEM_AI_META[leaf]) || {};
    items.push({
      id: isSystemAi ? `system-ai.${leaf}` : `uc-mcp.${fqn}`,
      kind: "mcp",
      name: fqn.replaceAll(".", "-"),
      title: meta.title || `${prettify(leaf)} (${catalog}.${schema})`,
      publisher: meta.publisher || "Unity Catalog",
      category: meta.category || "Databricks",
      source: isSystemAi ? "databricks-system-ai" : "unity-catalog",
      verified: isSystemAi,
      description: cleanComment(svc.comment) || `Unity Catalog MCP service ${fqn}.`,
      tags: ["databricks", "unity catalog", "ai gateway"],
      homepage: firstUrl(svc.comment),
      workspaceHost: host,
      uc: { fqn, securableType: "MCP_SERVICE" },
      mcp: { transport: "http", url: `${host}/ai-gateway/mcp-services/${fqn}`, auth: "databricks-oauth" },
    });
  }
  return items;
}

async function listSchemas(getJson, only) {
  if (only?.length) return only.map((s) => s.split("."));
  const cats = await getJson(`/api/2.1/unity-catalog/catalogs?max_results=1000`);
  const names = (cats.catalogs || []).map((c) => c.name).filter((n) => !SKIP_CATALOGS.has(n));
  const perCatalog = await mapLimit(names, 8, async (cat) => {
    const res = await getJson(`/api/2.1/unity-catalog/schemas?catalog_name=${encodeURIComponent(cat)}&max_results=1000`);
    return (res.schemas || []).filter((s) => s.name !== "information_schema").map((s) => [cat, s.name, s.comment]);
  });
  return perCatalog.filter((r) => r.ok).flatMap((r) => r.value);
}

/** Skills in every visible schema (or only `schemas`), plus a plugin bundle per schema with 2+ skills. */
export async function listSkills({ getJson, host, schemas, deadlineMs = 25_000 }) {
  const targets = await listSchemas(getJson, schemas);
  const deadline = Date.now() + deadlineMs;
  const results = await mapLimit(targets, 12, async ([cat, schema, schemaComment]) => {
    if (Date.now() > deadline) return [];
    const out = [];
    let pageToken;
    for (let page = 0; page < 10; page++) {
      const q = new URLSearchParams({ parent: `schemas/${cat}.${schema}` });
      if (pageToken) q.set("page_token", pageToken);
      const data = await getJson(`/api/2.1/unity-catalog/skills?${q}`);
      for (const s of data.skills || []) out.push({ ...s, _cat: cat, _schema: schema, _schemaComment: schemaComment });
      pageToken = data.next_page_token;
      if (!pageToken) break;
    }
    return out;
  });
  const skills = results.filter((r) => r.ok).flatMap((r) => r.value);
  const items = [];
  const bySchema = new Map();
  for (const s of skills) {
    if (!s.finalize_time) continue; // still uploading: not downloadable yet
    const fqn = String(s.name).replace(/^skills\//, "");
    const securable = fqn.split(".").slice(2).join(".");
    const bundleName = s.bundle_name || securable;
    if (!/^[A-Za-z0-9._-]+$/.test(bundleName)) continue;
    const prov = parseProvenance(s.comment);
    const item = {
      id: `uc-skill.${fqn}`,
      kind: "skill",
      name: bundleName,
      title: prettify(bundleName),
      publisher: `${s._cat}.${s._schema}`,
      category: "Skills",
      source: "unity-catalog",
      verified: false,
      description: s.description || cleanComment(s.comment) || `Unity Catalog skill ${fqn}.`,
      tags: ["skill", "unity catalog", ...(prov?.plugin ? [prov.plugin] : [])],
      workspaceHost: host,
      version: prov?.version,
      updatedAt: s.update_time,
      uc: { fqn, catalog: s._cat, schema: s._schema, securable, securableType: "SKILL" },
      skill: { uc: { catalog: s._cat, schema: s._schema, securable } },
    };
    items.push(item);
    const key = `${s._cat}.${s._schema}`;
    if (!bySchema.has(key)) bySchema.set(key, { comment: s._schemaComment, plugin: prov?.plugin, version: prov?.version, ids: [] });
    bySchema.get(key).ids.push(item.id);
  }
  for (const [key, info] of bySchema) {
    if (info.ids.length < 2) continue;
    const [cat, schema] = key.split(".");
    items.push({
      id: `uc-plugin.${key}`,
      kind: "plugin",
      name: info.plugin || schema.replaceAll("_", "-"),
      title: `${prettify(info.plugin || schema)} (Unity Catalog)`,
      publisher: key,
      category: "Skills",
      source: "unity-catalog",
      verified: false,
      description: cleanComment(info.comment) || `All ${info.ids.length} skills published in ${key}.`,
      tags: ["plugin", "unity catalog", "skills"],
      version: info.version,
      workspaceHost: host,
      uc: { catalog: cat, schema },
      plugin: { components: info.ids.map((ref) => ({ ref })) },
    });
  }
  return items;
}

const SOURCE_ORDER = { curated: 0, "databricks-system-ai": 1, open: 2, "databricks-managed": 3, "unity-catalog": 4 };

/** Merge item lists (later lists win on id), sort, and mark plugin components that are missing. */
export function mergeItems(...lists) {
  const byId = new Map();
  for (const list of lists) for (const item of list || []) byId.set(item.id, item);
  for (const item of byId.values()) {
    if (item.kind !== "plugin") continue;
    for (const comp of item.plugin.components) if (comp.ref) comp.available = byId.has(comp.ref);
  }
  return [...byId.values()].sort((a, b) => (SOURCE_ORDER[a.source] ?? 9) - (SOURCE_ORDER[b.source] ?? 9) || a.title.localeCompare(b.title));
}

export function countItems(items) {
  return {
    total: items.length,
    mcp: items.filter((i) => i.kind === "mcp").length,
    plugin: items.filter((i) => i.kind === "plugin").length,
    skill: items.filter((i) => i.kind === "skill").length,
  };
}
