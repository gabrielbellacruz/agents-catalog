#!/usr/bin/env node
// agents-mcp-bridge: a stdio MCP server that forwards JSON-RPC messages to a remote
// MCP endpoint (Streamable HTTP) and adds authentication headers to every request.
//
// Header sources, pick one:
//   --host <workspace url> [--profile <name>] [--cli <path>]
//       Databricks: a bearer token from the user's Databricks CLI login, refreshed before expiry.
//   --claude-code-oauth <url fragment>
//       Reuse the OAuth access token Claude Code stored for an MCP server whose URL contains
//       the fragment (for example mcp.figma.com). Read from the macOS Keychain item
//       "Claude Code-credentials" or ~/.claude/.credentials.json. Never refreshed here, so
//       Claude Code's own copy stays valid; sign in again from Claude Code if it expires.
//   --headers-helper <command>
//       Run a command that prints a JSON object of headers, like Claude Code's headersHelper.
//
// Usage: agents-mcp-bridge.cjs --url <mcp url> <header source>
// Run with Node 18+ or with any Electron binary and ELECTRON_RUN_AS_NODE=1.
"use strict";
const { execFile } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const readline = require("node:readline");

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) out[a.slice(2)] = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : "true";
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const URL_ = args.url;
const HOST = args.host;
const PROFILE = args.profile;
const log = (...m) => process.stderr.write(`[agents-mcp-bridge] ${m.join(" ")}\n`);

const MODE = args["claude-code-oauth"] ? "claude-code-oauth" : args["headers-helper"] ? "headers-helper" : "databricks";
if (!URL_ || (MODE === "databricks" && !HOST)) {
  log("usage: --url <mcp url> (--host <workspace url> [--profile <name>] [--cli <path>] | --claude-code-oauth <url fragment> | --headers-helper <command>)");
  process.exit(2);
}

function findCli() {
  const exe = process.platform === "win32" ? "databricks.exe" : "databricks";
  const h = os.homedir();
  const list = [args.cli];
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA || path.join(h, "AppData", "Local");
    list.push(path.join(local, "Microsoft", "WinGet", "Links", exe), path.join(local, "Programs", "databricks", exe));
  } else {
    list.push("/opt/homebrew/bin/databricks", "/usr/local/bin/databricks", path.join(h, ".local", "bin", "databricks"));
  }
  for (const d of (process.env.PATH || "").split(path.delimiter)) if (d) list.push(path.join(d, exe));
  return list.find((p) => p && fs.existsSync(p)) || exe;
}
const CLI = findCli();

let token = null;
let tokenExpiresAt = 0;
let tokenPromise = null;

function fetchToken() {
  const cliArgs = ["auth", "token"];
  if (PROFILE) cliArgs.push("--profile", PROFILE);
  else cliArgs.push("--host", HOST);
  return new Promise((resolve, reject) => {
    execFile(CLI, cliArgs, { timeout: 120000, windowsHide: true }, (err, stdout, stderr) => {
      if (err) return reject(new Error(`databricks auth token failed: ${String(stderr || err.message).trim()}`));
      try {
        const j = JSON.parse(stdout);
        token = j.access_token;
        tokenExpiresAt = j.expiry ? Date.parse(j.expiry) : Date.now() + 30 * 60000;
        resolve(token);
      } catch (e) {
        reject(new Error("could not parse databricks auth token output"));
      }
    });
  });
}

async function getToken(force = false) {
  if (!force && token && tokenExpiresAt - Date.now() > 120000) return token;
  if (!tokenPromise) tokenPromise = fetchToken().finally(() => (tokenPromise = null));
  return tokenPromise;
}

function run(cmd, cmdArgs, opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, cmdArgs, { timeout: 30000, windowsHide: true, maxBuffer: 4 * 1024 * 1024, ...opts }, (err, stdout) => resolve(err ? null : String(stdout)));
  });
}

/** OAuth access token Claude Code stored for an MCP server whose URL contains `fragment`. */
async function claudeCodeOAuthHeaders(fragment) {
  const blobs = [];
  if (process.platform === "darwin" && !process.env.AGENTS_BRIDGE_NO_KEYCHAIN) {
    const user = os.userInfo().username;
    for (const extra of [["-a", user], []]) {
      const out = await run("/usr/bin/security", ["find-generic-password", "-s", "Claude Code-credentials", ...extra, "-w"]);
      if (out && out.trim()) blobs.push(out);
    }
  }
  const configDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
  try {
    blobs.push(fs.readFileSync(path.join(configDir, ".credentials.json"), "utf8"));
  } catch {
    /* no file-based credentials */
  }
  const candidates = [];
  for (const raw of blobs) {
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      continue;
    }
    for (const entry of Object.values(data.mcpOAuth || {})) {
      if (entry && typeof entry === "object" && String(entry.serverUrl || "").includes(fragment) && entry.accessToken) candidates.push(entry);
    }
  }
  if (!candidates.length) throw new Error(`no Claude Code sign-in found for ${fragment}. Open Claude Code, run /mcp, and authenticate that server first.`);
  candidates.sort((a, b) => (b.expiresAt || 0) - (a.expiresAt || 0));
  if (candidates[0].expiresAt && candidates[0].expiresAt < Date.now()) log(`the Claude Code token for ${fragment} looks expired; re-authenticate it from Claude Code (/mcp) if requests fail`);
  return { Authorization: `Bearer ${candidates[0].accessToken}` };
}

async function helperHeaders(command) {
  const out =
    process.platform === "win32" ? await run("cmd.exe", ["/d", "/s", "/c", command]) : await run("/bin/sh", ["-c", command]);
  if (!out) throw new Error("the headers helper failed or printed nothing");
  const parsed = JSON.parse(out);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("the headers helper must print a JSON object");
  return Object.fromEntries(Object.entries(parsed).map(([k, v]) => [k, String(v)]));
}

let cachedHeaders = null;
let cachedAt = 0;
/** Headers to add to each request. Non-Databricks sources are re-read every 5 minutes and after a 401. */
async function getHeaders(force = false) {
  if (MODE === "databricks") return { Authorization: `Bearer ${await getToken(force)}` };
  if (!force && cachedHeaders && Date.now() - cachedAt < 5 * 60000) return cachedHeaders;
  cachedHeaders = MODE === "claude-code-oauth" ? await claudeCodeOAuthHeaders(args["claude-code-oauth"]) : await helperHeaders(args["headers-helper"]);
  cachedAt = Date.now();
  return cachedHeaders;
}

let sessionId = null;
let protocolVersion = null;
const write = (msg) => {
  if (msg && msg.result && msg.result.protocolVersion && msg.result.serverInfo) protocolVersion = msg.result.protocolVersion;
  process.stdout.write(JSON.stringify(msg) + "\n");
};

function rpcError(id, message, code = -32603) {
  if (id === undefined || id === null) return;
  write({ jsonrpc: "2.0", id, error: { code, message } });
}

/** Parse a text/event-stream body and emit each JSON-RPC message in its data fields. */
async function pumpSse(body) {
  const decoder = new TextDecoder();
  let buf = "";
  let data = [];
  const flush = () => {
    if (!data.length) return;
    const text = data.join("\n");
    data = [];
    try {
      const msg = JSON.parse(text);
      for (const m of Array.isArray(msg) ? msg : [msg]) write(m);
    } catch {
      log("ignored non-JSON SSE event");
    }
  };
  for await (const chunk of body) {
    buf += decoder.decode(chunk, { stream: true });
    let idx;
    while ((idx = buf.search(/\r?\n/)) >= 0) {
      const line = buf.slice(0, idx);
      buf = buf.slice(idx + (buf[idx] === "\r" ? 2 : 1));
      if (line === "") flush();
      else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
    }
  }
  flush();
}

async function forward(msg, retried = false) {
  const headers = {
    ...(await getHeaders(retried)),
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "User-Agent": "agents-mcp-bridge/0.1",
  };
  if (sessionId) headers["Mcp-Session-Id"] = sessionId;
  if (protocolVersion) headers["MCP-Protocol-Version"] = protocolVersion;
  const res = await fetch(URL_, { method: "POST", headers, body: JSON.stringify(msg) });
  if ((res.status === 401 || res.status === 403) && !retried) {
    await res.arrayBuffer().catch(() => {});
    return forward(msg, true);
  }
  const sid = res.headers.get("mcp-session-id");
  if (sid) sessionId = sid;
  if (res.status === 202 || res.status === 204) return;
  const ctype = res.headers.get("content-type") || "";
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    let detail = text.slice(0, 500);
    try {
      const j = JSON.parse(text);
      if (j.jsonrpc && (j.error || j.result)) {
        if (msg.id === undefined || msg.id === null) return log(`notification ${msg.method} failed: ${j.error?.message || res.status}`);
        write(j.id === undefined || j.id === null ? { ...j, id: msg.id } : j);
        return;
      }
      detail = j.message || j.error || detail;
    } catch {
      /* not JSON */
    }
    return rpcError(msg.id, `HTTP ${res.status} from ${new URL(URL_).pathname}: ${detail}`);
  }
  if (ctype.includes("text/event-stream")) return pumpSse(res.body);
  const text = await res.text();
  if (!text.trim()) return;
  const parsed = JSON.parse(text);
  for (const m of Array.isArray(parsed) ? parsed : [parsed]) write(m);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const pending = new Set();
rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return log("ignored a line that is not JSON");
  }
  const messages = Array.isArray(msg) ? msg : [msg];
  for (const m of messages) {
    const p = forward(m)
      .catch((e) => {
        log(e.message);
        rpcError(m.id, e.message);
      })
      .finally(() => pending.delete(p));
    pending.add(p);
  }
});
rl.on("close", async () => {
  await Promise.allSettled([...pending]);
  if (sessionId) {
    try {
      await fetch(URL_, { method: "DELETE", headers: { ...(await getHeaders()), "Mcp-Session-Id": sessionId } });
    } catch {
      /* best effort */
    }
  }
  process.exit(0);
});
getHeaders().catch((e) => log(e.message));
