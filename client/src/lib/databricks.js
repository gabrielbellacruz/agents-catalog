// Databricks authentication through the user's own Databricks CLI login.
// The client never stores tokens: it asks `databricks auth token` when it needs one.
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { home, platform } from "./paths.js";

export function normalizeHost(raw) {
  if (!raw) return "";
  let h = String(raw).trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(h)) h = `https://${h}`;
  return h.toLowerCase();
}

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 120_000, windowsHide: true, ...opts }, (err, stdout, stderr) => {
      if (err) {
        err.stderr = String(stderr || "").trim();
        return reject(err);
      }
      resolve(String(stdout));
    });
  });
}

/** Locate the Databricks CLI. GUI apps on macOS do not inherit the shell PATH, so check common spots. */
export async function findDatabricksCli(preferred) {
  const exe = platform() === "win32" ? "databricks.exe" : "databricks";
  const candidates = [];
  if (preferred) candidates.push(preferred);
  const h = home();
  if (platform() === "win32") {
    const local = process.env.LOCALAPPDATA || path.join(h, "AppData", "Local");
    candidates.push(
      path.join(local, "Microsoft", "WinGet", "Links", exe),
      path.join(local, "Programs", "databricks", exe),
      path.join(h, ".databricks", "bin", exe),
      path.join("C:\\", "Program Files", "Databricks", exe),
    );
  } else {
    candidates.push("/opt/homebrew/bin/databricks", "/usr/local/bin/databricks", path.join(h, ".local", "bin", "databricks"), path.join(h, "bin", "databricks"), "/usr/bin/databricks");
  }
  for (const dir of (process.env.PATH || "").split(path.delimiter)) if (dir) candidates.push(path.join(dir, exe));
  for (const c of candidates) {
    try {
      if (fs.statSync(c).isFile()) return c;
    } catch {
      /* keep looking */
    }
  }
  if (platform() !== "win32") {
    try {
      const out = (await run("/bin/zsh", ["-lc", "command -v databricks"], { timeout: 15_000 })).trim();
      if (out && fs.existsSync(out)) return out;
    } catch {
      /* not on the login PATH either */
    }
  }
  return null;
}

/** Profile names and hosts from ~/.databrickscfg. Credentials in the file are never read into memory beyond parsing. */
export function listProfiles() {
  const file = process.env.DATABRICKS_CONFIG_FILE && !process.env.AGENTS_TEST_HOME ? process.env.DATABRICKS_CONFIG_FILE : path.join(home(), ".databrickscfg");
  if (!fs.existsSync(file)) return [];
  const profiles = [];
  let current = null;
  for (const raw of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    const section = /^\[([^\]]+)\]$/.exec(line);
    if (section) {
      current = section[1] === "__settings__" ? null : { name: section[1], host: "", authType: "" };
      if (current) profiles.push(current);
      continue;
    }
    if (!current) continue;
    const kv = /^([A-Za-z_]+)\s*=\s*(.*)$/.exec(line);
    if (!kv) continue;
    if (kv[1] === "host") current.host = normalizeHost(kv[2]);
    if (kv[1] === "auth_type") current.authType = kv[2];
    if (kv[1] === "account_id") current.account = true;
  }
  return profiles.filter((p) => p.host && !p.host.includes("accounts."));
}

export function profilesForHost(host) {
  const h = normalizeHost(host);
  return listProfiles().filter((p) => p.host === h);
}

const tokenCache = new Map();

/** Get an OAuth access token for `host` from the Databricks CLI (cached until shortly before expiry). */
export async function getToken({ host, profile, cli }) {
  const key = `${normalizeHost(host)}|${profile || ""}`;
  const hit = tokenCache.get(key);
  if (hit && hit.expiresAt - Date.now() > 120_000) return hit.token;
  const exe = await findDatabricksCli(cli);
  if (!exe) throw Object.assign(new Error("The Databricks CLI was not found. Install it, then sign in with `databricks auth login`."), { code: "NO_CLI" });
  const args = ["auth", "token"];
  if (profile) args.push("--profile", profile);
  else args.push("--host", normalizeHost(host));
  let out;
  try {
    out = await run(exe, args);
  } catch (e) {
    throw Object.assign(new Error(`Databricks sign-in needed for ${normalizeHost(host)}. ${e.stderr || e.message}`.trim()), { code: "AUTH" });
  }
  const json = JSON.parse(out);
  if (!json.access_token) throw Object.assign(new Error("The Databricks CLI returned no access token"), { code: "AUTH" });
  const expiresAt = json.expiry ? Date.parse(json.expiry) : Date.now() + 30 * 60_000;
  tokenCache.set(key, { token: json.access_token, expiresAt });
  return json.access_token;
}

/** Start an interactive browser login with the Databricks CLI. */
export async function login({ host, profile, cli }) {
  const exe = await findDatabricksCli(cli);
  if (!exe) throw new Error("The Databricks CLI was not found.");
  const args = ["auth", "login", "--host", normalizeHost(host)];
  if (profile) args.push("--profile", profile);
  await run(exe, args, { timeout: 300_000 });
  tokenCache.clear();
}

export async function databricksFetch(url, { host, profile, cli, accept = "application/json", timeoutMs = 60_000 } = {}) {
  const token = await getToken({ host, profile, cli });
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: accept }, redirect: "manual", signal: ctrl.signal });
    if (res.status >= 300 && res.status < 400) {
      throw Object.assign(new Error(`${url} redirected to a login page. Check that you can open the catalog app in your browser.`), { status: res.status });
    }
    if (!res.ok) throw Object.assign(new Error(`${new URL(url).pathname} returned HTTP ${res.status}`), { status: res.status });
    return res;
  } finally {
    clearTimeout(timer);
  }
}
