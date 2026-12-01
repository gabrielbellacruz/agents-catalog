// Run with: npm test (from client/). Everything happens inside a throwaway fake HOME.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const fallback = JSON.parse(fs.readFileSync(path.join(HERE, "..", "src", "fallback-catalog.json"), "utf8"));

const paths = await import("../src/lib/paths.js");
const { updateMcpServers } = await import("../src/lib/json-config.js");
const installer = await import("../src/lib/installer.js");
const { buildDesktopEntry, buildClaudeCodeEntry } = await import("../src/shared/entries.mjs");

let HOME;
const sha = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
const readJson = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
const settings = { desktopVariant: "auto", databricksHost: "https://example.cloud.databricks.com", databricksProfile: "ws" };
const runtime = { execPath: process.execPath, bridgeSource: path.join(HERE, "..", "bridge", "agents-mcp-bridge.cjs") };

const systemAiGithub = {
  id: "system-ai.github",
  kind: "mcp",
  name: "system-ai-github",
  title: "GitHub (system.ai)",
  source: "databricks-system-ai",
  workspaceHost: "https://example.cloud.databricks.com",
  mcp: { transport: "http", url: "https://example.cloud.databricks.com/ai-gateway/mcp-services/system.ai.github", auth: "databricks-oauth" },
};
const items = [...fallback.items, systemAiGithub];
const byId = new Map(items.map((i) => [i.id, i]));
const item = (id) => byId.get(id);

function seedHome() {
  HOME = fs.mkdtempSync(path.join(os.tmpdir(), "agents-test-"));
  process.env.AGENTS_TEST_HOME = HOME;
  process.env.AGENTS_TEST_PLATFORM = "darwin";
  const claudeDir = path.join(HOME, ".claude");
  fs.mkdirSync(claudeDir, { recursive: true });
  // Mimic a real machine: Claude Code state, UG CLI config, and a 3p Claude Desktop.
  fs.writeFileSync(
    path.join(HOME, ".claude.json"),
    JSON.stringify(
      {
        numStartups: 42,
        projects: { "/x": { allowedTools: [] } },
        mcpServers: { glean: { type: "stdio", command: "dbexec", args: ["glean"] }, atlassian: { url: "https://mcp.atlassian.com/v2/mcp" } },
        userID: "abc",
      },
      null,
      2,
    ) + "\n",
  );
  fs.writeFileSync(path.join(claudeDir, "settings.json"), JSON.stringify({ model: "x", enabledPlugins: { "ug@unity-gateway-code": true } }));
  fs.writeFileSync(path.join(claudeDir, "ucode-settings.json"), JSON.stringify({ env: { ANTHROPIC_BASE_URL: "https://gw" }, apiKeyHelper: "ug auth-token" }));
  const desk = path.join(HOME, "Library", "Application Support", "Claude-3p");
  fs.mkdirSync(path.join(desk, "configLibrary"), { recursive: true });
  fs.writeFileSync(path.join(desk, "config.json"), JSON.stringify({ "oauth:tokenCache": "secret" }));
  fs.writeFileSync(path.join(desk, "configLibrary", "a.json"), JSON.stringify({ inference: "3p" }));
  fs.writeFileSync(
    path.join(desk, "claude_desktop_config.json"),
    JSON.stringify({ mcpServers: { notion: { command: "/bin/zsh", args: ["-lc", "exec npx -y mcp-remote https://mcp.notion.com/mcp"] } }, deploymentMode: "3p", preferences: { sidebarMode: "chat" } }, null, 2),
  );
  return {
    protected: [
      path.join(claudeDir, "settings.json"),
      path.join(claudeDir, "ucode-settings.json"),
      path.join(desk, "config.json"),
      path.join(desk, "configLibrary", "a.json"),
    ],
    desktop: path.join(desk, "claude_desktop_config.json"),
    code: path.join(HOME, ".claude.json"),
  };
}

let env;
beforeEach(() => {
  env = seedHome();
});

function protectedHashes() {
  return env.protected.map(sha);
}

test("refuses to write protected files and unknown files", () => {
  for (const f of env.protected) assert.throws(() => paths.assertWritableConfig(f), /protected|not an allowed/);
  assert.throws(() => paths.assertWritableConfig(path.join(HOME, "random.json")), /not an allowed/);
  assert.equal(paths.assertWritableConfig(env.code), path.resolve(env.code));
  assert.equal(paths.assertWritableConfig(env.desktop), path.resolve(env.desktop));
  assert.throws(() => paths.assertWritableDir(path.join(HOME, ".claude", "agents", "x")), /outside/);
  assert.throws(() => paths.assertWritableDir(path.join(HOME, ".claude", "skills")), /outside/);
});

test("Claude-3p is preferred for Claude Desktop when present", () => {
  assert.equal(paths.desktopConfigPath("auto"), env.desktop);
});

test("updateMcpServers changes only mcpServers and makes a backup", () => {
  const before = readJson(env.desktop);
  const { changed, backupPath } = updateMcpServers(env.desktop, (s) => {
    s.test = { command: "x" };
  });
  assert.equal(changed, true);
  assert.ok(fs.existsSync(backupPath));
  const after = readJson(env.desktop);
  assert.deepEqual(after.preferences, before.preferences);
  assert.equal(after.deploymentMode, "3p");
  assert.deepEqual(after.mcpServers.notion, before.mcpServers.notion);
  assert.deepEqual(after.mcpServers.test, { command: "x" });
});

test("updateMcpServers refuses invalid JSON and leaves the file untouched", () => {
  fs.writeFileSync(env.code, "{ not json");
  assert.throws(() => updateMcpServers(env.code, () => {}), /not valid JSON/);
  assert.equal(fs.readFileSync(env.code, "utf8"), "{ not json");
});

test("installs an open remote MCP into both targets without touching protected files", async () => {
  const hashes = protectedHashes();
  const codeBefore = readJson(env.code);
  const report = await installer.install(item("open.linear"), byId, { targets: ["claude-code", "claude-desktop"], settings, runtime });
  assert.equal(report.installed.length, 2);
  const code = readJson(env.code);
  assert.deepEqual(code.mcpServers.linear, { type: "http", url: "https://mcp.linear.app/mcp" });
  const { mcpServers: _, ...restAfter } = code;
  const { mcpServers: __, ...restBefore } = codeBefore;
  assert.deepEqual(restAfter, restBefore);
  const desk = readJson(env.desktop);
  assert.deepEqual(desk.mcpServers.linear, { command: "/bin/zsh", args: ["-lc", "exec npx -y mcp-remote https://mcp.linear.app/mcp"] });
  assert.equal(desk.deploymentMode, "3p");
  assert.deepEqual(protectedHashes(), hashes);
  const status = installer.statusFor(item("open.linear"), byId, settings);
  assert.deepEqual(status.targets, { "claude-code": "installed", "claude-desktop": "installed" });

  const un = await installer.uninstall("open.linear");
  assert.equal(un.removed.length, 2);
  assert.equal(readJson(env.code).mcpServers.linear, undefined);
  assert.equal(readJson(env.desktop).mcpServers.linear, undefined);
  assert.deepEqual(protectedHashes(), hashes);
});

test("detects servers configured outside the client and does not overwrite them", async () => {
  const st = installer.statusFor(item("open.atlassian"), byId, settings);
  assert.equal(st.targets["claude-code"], "external");
  const report = await installer.install(item("open.atlassian"), byId, { targets: ["claude-code"], settings, runtime });
  assert.equal(report.installed.length, 0);
  assert.match(report.skipped[0].reason, /already configured/);
  assert.deepEqual(readJson(env.code).mcpServers.atlassian, { url: "https://mcp.atlassian.com/v2/mcp" });
});

test("replacing an existing entry backs it up and uninstall restores it", async () => {
  const original = readJson(env.code).mcpServers.atlassian;
  const report = await installer.install(item("open.atlassian"), byId, { targets: ["claude-code"], settings, runtime, replaceExisting: true });
  assert.equal(report.installed.length, 1);
  assert.deepEqual(readJson(env.code).mcpServers.atlassian, { type: "http", url: "https://mcp.atlassian.com/v2/mcp" });
  await installer.uninstall("open.atlassian");
  assert.deepEqual(readJson(env.code).mcpServers.atlassian, original);
});

test("plugin installs its MCP servers and inline skills, and shared parts survive uninstall", async () => {
  const plugin = item("plugin.web-research");
  await installer.install(item("open.context7"), byId, { targets: ["claude-code"], settings, runtime });
  const report = await installer.install(plugin, byId, { targets: ["claude-code", "claude-desktop"], settings, runtime });
  assert.ok(report.installed.some((x) => x.includes("skill web-research")));
  const skill = path.join(HOME, ".claude", "skills", "web-research", "SKILL.md");
  assert.ok(fs.existsSync(skill));
  assert.match(fs.readFileSync(skill, "utf8"), /^---\nname: web-research/);
  // system.ai web_search is not in the bundled catalog, so it is reported as unavailable.
  assert.ok(report.skipped.some((s) => s.what === "system-ai.web_search"));
  await installer.uninstall("plugin.web-research");
  assert.ok(!fs.existsSync(skill));
  assert.ok(readJson(env.code).mcpServers.context7, "context7 is still owned by its own install");
  assert.equal(readJson(env.desktop).mcpServers.context7, undefined, "desktop context7 was only owned by the plugin");
});

test("Databricks system.ai uses OAuth in Claude Code and the bridge in Claude Desktop", async () => {
  await installer.install(systemAiGithub, byId, { targets: ["claude-code", "claude-desktop"], settings, runtime });
  const code = readJson(env.code).mcpServers["system-ai-github"];
  assert.deepEqual(code, {
    type: "http",
    url: systemAiGithub.mcp.url,
    oauth: { callbackPort: 3118, clientId: "https://claude.ai/oauth/claude-code-client-metadata" },
  });
  const desk = readJson(env.desktop).mcpServers["system-ai-github"];
  assert.equal(desk.command, runtime.execPath);
  assert.equal(desk.env.ELECTRON_RUN_AS_NODE, "1");
  assert.equal(desk.args[0], paths.bridgeInstallPath());
  assert.ok(fs.existsSync(paths.bridgeInstallPath()));
  assert.deepEqual(desk.args.slice(1), ["--url", systemAiGithub.mcp.url, "--host", settings.databricksHost, "--profile", "ws"]);
});

test("user-edited entries are left in place on uninstall", async () => {
  await installer.install(item("open.sentry"), byId, { targets: ["claude-code"], settings, runtime });
  updateMcpServers(env.code, (s) => {
    s.sentry = { ...s.sentry, headers: { X: "1" } };
  });
  const r = await installer.uninstall("open.sentry");
  assert.ok(r.kept.some((k) => k.includes("edited")));
  assert.ok(readJson(env.code).mcpServers.sentry);
});

test("required inputs are enforced before anything is written", async () => {
  const before = fs.readFileSync(env.code, "utf8");
  await assert.rejects(installer.install(item("open.github"), byId, { targets: ["claude-code"], settings, runtime }), /Missing required value: GITHUB_PAT/);
  assert.equal(fs.readFileSync(env.code, "utf8"), before);
  await installer.install(item("open.github"), byId, { targets: ["claude-code", "claude-desktop"], settings, runtime, inputs: { "open.github": { GITHUB_PAT: "ghp_test" } } });
  assert.deepEqual(readJson(env.code).mcpServers.github.headers, { Authorization: "Bearer ghp_test" });
  const desk = readJson(env.desktop).mcpServers.github;
  assert.match(desk.args[1], /--header 'Authorization:\$\{MCP_HEADER_AUTHORIZATION\}'/);
  assert.equal(desk.env.MCP_HEADER_AUTHORIZATION, "Bearer ghp_test");
});

test("Windows entries launch npx through cmd", () => {
  const ctx = { platform: "win32" };
  assert.deepEqual(buildDesktopEntry(item("open.linear"), ctx), { command: "cmd", args: ["/c", "npx", "-y", "mcp-remote", "https://mcp.linear.app/mcp"] });
  assert.deepEqual(buildClaudeCodeEntry(item("open.playwright"), ctx), { type: "stdio", command: "cmd", args: ["/c", "npx", "-y", "@playwright/mcp@latest"] });
});

test("Windows paths resolve under AppData\\Roaming", () => {
  process.env.AGENTS_TEST_PLATFORM = "win32";
  try {
    assert.equal(paths.desktopVariants()[0].configPath, path.join(HOME, "AppData", "Roaming", "Claude-3p", "claude_desktop_config.json"));
  } finally {
    process.env.AGENTS_TEST_PLATFORM = "darwin";
  }
});

test("skill bundles with path traversal are rejected", async () => {
  const evil = { id: "evil", kind: "skill", name: "evil", title: "Evil", skill: { files: { "SKILL.md": "x", "../../.claude/settings.json": "{}" } } };
  await assert.rejects(installer.install(evil, new Map([["evil", evil]]), { targets: ["claude-code"], settings, runtime }), /Unsafe path|Refusing/);
  assert.deepEqual(readJson(path.join(HOME, ".claude", "settings.json")).model, "x");
});

test("a skill folder that already exists is not overwritten", async () => {
  const dir = path.join(HOME, ".claude", "skills", "jira-triage");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "SKILL.md"), "mine");
  const r = await installer.install(item("plugin.atlassian-workflows"), byId, { targets: ["claude-code"], settings, runtime });
  assert.ok(r.skipped.some((s) => s.what === "skill jira-triage"));
  assert.equal(fs.readFileSync(path.join(dir, "SKILL.md"), "utf8"), "mine");
});

test("AWS MCP: defaults fill blank inputs, and Claude Desktop gets the OAuth bootstrap URL", () => {
  const iam = item("open.aws-mcp-iam");
  const code = buildClaudeCodeEntry(iam, { platform: "darwin", inputs: { AWS_PROFILE: "" } });
  assert.deepEqual(code, {
    type: "stdio",
    command: "uvx",
    args: ["mcp-proxy-for-aws-cli@latest", "https://aws-mcp.us-east-1.api.aws/mcp", "--metadata", "AWS_REGION=us-east-1"],
    env: { AWS_PROFILE: "default" },
  });
  const custom = buildClaudeCodeEntry(iam, { platform: "darwin", inputs: { AWS_PROFILE: "prod", AWS_REGION: "sa-east-1", AWS_ENDPOINT_REGION: "us-west-2" } });
  assert.equal(custom.args[1], "https://aws-mcp.us-west-2.api.aws/mcp");
  assert.equal(custom.args[3], "AWS_REGION=sa-east-1");
  assert.deepEqual(custom.env, { AWS_PROFILE: "prod" });
  const oauth = item("open.aws-mcp");
  assert.deepEqual(buildClaudeCodeEntry(oauth, { platform: "darwin" }), { type: "http", url: "https://aws-mcp.us-east-1.api.aws/mcp" });
  assert.equal(buildDesktopEntry(oauth, { platform: "darwin" }).args[1], "exec npx -y mcp-remote 'https://aws-mcp.us-east-1.api.aws/mcp?oauth=initialize'");
});

test("Dynatrace: environment ID goes into the URL and the token into a header", async () => {
  const dt = item("open.dynatrace");
  await assert.rejects(installer.install(dt, byId, { targets: ["claude-code"], settings, runtime }), /Missing required value/);
  await installer.install(dt, byId, { targets: ["claude-code", "claude-desktop"], settings, runtime, inputs: { "open.dynatrace": { DT_ENVIRONMENT_ID: "abc12345", DT_PLATFORM_TOKEN: "dt0s16.x" } } });
  const code = readJson(env.code).mcpServers.dynatrace;
  assert.equal(code.url, "https://abc12345.apps.dynatrace.com/platform-reserved/mcp-gateway/v0.1/servers/dynatrace-mcp/mcp");
  assert.deepEqual(code.headers, { Authorization: "Bearer dt0s16.x" });
  assert.equal(readJson(env.desktop).mcpServers.dynatrace.env.MCP_HEADER_AUTHORIZATION, "Bearer dt0s16.x");
});

test("Figma: Claude Code uses native OAuth, Claude Desktop reuses that sign-in through the bridge", async () => {
  const figma = item("open.figma");
  assert.deepEqual(buildClaudeCodeEntry(figma, { platform: "darwin" }), { type: "http", url: "https://mcp.figma.com/mcp" });
  await installer.install(figma, byId, { targets: ["claude-desktop"], settings, runtime });
  const desk = readJson(env.desktop).mcpServers.figma;
  assert.equal(desk.command, runtime.execPath);
  assert.deepEqual(desk.args.slice(1), ["--url", "https://mcp.figma.com/mcp", "--claude-code-oauth", "mcp.figma.com"]);
  assert.equal(desk.env.ELECTRON_RUN_AS_NODE, "1");
});

function fakeClaude() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agents-claude-"));
  const log = path.join(dir, "calls.log");
  const cli = path.join(dir, "claude");
  // Records each call with the Cowork profile it targets; `plugin list` reports what was installed.
  fs.writeFileSync(
    cli,
    `#!/bin/sh
echo "$CLAUDE_CONFIG_DIR|$*" >> "${log}"
case "$*" in
  "plugin list --cowork --json") if [ -f "${dir}/installed" ]; then printf '[{"id":"%s","enabled":true}]\\n' "$(cat "${dir}/installed")"; else echo '[]'; fi ;;
  "plugin install "*) echo "$3" > "${dir}/installed"; echo '{"outcome":"ok"}' ;;
  "plugin uninstall "*) rm -f "${dir}/installed"; echo '{"outcome":"ok"}' ;;
  "plugin validate "*) echo "Validation passed" ;;
  *) echo '{"outcome":"ok"}' ;;
esac
`,
    { mode: 0o755 },
  );
  return { cli, calls: () => fs.readFileSync(log, "utf8").trim().split("\n") };
}

test("plugins with skills are registered in Claude Desktop's Cowork profile", async () => {
  const profile = path.join(HOME, "Library", "Application Support", "Claude-3p", "local-agent-mode-sessions", "acct", "org");
  fs.mkdirSync(path.join(profile, "cowork_plugins"), { recursive: true });
  fs.writeFileSync(path.join(profile, "cowork_plugins", "known_marketplaces.json"), JSON.stringify({ "unity-gateway-cowork": {} }));
  const { cli, calls } = fakeClaude();
  const plugin = item("plugin.atlassian-workflows");
  const report = await installer.install(plugin, byId, { targets: ["claude-desktop"], settings, runtime, claudeCli: cli });
  assert.ok(report.installed.some((x) => x.includes("plugin atlassian-workflows@agents-catalog with 2 skills → Claude Desktop")), JSON.stringify(report));
  const mkt = path.join(HOME, ".agents-catalog", "cowork-marketplace");
  const index = readJson(path.join(mkt, ".claude-plugin", "marketplace.json"));
  assert.equal(index.name, "agents-catalog");
  assert.deepEqual(index.plugins.map((p) => p.name), ["atlassian-workflows"]);
  assert.ok(fs.existsSync(path.join(mkt, "plugins", "atlassian-workflows", "skills", "jira-triage", "SKILL.md")));
  assert.ok(fs.existsSync(path.join(mkt, "plugins", "atlassian-workflows", "skills", "confluence-writer", "SKILL.md")));
  assert.equal(readJson(path.join(mkt, "plugins", "atlassian-workflows", ".claude-plugin", "plugin.json")).displayName, "Atlassian Workflows");
  // Claude Desktop only: nothing is written to the Claude Code skills folder.
  assert.ok(!fs.existsSync(path.join(HOME, ".claude", "skills", "jira-triage")));
  const c = calls();
  assert.ok(c.every((l) => l.startsWith(`${profile}|`)), "every call targets the Cowork profile");
  assert.deepEqual(
    c.map((l) => l.split("|")[1]),
    [
      `plugin validate ${mkt}`,
      `plugin marketplace add ${mkt} --cowork --json`,
      "plugin marketplace update agents-catalog --cowork --json",
      "plugin list --cowork --json",
      "plugin install atlassian-workflows@agents-catalog --cowork --json",
    ],
  );
  assert.equal(installer.statusFor(plugin, byId, settings).targets["claude-desktop"], "installed");

  const un = await installer.uninstall("plugin.atlassian-workflows", { claudeCli: cli });
  assert.ok(un.removed.includes("plugin atlassian-workflows@agents-catalog from Claude Desktop"), JSON.stringify(un));
  assert.ok(!fs.existsSync(path.join(mkt, "plugins", "atlassian-workflows")));
  const tail = calls().slice(-2).map((l) => l.split("|")[1]);
  assert.deepEqual(tail, ["plugin uninstall atlassian-workflows@agents-catalog --cowork --json", "plugin marketplace remove agents-catalog --cowork --json"]);
  assert.ok(fs.readdirSync(path.join(HOME, ".agents-catalog", "backups", "cowork")).length >= 1, "registry was backed up");
});

test("without a Cowork profile, Claude Desktop skills are skipped with a clear reason", async () => {
  const { cli } = fakeClaude();
  const report = await installer.install(item("plugin.web-research"), byId, { targets: ["claude-desktop"], settings, runtime, claudeCli: cli });
  assert.ok(report.skipped.some((s) => s.what === "skills in Claude Desktop" && /start a Cowork session once/.test(s.reason)));
});

test("bridge entries refuse an app that runs from a disk image or a translocated copy", () => {
  assert.throws(() => installer.assertStableExecutable("/nonexistent/Agents Catalog"), /not found/);
  const fakeDmg = "/Volumes/Agents Catalog/Agents Catalog.app/Contents/MacOS/Agents Catalog";
  assert.throws(() => installer.assertStableExecutable(fakeDmg), /not found|Applications folder/);
  assert.doesNotThrow(() => installer.assertStableExecutable(process.execPath));
});
