// Guarded read-modify-write for Claude config files.
// Only the `mcpServers` object may change. Everything else in the file (Claude Code
// state, Claude Desktop preferences, deploymentMode, ...) is verified to be identical
// before the new file atomically replaces the old one. A backup is written first.
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { assertWritableConfig, backupsDir } from "./paths.js";

const MAX_BACKUPS_PER_FILE = 20;

function detectIndent(text) {
  const m = /^\{\s*\n([ \t]+)"/.exec(text);
  return m ? m[1] : "  ";
}

export function readJsonConfig(file) {
  if (!fs.existsSync(file)) return { exists: false, data: {}, text: "" };
  const text = fs.readFileSync(file, "utf8");
  if (!text.trim()) return { exists: true, data: {}, text };
  try {
    const data = JSON.parse(text);
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("top level is not an object");
    return { exists: true, data, text };
  } catch (e) {
    throw new Error(`${file} is not valid JSON (${e.message}). It was not modified.`);
  }
}

function backup(file, text) {
  const dir = backupsDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const tag = file.includes("Claude-3p") ? "Claude-3p-" : file.includes(`${path.sep}Claude${path.sep}`) ? "Claude-" : "";
  const base = `${tag}${path.basename(file)}`;
  const target = path.join(dir, `${base}.${stamp}.bak`);
  fs.writeFileSync(target, text, { mode: 0o600 });
  const old = fs
    .readdirSync(dir)
    .filter((f) => f.startsWith(`${base}.`) && f.endsWith(".bak"))
    .sort();
  for (const f of old.slice(0, Math.max(0, old.length - MAX_BACKUPS_PER_FILE))) fs.rmSync(path.join(dir, f), { force: true });
  return target;
}

/**
 * Apply `mutate(mcpServers)` to the file's mcpServers map.
 * `mutate` receives a mutable copy and may add, replace or delete keys.
 * Returns { changed, backupPath }.
 */
export function updateMcpServers(file, mutate, { createIfMissing = true } = {}) {
  const target = assertWritableConfig(file);
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = fs.existsSync(target) ? fs.statSync(target) : null;
    const { exists, data, text } = readJsonConfig(target);
    if (!exists && !createIfMissing) throw new Error(`${target} does not exist`);
    if (data.mcpServers !== undefined && (typeof data.mcpServers !== "object" || Array.isArray(data.mcpServers) || data.mcpServers === null)) {
      throw new Error(`${target}: mcpServers is not an object. It was not modified.`);
    }
    const original = structuredClone(data);
    const servers = structuredClone(data.mcpServers || {});
    mutate(servers);
    const next = { ...data, mcpServers: servers };
    if (!data.mcpServers && Object.keys(servers).length === 0) delete next.mcpServers;

    // Guard: nothing outside mcpServers may differ.
    const { mcpServers: _a, ...restBefore } = original;
    const { mcpServers: _b, ...restAfter } = next;
    if (!isDeepStrictEqual(restBefore, restAfter)) throw new Error("Internal error: refusing a write that changes keys other than mcpServers");
    if (isDeepStrictEqual(original.mcpServers || {}, servers)) return { changed: false, backupPath: null };

    const indent = exists ? detectIndent(text) : "  ";
    const trailing = !exists || text.endsWith("\n") ? "\n" : "";
    const out = JSON.stringify(next, null, indent) + trailing;

    fs.mkdirSync(path.dirname(target), { recursive: true });
    const backupPath = exists ? backup(target, text) : null;
    const tmp = `${target}.agents-${process.pid}-${Date.now()}.tmp`;
    const mode = before ? before.mode & 0o777 : 0o600;
    const fd = fs.openSync(tmp, "w", mode);
    try {
      fs.writeSync(fd, out);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    // If another program (for example a running Claude Code) wrote the file meanwhile, start over.
    const now = fs.existsSync(target) ? fs.statSync(target) : null;
    if ((before && !now) || (before && now && (now.mtimeMs !== before.mtimeMs || now.size !== before.size)) || (!before && now)) {
      fs.rmSync(tmp, { force: true });
      continue;
    }
    fs.renameSync(tmp, target);
    // Verify the result parses and kept every unrelated key.
    const verify = readJsonConfig(target).data;
    const { mcpServers: _c, ...restVerify } = verify;
    if (!isDeepStrictEqual(restVerify, restBefore)) throw new Error(`Verification failed after writing ${target}; restore from ${backupPath}`);
    return { changed: true, backupPath };
  }
  throw new Error(`${target} kept changing while we tried to update it. Close Claude and try again.`);
}

export function readMcpServers(file) {
  try {
    return readJsonConfig(file).data.mcpServers || {};
  } catch {
    return {};
  }
}
