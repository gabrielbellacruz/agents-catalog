// Fetches the remote catalog from the Databricks App, with an offline cache and a bundled fallback.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { databricksFetch, normalizeHost } from "./databricks.js";
import { stateDir } from "./paths.js";
import { countItems, listMcpServices, listSkills, mergeItems } from "../shared/uc-discovery.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FALLBACK = path.join(HERE, "..", "fallback-catalog.json");
const cacheFile = () => path.join(stateDir(), "catalog-cache.json");

export function appBaseUrl(catalogUrl) {
  return String(catalogUrl || "").trim().replace(/\/+$/, "").replace(/\/api\/catalog$/, "");
}

/** The workspace that hosts a Databricks App URL, needed to mint the right token. */
export function workspaceHostFor(settings) {
  return normalizeHost(settings.databricksHost || "");
}

export async function fetchCatalog(settings, { refresh = false, discover = true } = {}) {
  const base = appBaseUrl(settings.catalogUrl);
  let result;
  if (!base) result = loadOffline("No catalog URL is configured");
  else {
    try {
      const res = await databricksFetch(`${base}/api/catalog${refresh ? "?refresh=1" : ""}`, {
        host: workspaceHostFor(settings),
        profile: settings.databricksProfile,
        cli: settings.databricksCli,
      });
      const catalog = await res.json();
      if (!Array.isArray(catalog.items)) throw new Error("The catalog response has no items");
      result = { catalog, origin: "remote", error: null };
    } catch (e) {
      result = loadOffline(e.message);
    }
  }
  if (discover) await discoverAsUser(result, settings);
  if (result.origin === "remote" || result.discovered) {
    fs.mkdirSync(stateDir(), { recursive: true });
    fs.writeFileSync(cacheFile(), JSON.stringify(result.catalog));
  }
  return result;
}

/**
 * Add the Unity Catalog MCP services and skills this user can see, queried directly
 * from the workspace with the user's own login. The app's service principal may see less.
 */
async function discoverAsUser(result, settings) {
  const host = workspaceHostFor(settings) || normalizeHost(result.catalog.workspaceHost);
  if (!host) return;
  const auth = { host, profile: settings.databricksProfile, cli: settings.databricksCli, timeoutMs: 15_000 };
  const getJson = async (p) => (await databricksFetch(`${host}${p}`, auth)).json();
  const [mcp, skills] = await Promise.allSettled([listMcpServices({ getJson, host }), listSkills({ getJson, host, deadlineMs: 20_000 })]);
  const hidden = new Set(result.catalog.hidden || []);
  const known = new Set(result.catalog.items.map((i) => i.id));
  const added = [mcp, skills]
    .filter((r) => r.status === "fulfilled")
    .flatMap((r) => r.value)
    .filter((i) => !hidden.has(i.id) && !known.has(i.id));
  const failed = [mcp, skills].filter((r) => r.status === "rejected").map((r) => r.reason.message);
  if (failed.length && !result.error) result.catalog.warnings = [...(result.catalog.warnings || []), `Live Unity Catalog lookup incomplete: ${failed[0]}`];
  if (added.length) {
    result.catalog.items = mergeItems(result.catalog.items, added);
    result.catalog.counts = countItems(result.catalog.items);
  }
  result.discovered = added.length;
  result.catalog.workspaceHost ||= host;
}

function loadOffline(error) {
  try {
    const catalog = JSON.parse(fs.readFileSync(cacheFile(), "utf8"));
    return { catalog, origin: "cache", error };
  } catch {
    const catalog = JSON.parse(fs.readFileSync(FALLBACK, "utf8"));
    return { catalog, origin: "bundled", error };
  }
}

/** Download a Unity Catalog skill bundle: directly from the workspace with the user's permissions, else via the app. */
export async function fetchUcSkill(item, settings) {
  const auth = { host: workspaceHostFor(settings) || item.workspaceHost, profile: settings.databricksProfile, cli: settings.databricksCli };
  const host = normalizeHost(item.workspaceHost || auth.host);
  const { catalog, schema, securable } = item.skill.uc;
  const root = ["Skills", catalog, schema, securable].map(encodeURIComponent).join("/");
  try {
    const files = {};
    const pending = [root];
    const prefix = `/Skills/${catalog}/${schema}/${securable}/`;
    while (pending.length) {
      const dir = pending.shift();
      let pageToken;
      do {
        const q = pageToken ? `?page_token=${encodeURIComponent(pageToken)}` : "";
        const res = await databricksFetch(`${host}/api/2.0/fs/directories/${dir}${q}`, auth);
        const data = await res.json();
        for (const e of data.contents || []) {
          if (e.is_directory) pending.push(e.path.replace(/^\/+|\/+$/g, "").split("/").map(encodeURIComponent).join("/"));
          else files[e.path.slice(prefix.length)] = null;
        }
        pageToken = data.next_page_token;
      } while (pageToken);
    }
    for (const rel of Object.keys(files)) {
      const res = await databricksFetch(`${host}/api/2.0/fs/files/${root}/${rel.split("/").map(encodeURIComponent).join("/")}`, { ...auth, accept: "*/*" });
      files[rel] = Buffer.from(await res.arrayBuffer());
    }
    if (!Object.keys(files).length) throw new Error("empty skill bundle");
    return files;
  } catch (direct) {
    const base = appBaseUrl(settings.catalogUrl);
    if (!base) throw direct;
    const res = await databricksFetch(`${base}/api/skills/files?id=${encodeURIComponent(item.id)}`, auth);
    const data = await res.json();
    return Object.fromEntries(Object.entries(data.files).map(([k, v]) => [k, Buffer.from(v, "base64")]));
  }
}
