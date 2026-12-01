// Generated from shared/entries.mjs by scripts/sync-shared.mjs. Do not edit.
// Pure functions that turn a catalog MCP item into Claude Code / Claude Desktop
// config entries. Shared by the desktop client (Node) and the web catalog (browser).

export const CLAUDE_CODE_OAUTH = {
  callbackPort: 3118,
  clientId: "https://claude.ai/oauth/claude-code-client-metadata",
};

/** Replace ${input:KEY} placeholders anywhere in a JSON-like value. */
export function substituteInputs(value, inputs = {}) {
  if (typeof value === "string") {
    return value.replace(/\$\{input:([A-Za-z0-9_]+)\}/g, (_, key) => {
      if (!(key in inputs) || inputs[key] === "") throw new Error(`Missing required value: ${key}`);
      return inputs[key];
    });
  }
  if (Array.isArray(value)) return value.map((v) => substituteInputs(v, inputs));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, substituteInputs(v, inputs)]));
  }
  return value;
}

/** Quote one argument for a POSIX shell. */
export function shQuote(arg) {
  if (/^[A-Za-z0-9_\/.:=@%+,-]+$/.test(arg)) return arg;
  return `'${String(arg).replace(/'/g, `'\\''`)}'`;
}

/** User-supplied inputs over each input's declared default; blank values fall back to the default. */
export function effectiveInputs(item, inputs = {}) {
  const out = {};
  for (const def of item.mcp?.inputs || []) if (def.default !== undefined && def.default !== "") out[def.key] = def.default;
  for (const [k, v] of Object.entries(inputs || {})) if (v !== undefined && v !== "") out[k] = v;
  return out;
}

function isWin(ctx) {
  return ctx.platform === "win32";
}

function needsDatabricksBridge(mcp) {
  return mcp.auth === "databricks";
}

/**
 * Build the stdio entry that runs the bundled Databricks bridge.
 * ctx.bridge = { command, args, env } describes how to launch the bridge script;
 * ctx.databricks = { host, profile, cli } carries the auth settings.
 */
function bridgeEntry(mcp, item, ctx) {
  if (!ctx.bridge) throw new Error("The Databricks bridge is only available from the Agents Catalog desktop client");
  const host = ctx.databricks?.host || item.workspaceHost;
  const args = [...ctx.bridge.args, "--url", mcp.url, "--host", host];
  if (ctx.databricks?.profile) args.push("--profile", ctx.databricks.profile);
  if (ctx.databricks?.cli) args.push("--cli", ctx.databricks.cli);
  return { command: ctx.bridge.command, args, env: { ...(ctx.bridge.env || {}) } };
}

/**
 * Claude Desktop entry that reuses a sign-in Claude Code already holds, for servers whose
 * OAuth only admits approved clients (Figma). The bridge reads the token at request time.
 */
function claudeCodeOAuthEntry(mcp, ctx) {
  if (!ctx.bridge) throw new Error("Claude Desktop setup for this server needs the Agents Catalog desktop client");
  return {
    command: ctx.bridge.command,
    args: [...ctx.bridge.args, "--url", mcp.url, "--claude-code-oauth", mcp.desktopAuth.match],
    env: { ...(ctx.bridge.env || {}) },
  };
}

/** Wrap a local command so Claude Desktop gets the user's login-shell PATH (macOS) or cmd.exe (Windows). */
function desktopShellCommand(command, args, ctx) {
  if (isWin(ctx)) {
    const launcher = /^(npx|uvx|npm|pnpm|yarn|bunx)$/i.test(command) ? ["/c", command, ...args] : null;
    return launcher ? { command: "cmd", args: launcher } : { command, args };
  }
  const line = ["exec", command, ...args].map((a, i) => (i === 0 ? a : shQuote(a))).join(" ");
  return { command: "/bin/zsh", args: ["-lc", line] };
}

export function buildClaudeCodeEntry(item, ctx = {}) {
  const { inputs: _defs, desktopUrl: _d, desktopAuth: _a, ...spec } = item.mcp;
  const mcp = substituteInputs(spec, effectiveInputs(item, ctx.inputs));
  if (mcp.transport === "http") {
    if (needsDatabricksBridge(mcp)) return { type: "stdio", ...bridgeEntry(mcp, item, ctx) };
    const entry = { type: "http", url: mcp.url };
    if (mcp.auth === "databricks-oauth") entry.oauth = { ...CLAUDE_CODE_OAUTH };
    if (mcp.headers) entry.headers = mcp.headers;
    return entry;
  }
  if (mcp.transport === "stdio") {
    let command = mcp.command;
    let args = mcp.args || [];
    if (isWin(ctx) && /^(npx|uvx|npm|pnpm|yarn|bunx)$/i.test(command)) {
      args = ["/c", command, ...args];
      command = "cmd";
    }
    const entry = { type: "stdio", command, args };
    if (mcp.env && Object.keys(mcp.env).length) entry.env = mcp.env;
    return entry;
  }
  throw new Error(`Unsupported transport ${mcp.transport}`);
}

export function buildDesktopEntry(item, ctx = {}) {
  const { inputs: _defs, ...spec } = item.mcp;
  const mcp = substituteInputs(spec, effectiveInputs(item, ctx.inputs));
  if (mcp.transport === "http") {
    if (mcp.auth === "databricks" || mcp.auth === "databricks-oauth") return bridgeEntry(mcp, item, ctx);
    if (mcp.desktopAuth?.type === "claude-code-oauth") return claudeCodeOAuthEntry(mcp, ctx);
    // Some servers document a different URL for mcp-remote clients (for example AWS's ?oauth=initialize).
    const args = ["-y", "mcp-remote", mcp.desktopUrl || mcp.url];
    const env = {};
    for (const [name, value] of Object.entries(mcp.headers || {})) {
      const envName = `MCP_HEADER_${name.replace(/[^A-Za-z0-9]/g, "_").toUpperCase()}`;
      args.push("--header", `${name}:\${${envName}}`);
      env[envName] = value;
    }
    const entry = desktopShellCommand("npx", args, ctx);
    if (Object.keys(env).length) entry.env = env;
    return entry;
  }
  if (mcp.transport === "stdio") {
    const entry = desktopShellCommand(mcp.command, mcp.args || [], ctx);
    if (mcp.env && Object.keys(mcp.env).length) entry.env = mcp.env;
    return entry;
  }
  throw new Error(`Unsupported transport ${mcp.transport}`);
}

/** The `claude mcp add` command a user could run by hand (shown in the web catalog). */
export function claudeMcpAddCommand(item) {
  const mcp = item.mcp;
  const name = item.name;
  if (mcp.transport === "http" && mcp.auth !== "databricks") {
    const headers = Object.entries(mcp.headers || {})
      .map(([k, v]) => ` --header ${shQuote(`${k}: ${v.replace(/\$\{input:([A-Za-z0-9_]+)\}/g, "<$1>")}`)}`)
      .join("");
    return `claude mcp add --scope user --transport http ${shQuote(name)} ${shQuote(mcp.url)}${headers}`;
  }
  if (mcp.transport === "stdio") {
    const args = (mcp.args || []).map((a) => shQuote(a.replace(/\$\{input:([A-Za-z0-9_]+)\}/g, "<$1>")));
    return `claude mcp add --scope user ${shQuote(name)} -- ${shQuote(mcp.command)} ${args.join(" ")}`.trim();
  }
  return `ug mcp add   # or install with the Agents Catalog desktop client`;
}

/** Does an existing config entry point at the same server as this item? */
export function entryMatchesItem(entry, item) {
  if (!entry || !item.mcp) return false;
  const haystack = JSON.stringify(entry);
  if (item.mcp.url) return haystack.includes(item.mcp.url.replace(/\/+$/, ""));
  if (item.mcp.transport === "stdio") {
    const pkg = (item.mcp.args || []).find((a) => !a.startsWith("-") && !a.includes("${input:"));
    return Boolean(pkg) && haystack.includes(pkg.replace(/@latest$/, ""));
  }
  return false;
}
