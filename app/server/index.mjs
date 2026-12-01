// Agents Catalog: a Databricks App serving an MCP / plugin / skill marketplace.
// Zero npm dependencies: Node's http module, global fetch and a tiny zip writer.
import http from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { HOST, apiFetch, apiGetJson, encodePath } from "./databricks.mjs";
import { CONFIG_DIR, RELEASES_DIR as RELEASES_PATH } from "./config.mjs";
import { fetchUcSkillFiles, findItem, getCatalog } from "./catalog.mjs";
import { buildZip } from "./shared/zip.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC_DIR = path.join(ROOT, "public");
const PORT = Number(process.env.DATABRICKS_APP_PORT || process.env.PORT || 8000);

export const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
};

function sendJson(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(data),
  });
  res.end(data);
}

function sendError(res, err) {
  const status = err.status && err.status >= 400 && err.status < 600 ? err.status : 500;
  console.error(`[error] ${err.message}`);
  sendJson(res, status, { error: err.message });
}

function safeName(name) {
  return String(name).replace(/[^A-Za-z0-9._-]/g, "_");
}

async function serveStatic(req, res, pathname) {
  const rel = pathname === "/" ? "/index.html" : pathname;
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return sendJson(res, 404, { error: "Not found" });
  try {
    const s = await stat(file);
    if (!s.isFile()) throw new Error("not a file");
    const body = await readFile(file);
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(file)] || "application/octet-stream",
      "Cache-Control": "no-cache",
      "X-Content-Type-Options": "nosniff",
    });
    res.end(body);
  } catch {
    // Single-page app: unknown non-API paths fall back to index.html.
    const body = await readFile(path.join(PUBLIC_DIR, "index.html"));
    res.writeHead(200, { "Content-Type": MIME[".html"], "Cache-Control": "no-cache" });
    res.end(body);
  }
}

async function skillBundle(item) {
  if (item.kind !== "skill") throw Object.assign(new Error("Item is not a skill"), { status: 400 });
  if (item.skill.files) {
    return Object.fromEntries(Object.entries(item.skill.files).map(([k, v]) => [k, Buffer.from(v, "utf8")]));
  }
  return fetchUcSkillFiles(item.skill.uc);
}

/** Find a skill by catalog id, including inline skills that live inside a plugin. */
async function resolveSkill(id) {
  const catalog = await getCatalog();
  const direct = findItem(catalog, id);
  if (direct) return direct;
  const m = /^(.+)#skill:(.+)$/.exec(id);
  if (m) {
    const plugin = findItem(catalog, m[1]);
    const comp = plugin?.plugin?.components.find((c) => c.kind === "skill" && c.name === m[2]);
    if (comp) return { kind: "skill", name: comp.name, skill: { files: comp.files } };
  }
  throw Object.assign(new Error(`Unknown item ${id}`), { status: 404 });
}

async function listReleases() {
  if (!RELEASES_PATH) return [];
  try {
    const data = await apiGetJson(`/api/2.0/fs/directories${encodePath(RELEASES_PATH)}`);
    return (data.contents || [])
      .filter((e) => !e.is_directory)
      .map((e) => ({
        name: e.name || e.path.split("/").pop(),
        size: e.file_size,
        modifiedAt: e.last_modified ? new Date(e.last_modified).toISOString() : undefined,
        url: `download/${encodeURIComponent(e.name || e.path.split("/").pop())}`,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch (e) {
    if (e.status === 404) return [];
    throw e;
  }
}

async function githubLink() {
  try {
    const repo = (await getCatalog()).settings?.githubRepo;
    return repo && /^[\w.-]+\/[\w.-]+$/.test(repo) ? `https://github.com/${repo}/releases/latest` : null;
  } catch {
    return null;
  }
}

const routes = {
  "GET /api/health": async (_req, res) =>
    sendJson(res, 200, {
      ok: true,
      workspaceHost: HOST,
      releasesDir: RELEASES_PATH || null,
      configDir: CONFIG_DIR || null,
      injected: { RELEASES_VOLUME: process.env.RELEASES_VOLUME || null, CONFIG_VOLUME: process.env.CONFIG_VOLUME || null },
    }),

  "GET /api/catalog": async (_req, res, url) => {
    const catalog = await getCatalog({ refresh: url.searchParams.get("refresh") === "1" });
    sendJson(res, 200, catalog);
  },

  "GET /api/me": async (req, res) => {
    sendJson(res, 200, {
      user: req.headers["x-forwarded-email"] || req.headers["x-forwarded-preferred-username"] || null,
    });
  },

  "GET /api/skills/files": async (_req, res, url) => {
    const item = await resolveSkill(url.searchParams.get("id") || "");
    const files = await skillBundle(item);
    sendJson(res, 200, {
      name: item.name,
      files: Object.fromEntries(Object.entries(files).map(([k, v]) => [k, v.toString("base64")])),
    });
  },

  "GET /api/skills/zip": async (_req, res, url) => {
    const item = await resolveSkill(url.searchParams.get("id") || "");
    const files = await skillBundle(item);
    const name = safeName(item.name);
    const zip = buildZip(Object.fromEntries(Object.entries(files).map(([k, v]) => [`${name}/${k}`, v])));
    res.writeHead(200, {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${name}.zip"`,
      "Content-Length": zip.length,
    });
    res.end(zip);
  },

  "GET /api/releases": async (_req, res) => {
    sendJson(res, 200, {
      releases: await listReleases(),
      github: await githubLink(),
    });
  },
};

async function download(req, res, name) {
  if (!RELEASES_PATH || !/^[A-Za-z0-9 ._()+-]+$/.test(name)) return sendJson(res, 404, { error: "Not found" });
  const upstream = await apiFetch(`/api/2.0/fs/files${encodePath(`${RELEASES_PATH}/${name}`)}`, { timeoutMs: 110_000 });
  const headers = {
    "Content-Type": "application/octet-stream",
    "Content-Disposition": `attachment; filename="${name}"`,
  };
  const len = upstream.headers.get("content-length");
  if (len) headers["Content-Length"] = len;
  res.writeHead(200, headers);
  Readable.fromWeb(upstream.body).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  const pathname = decodeURIComponent(url.pathname);
  try {
    const handler = routes[`${req.method} ${pathname}`];
    if (handler) return await handler(req, res, url);
    if (req.method === "GET" && pathname.startsWith("/download/")) return await download(req, res, pathname.slice(10));
    if (pathname.startsWith("/api/")) return sendJson(res, 404, { error: "Not found" });
    if (req.method === "GET" || req.method === "HEAD") return await serveStatic(req, res, pathname);
    sendJson(res, 405, { error: "Method not allowed" });
  } catch (err) {
    if (!res.headersSent) sendError(res, err);
    else res.destroy(err);
  }
});

if (!process.env.AGENTS_NO_LISTEN) server.listen(PORT, "0.0.0.0", () => {
  console.log(`Agents Catalog listening on 0.0.0.0:${PORT} (workspace ${HOST || "unset"})`);
  getCatalog().catch((e) => console.error(`[warmup] ${e.message}`));
});

process.on("SIGTERM", () => server.close(() => process.exit(0)));
