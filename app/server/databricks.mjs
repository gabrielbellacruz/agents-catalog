// Minimal Databricks REST client with no npm dependencies.
// In Databricks Apps it authenticates as the app's service principal using the
// auto-injected DATABRICKS_CLIENT_ID / DATABRICKS_CLIENT_SECRET (OAuth M2M).
// For local development it falls back to the Databricks CLI:
//   DATABRICKS_CONFIG_PROFILE=<profile> npm start
import { execFile } from "node:child_process";

export function normalizeHost(raw) {
  if (!raw) return "";
  let host = String(raw).trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(host)) host = `https://${host}`;
  return host;
}

export const HOST = normalizeHost(process.env.DATABRICKS_HOST || "");

let cached = { token: null, expiresAt: 0 };
let inflight = null;

async function fetchM2MToken() {
  const id = process.env.DATABRICKS_CLIENT_ID;
  const secret = process.env.DATABRICKS_CLIENT_SECRET;
  const body = new URLSearchParams({ grant_type: "client_credentials", scope: "all-apis" });
  const res = await fetch(`${HOST}/oidc/v1/token`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: "Basic " + Buffer.from(`${id}:${secret}`).toString("base64"),
    },
    body,
  });
  if (!res.ok) throw new Error(`OAuth M2M token request failed: HTTP ${res.status}`);
  const json = await res.json();
  return { token: json.access_token, expiresAt: Date.now() + (json.expires_in || 3600) * 1000 };
}

function fetchCliToken() {
  const args = ["auth", "token"];
  if (process.env.DATABRICKS_CONFIG_PROFILE) args.push("--profile", process.env.DATABRICKS_CONFIG_PROFILE);
  else if (HOST) args.push("--host", HOST);
  return new Promise((resolve, reject) => {
    execFile(process.env.DATABRICKS_CLI || "databricks", args, { timeout: 60_000 }, (err, stdout) => {
      if (err) return reject(new Error(`databricks auth token failed: ${err.message}`));
      try {
        const json = JSON.parse(stdout);
        const expiresAt = json.expiry ? Date.parse(json.expiry) : Date.now() + 30 * 60_000;
        resolve({ token: json.access_token, expiresAt });
      } catch (e) {
        reject(new Error("Could not parse databricks auth token output"));
      }
    });
  });
}

export async function getToken() {
  if (cached.token && Date.now() < cached.expiresAt - 120_000) return cached.token;
  if (!inflight) {
    const source = process.env.DATABRICKS_CLIENT_ID && process.env.DATABRICKS_CLIENT_SECRET ? fetchM2MToken : fetchCliToken;
    inflight = source()
      .then((t) => {
        cached = t;
        return t.token;
      })
      .finally(() => {
        inflight = null;
      });
  }
  return inflight;
}

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function apiFetch(path, { method = "GET", timeoutMs = 30_000 } = {}) {
  if (!HOST) throw new ApiError(500, "DATABRICKS_HOST is not set");
  const token = await getToken();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${HOST}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}` },
      signal: ctrl.signal,
    });
    if (!res.ok) {
      let detail = "";
      try {
        const body = await res.json();
        detail = body.message || body.error_code || "";
      } catch {
        /* non-JSON error body */
      }
      throw new ApiError(res.status, `${method} ${path.split("?")[0]} failed: HTTP ${res.status} ${detail}`.trim());
    }
    return res;
  } finally {
    clearTimeout(timer);
  }
}

export async function apiGetJson(path, opts) {
  const res = await apiFetch(path, opts);
  return res.json();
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

/** Encode each path segment, keeping the slashes. */
export function encodePath(p) {
  return p
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}
