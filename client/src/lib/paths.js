// Every filesystem location the client knows about, plus the write allowlist.
import os from "node:os";
import path from "node:path";
import fs from "node:fs";

/** Home directory. AGENTS_TEST_HOME redirects everything into a sandbox for tests. */
export function home() {
  return process.env.AGENTS_TEST_HOME || os.homedir();
}

export function platform() {
  return process.env.AGENTS_TEST_PLATFORM || process.platform;
}

function appDataRoot() {
  const p = platform();
  if (p === "darwin") return path.join(home(), "Library", "Application Support");
  if (p === "win32") {
    if (process.env.AGENTS_TEST_HOME) return path.join(home(), "AppData", "Roaming");
    return process.env.APPDATA || path.join(home(), "AppData", "Roaming");
  }
  return process.env.XDG_CONFIG_HOME && !process.env.AGENTS_TEST_HOME ? process.env.XDG_CONFIG_HOME : path.join(home(), ".config");
}

/** Claude Code's user config with the user-scoped mcpServers map. */
export function claudeCodeConfigPath() {
  return path.join(home(), ".claude.json");
}

export function claudeCodeSkillsDir() {
  return path.join(home(), ".claude", "skills");
}

/** Claude Desktop config files: "Claude-3p" is used when Desktop runs on third-party inference. */
export function desktopVariants() {
  const root = appDataRoot();
  return [
    { id: "Claude-3p", label: "Claude Desktop (third-party inference)", dir: path.join(root, "Claude-3p") },
    { id: "Claude", label: "Claude Desktop", dir: path.join(root, "Claude") },
  ].map((v) => ({ ...v, configPath: path.join(v.dir, "claude_desktop_config.json"), exists: fs.existsSync(v.dir) }));
}

/** Resolve the Desktop config to use: an explicit variant id, or "auto" (3p first, then standard). */
export function desktopConfigPath(variant = "auto") {
  const variants = desktopVariants();
  if (variant !== "auto") {
    const v = variants.find((x) => x.id === variant);
    if (!v) throw new Error(`Unknown Claude Desktop variant ${variant}`);
    return v.configPath;
  }
  return (variants.find((v) => v.exists) || variants[1]).configPath;
}

/** The client's own state: install records, backups, bridge script. */
export function stateDir() {
  return path.join(home(), ".agents-catalog");
}

export const stateFile = () => path.join(stateDir(), "state.json");
export const backupsDir = () => path.join(stateDir(), "backups");
export const bridgeInstallPath = () => path.join(stateDir(), "bin", "agents-mcp-bridge.cjs");

/**
 * Files the client must never write. These hold the Unity Gateway (ug) CLI setup,
 * Claude Code settings, Claude Desktop's third-party inference config, and Databricks credentials.
 */
export function protectedPaths() {
  const h = home();
  const out = [
    path.join(h, ".claude", "settings.json"),
    path.join(h, ".claude", "settings.local.json"),
    path.join(h, ".claude", "ucode-settings.json"),
    path.join(h, ".claude", ".credentials.json"),
    path.join(h, ".databrickscfg"),
  ];
  for (const v of desktopVariants()) {
    out.push(path.join(v.dir, "config.json"), path.join(v.dir, "configLibrary"));
  }
  return out.map((p) => path.resolve(p));
}

/** JSON config files the client may edit (only their mcpServers section). */
export function writableConfigFiles() {
  return [claudeCodeConfigPath(), ...desktopVariants().map((v) => v.configPath)].map((p) => path.resolve(p));
}

function isInside(child, parent) {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export function assertWritableConfig(file) {
  const resolved = path.resolve(file);
  for (const p of protectedPaths()) {
    if (isInside(resolved, p)) throw new Error(`Refusing to write protected file ${resolved}`);
  }
  if (!writableConfigFiles().includes(resolved)) throw new Error(`Refusing to write ${resolved}: not an allowed config file`);
  return resolved;
}

/** Directories the client may create files in: skills and its own state directory. */
export function assertWritableDir(target) {
  const resolved = path.resolve(target);
  for (const p of protectedPaths()) {
    if (isInside(resolved, p)) throw new Error(`Refusing to write protected path ${resolved}`);
  }
  const allowed = [claudeCodeSkillsDir(), stateDir()].map((p) => path.resolve(p));
  if (!allowed.some((root) => isInside(resolved, root) && resolved !== root)) {
    throw new Error(`Refusing to write ${resolved}: outside the skills and Agents Catalog directories`);
  }
  return resolved;
}
