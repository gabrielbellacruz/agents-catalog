// Skills for Claude Desktop.
//
// Claude Desktop does not read ~/.claude/skills. It loads skills from plugins registered in
// its Cowork profile (<Claude or Claude-3p>/local-agent-mode-sessions/<account>/<org>).
// The client keeps a local plugin marketplace in ~/.agents-catalog/cowork-marketplace with one
// plugin per installed catalog item, and registers it with Claude's own CLI:
//   claude plugin marketplace add <dir> --cowork, claude plugin install <name>@agents-catalog --cowork
// with CLAUDE_CONFIG_DIR pointing at the Cowork profile. Other marketplaces and plugins in the
// profile (for example the Unity Gateway CLI's) are left alone.
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { assertWritableDir, backupsDir, desktopVariants, stateDir, home, platform } from "./paths.js";

export const MARKETPLACE_NAME = "agents-catalog";
const MARKERS = ["cowork_settings.json", "cowork_account_settings.json", "cowork_plugins"];
const NOT_PROFILES = new Set(["plugin-cache", "plugin-command", "skills-plugin"]);

export const marketplaceDir = () => path.join(stateDir(), "cowork-marketplace");

/** Cowork profile folders for a Claude Desktop config folder, most recently used first. */
export function coworkProfiles(desktopDir) {
  const root = path.join(desktopDir, "local-agent-mode-sessions");
  const out = [];
  const dirs = (p) => {
    try {
      return fs.readdirSync(p, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(p, e.name));
    } catch {
      return [];
    }
  };
  for (const account of dirs(root)) {
    if (NOT_PROFILES.has(path.basename(account))) continue;
    for (const org of dirs(account)) {
      const marked = MARKERS.some((m) => fs.existsSync(path.join(org, m)));
      if (!marked) continue;
      const mtime = Math.max(...[org, ...MARKERS.map((m) => path.join(org, m))].map((p) => (fs.existsSync(p) ? fs.statSync(p).mtimeMs : 0)));
      out.push({ dir: org, mtime });
    }
  }
  return out.sort((a, b) => b.mtime - a.mtime).map((p) => p.dir);
}

/** The Cowork profile for the configured Claude Desktop variant, or null if Cowork was never started. */
export function activeCoworkProfile(variant = "auto") {
  const variants = desktopVariants();
  const ordered = variant === "auto" ? variants.filter((v) => v.exists) : variants.filter((v) => v.id === variant);
  for (const v of ordered) {
    const profiles = coworkProfiles(v.dir);
    if (profiles.length) return profiles[0];
  }
  return null;
}

/** Locate the Claude Code CLI, which manages Cowork plugins. */
export function findClaudeCli(preferred) {
  const exe = platform() === "win32" ? "claude.exe" : "claude";
  const h = process.env.AGENTS_TEST_HOME ? process.env.HOME || home() : home();
  const candidates = [
    preferred,
    process.env.AGENTS_CLAUDE_CLI,
    path.join(h, ".local", "bin", exe),
    path.join(h, ".claude", "local", exe),
    "/opt/homebrew/bin/claude",
    "/usr/local/bin/claude",
    ...(process.env.APPDATA ? [path.join(process.env.APPDATA, "npm", "claude.cmd")] : []),
    ...(process.env.PATH || "").split(path.delimiter).filter(Boolean).map((d) => path.join(d, exe)),
  ];
  return candidates.find((c) => c && fs.existsSync(c)) || null;
}

function claude(cli, args, profileDir, { json = true } = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      cli,
      json ? [...args, "--json"] : args,
      { env: { ...process.env, CLAUDE_CONFIG_DIR: profileDir }, timeout: 180_000, windowsHide: true, maxBuffer: 8 * 1024 * 1024, shell: cli.endsWith(".cmd") },
      (err, stdout, stderr) => {
        const out = `${stdout || ""}\n${stderr || ""}`.trim();
        let payload = null;
        try {
          payload = JSON.parse(String(stdout).trim().split("\n").pop() || "null");
        } catch {
          /* not JSON */
        }
        const failed = err || (payload && typeof payload === "object" && !Array.isArray(payload) && payload.outcome && !["ok", "success"].includes(payload.outcome));
        if (failed) {
          const e = new Error(`claude ${args.slice(0, 3).join(" ")} failed: ${payload?.message || out || err?.message}`);
          e.output = out.toLowerCase();
          return reject(e);
        }
        resolve(payload);
      },
    );
  });
}

const tolerate = (markers) => (e) => {
  if (markers.some((m) => e.output?.includes(m))) return null;
  throw e;
};

const pluginName = (name) => String(name).toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "plugin";

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function writeFile(file, content, mode = 0o644) {
  assertWritableDir(file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, { mode });
}

function digest(skills) {
  const h = crypto.createHash("sha256");
  for (const s of [...skills].sort((a, b) => a.name.localeCompare(b.name)))
    for (const rel of Object.keys(s.files).sort()) h.update(s.name).update("\0").update(rel).update("\0").update(s.files[rel]).update("\0");
  return h.digest("hex").slice(0, 16);
}

/** Rewrite marketplace.json from the plugin folders present. */
function writeMarketplaceIndex() {
  const root = marketplaceDir();
  const pluginsDir = path.join(root, "plugins");
  const plugins = fs.existsSync(pluginsDir)
    ? fs.readdirSync(pluginsDir).filter((n) => fs.existsSync(path.join(pluginsDir, n, ".claude-plugin", "plugin.json")))
    : [];
  const entries = plugins.sort().map((n) => {
    const meta = readJson(path.join(pluginsDir, n, ".claude-plugin", "plugin.json"), {});
    return { name: n, description: meta.description || n, version: meta.version, source: `./plugins/${n}` };
  });
  writeFile(
    path.join(root, ".claude-plugin", "marketplace.json"),
    JSON.stringify({ name: MARKETPLACE_NAME, owner: { name: "Agents Catalog" }, plugins: entries }, null, 2) + "\n",
  );
  return entries.length;
}

/** Copy the profile's plugin registry before the first change, for manual recovery. */
function backupRegistry(profileDir) {
  const dest = path.join(backupsDir(), "cowork", new Date().toISOString().replace(/[:.]/g, "-"));
  for (const f of ["known_marketplaces.json", "installed_plugins.json"]) {
    const src = path.join(profileDir, "cowork_plugins", f);
    if (fs.existsSync(src)) {
      fs.mkdirSync(dest, { recursive: true });
      fs.copyFileSync(src, path.join(dest, f));
    }
  }
}

/**
 * Install or update the Claude Desktop plugin for a catalog item.
 * @param item catalog item; @param skills [{ name, files: { rel: Buffer } }]
 * @returns { plugin, profileDir }
 */
export async function installCoworkPlugin(item, skills, { variant = "auto", claudeCli } = {}) {
  const profileDir = activeCoworkProfile(variant);
  if (!profileDir) throw new Error("Claude Desktop has no Cowork profile yet. Open Claude Desktop, start a Cowork session once, then install again.");
  const cli = findClaudeCli(claudeCli);
  if (!cli) throw new Error("The Claude Code CLI (`claude`) is needed to add skills to Claude Desktop. Install Claude Code, or export the skill as a .zip and upload it in Claude Desktop.");

  const name = pluginName(item.name);
  const root = marketplaceDir();
  const dir = path.join(root, "plugins", name);
  const staging = `${dir}.staging-${process.pid}`;
  fs.rmSync(staging, { recursive: true, force: true });
  for (const s of skills) {
    for (const [rel, content] of Object.entries(s.files)) writeFile(path.join(staging, "skills", s.name, rel), content);
  }
  const version = `1.0.0-${digest(skills)}`;
  writeFile(
    path.join(staging, ".claude-plugin", "plugin.json"),
    JSON.stringify({ name, displayName: item.title, version, description: item.description, author: { name: item.publisher || "Agents Catalog" } }, null, 2) + "\n",
  );
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  fs.renameSync(staging, dir);
  writeMarketplaceIndex();

  backupRegistry(profileDir);
  await claude(cli, ["plugin", "validate", root], profileDir, { json: false });
  await claude(cli, ["plugin", "marketplace", "add", root, "--cowork"], profileDir).catch(tolerate(["already"]));
  await claude(cli, ["plugin", "marketplace", "update", MARKETPLACE_NAME, "--cowork"], profileDir);
  const id = `${name}@${MARKETPLACE_NAME}`;
  const installed = JSON.stringify((await claude(cli, ["plugin", "list", "--cowork"], profileDir)) || []);
  await claude(cli, ["plugin", installed.includes(`"${id}"`) ? "update" : "install", id, "--cowork"], profileDir);
  return { plugin: id, profileDir };
}

/** Remove the item's plugin from Claude Desktop, and the marketplace once it is empty. */
export async function uninstallCoworkPlugin({ plugin, profileDir }, { claudeCli } = {}) {
  const cli = findClaudeCli(claudeCli);
  const name = plugin.split("@")[0];
  if (cli && fs.existsSync(profileDir)) {
    backupRegistry(profileDir);
    await claude(cli, ["plugin", "uninstall", plugin, "--cowork"], profileDir).catch(tolerate(["not installed", "not_installed", "not found"]));
  }
  fs.rmSync(assertWritableDir(path.join(marketplaceDir(), "plugins", name)), { recursive: true, force: true });
  const left = writeMarketplaceIndex();
  if (cli && fs.existsSync(profileDir)) {
    if (left === 0) await claude(cli, ["plugin", "marketplace", "remove", MARKETPLACE_NAME, "--cowork"], profileDir).catch(tolerate(["not found", "not_found", "not registered"]));
    else await claude(cli, ["plugin", "marketplace", "update", MARKETPLACE_NAME, "--cowork"], profileDir).catch(() => null);
  }
  if (!cli) throw new Error("The Claude Code CLI was not found, so the plugin is still registered in Claude Desktop. Remove it there.");
}
