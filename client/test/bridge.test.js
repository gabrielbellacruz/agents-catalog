// Exercises the stdio bridge against a local mock MCP server and a fake Databricks CLI.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BRIDGE = path.join(HERE, "..", "bridge", "agents-mcp-bridge.cjs");

function fakeCli(dir, token) {
  const file = path.join(dir, "databricks");
  const counter = path.join(dir, "calls");
  fs.writeFileSync(
    file,
    `#!/bin/sh\necho x >> "${counter}"\nprintf '{"access_token":"${token}","token_type":"Bearer","expiry":"2099-01-01T00:00:00Z"}'\n`,
    { mode: 0o755 },
  );
  return { file, calls: () => fs.readFileSync(counter, "utf8").trim().split("\n").length };
}

test("bridge forwards JSON and SSE responses with the CLI token and session id", { skip: process.platform === "win32" }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agents-bridge-"));
  const cli = fakeCli(dir, "tok-123");
  const seen = [];
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    seen.push({ method: req.method, auth: req.headers.authorization, session: req.headers["mcp-session-id"], proto: req.headers["mcp-protocol-version"], body });
    if (req.headers.authorization !== "Bearer tok-123") {
      res.writeHead(401).end();
      return;
    }
    if (req.method === "DELETE") return res.writeHead(200).end();
    const msg = JSON.parse(body);
    if (msg.method === "initialize") {
      res.writeHead(200, { "Content-Type": "application/json", "Mcp-Session-Id": "sess-1" });
      return res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-06-18", serverInfo: { name: "mock" }, capabilities: {} } }));
    }
    if (msg.method === "notifications/initialized") return res.writeHead(202).end();
    if (msg.method === "tools/list") {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "echo" }] } })}\n\n`);
      return res.end();
    }
    res.writeHead(500, { "Content-Type": "application/json" }).end(JSON.stringify({ message: "boom" }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}/mcp`;

  const child = spawn(process.execPath, [BRIDGE, "--url", url, "--host", "https://example.cloud.databricks.com", "--cli", cli.file], { stdio: ["pipe", "pipe", "pipe"] });
  const lines = readline.createInterface({ input: child.stdout });
  const responses = new Map();
  const waiters = new Map();
  lines.on("line", (l) => {
    const m = JSON.parse(l);
    responses.set(m.id, m);
    waiters.get(m.id)?.(m);
  });
  const call = (msg) =>
    new Promise((resolve) => {
      waiters.set(msg.id, resolve);
      child.stdin.write(JSON.stringify(msg) + "\n");
    });

  const init = await call({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
  assert.equal(init.result.serverInfo.name, "mock");
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  const tools = await call({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  assert.deepEqual(tools.result.tools, [{ name: "echo" }]);
  const bad = await call({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "x" } });
  assert.match(bad.error.message, /HTTP 500.*boom/);

  child.stdin.end();
  await new Promise((r) => child.on("exit", r));
  server.close();

  assert.ok(seen.every((s) => s.auth === "Bearer tok-123"));
  const list = seen.find((s) => s.body.includes("tools/list"));
  assert.equal(list.session, "sess-1");
  assert.equal(list.proto, "2025-06-18");
  assert.ok(seen.some((s) => s.method === "DELETE"), "session is closed on exit");
  assert.equal(cli.calls(), 1, "token is cached between requests");
});

async function headerProbe(extraArgs, extraEnv = {}) {
  const seen = [];
  const server = http.createServer(async (req, res) => {
    for await (const _ of req);
    seen.push(req.headers.authorization || req.headers["x-api-key"]);
    if (req.method === "DELETE") return res.writeHead(200).end();
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-06-18", serverInfo: { name: "mock" }, capabilities: {} } }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}/mcp`;
  const child = spawn(process.execPath, [BRIDGE, "--url", url, ...extraArgs(url)], { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, AGENTS_BRIDGE_NO_KEYCHAIN: "1", ...extraEnv } });
  const first = await new Promise((resolve) => {
    readline.createInterface({ input: child.stdout }).once("line", (l) => resolve(JSON.parse(l)));
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }) + "\n");
  });
  child.stdin.end();
  await new Promise((r) => child.on("exit", r));
  server.close();
  return { first, seen };
}

test("bridge reuses a Claude Code OAuth token for the matching server", { skip: process.platform === "win32" }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agents-cc-"));
  fs.writeFileSync(
    path.join(dir, ".credentials.json"),
    JSON.stringify({
      mcpOAuth: {
        old: { serverUrl: "http://127.0.0.1/mcp", accessToken: "old-token", expiresAt: 1 },
        other: { serverUrl: "https://elsewhere.example/mcp", accessToken: "wrong", expiresAt: 9e15 },
        fresh: { serverUrl: "http://127.0.0.1/mcp", accessToken: "fresh-token", expiresAt: 9e15 },
      },
    }),
  );
  const { first, seen } = await headerProbe(() => ["--claude-code-oauth", "127.0.0.1"], { CLAUDE_CONFIG_DIR: dir });
  assert.equal(first.result.serverInfo.name, "mock");
  assert.ok(seen.length >= 1 && seen.every((h) => h === "Bearer fresh-token"), JSON.stringify(seen));
});

test("bridge reports a clear error when Claude Code has no sign-in for the server", { skip: process.platform === "win32" }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agents-cc-"));
  const { first } = await headerProbe(() => ["--claude-code-oauth", "mcp.figma.com"], { CLAUDE_CONFIG_DIR: dir });
  assert.match(first.error.message, /no Claude Code sign-in found for mcp\.figma\.com/);
});

test("bridge adds headers printed by a headers helper", { skip: process.platform === "win32" }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agents-hh-"));
  const helper = path.join(dir, "helper.sh");
  fs.writeFileSync(helper, `#!/bin/sh\necho '{"x-api-key": "k-123"}'\n`, { mode: 0o755 });
  const { seen } = await headerProbe(() => ["--headers-helper", helper]);
  assert.ok(seen.length >= 1 && seen.every((h) => h === "k-123"));
});
