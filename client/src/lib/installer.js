// Installs catalog items into Claude Code and Claude Desktop.
//
// Writes are limited to:
//   * the mcpServers map of ~/.claude.json and claude_desktop_config.json (via json-config.js)
//   * skill folders under ~/.claude/skills/<name>
//   * the client's own folder ~/.agents-catalog (state, backups, bridge script)
// Every resource the client creates is recorded with its owners so uninstall removes
// only what the client added, and restores anything it replaced.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { buildClaudeCodeEntry, buildDesktopEntry, entryMatchesItem } from "../shared/entries.mjs";
import { readMcpServers, updateMcpServers } from "./json-config.js";
import { installCoworkPlugin, uninstallCoworkPlugin } from "./cowork.js";
import {
  assertWritableDir,
  backupsDir,
  bridgeInstallPath,
  claudeCodeConfigPath,
  claudeCodeSkillsDir,
  stateDir,
  desktopConfigPath,
  platform,
  stateFile,
} from "./paths.js";

export const TARGETS = ["claude-code", "claude-desktop"];

// ---------- state ----------
export function loadState() {
  try {
    const s = JSON.parse(fs.readFileSync(stateFile(), "utf8"));
    return { version: 1, items: {}, resources: {}, ...s };
  } catch {
    return { version: 1, items: {}, resources: {} };
  }
}

function saveState(state) {
  fs.mkdirSync(stateDir(), { recursive: true, mode: 0o700 });
  const tmp = `${stateFile()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, stateFile());
}

// ---------- helpers ----------
export function configPathFor(target, settings) {
  if (target === "claude-code") return claudeCodeConfigPath();
  if (target === "claude-desktop") return desktopConfigPath(settings.desktopVariant || "auto");
  throw new Error(`Unknown target ${target}`);
}

const mcpKey = (target, file, name) => `mcp|${target}|${file}|${name}`;
const skillKey = (dir) => `skill|${dir}`;

function hashFiles(files) {
  const h = crypto.createHash("sha256");
  for (const rel of Object.keys(files).sort()) h.update(rel).update("\0").update(files[rel]).update("\0");
  return h.digest("hex");
}

function safeRelative(rel) {
  const norm = path.normalize(rel).replace(/^([/\\])+/, "");
  if (!norm || norm.startsWith("..") || path.isAbsolute(norm) || norm.split(/[/\\]/).includes("..")) throw new Error(`Unsafe path in skill bundle: ${rel}`);
  return norm;
}

function validSkillName(name) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name || "")) throw new Error(`Invalid skill name ${name}`);
  return name;
}

function readSkillDir(dir) {
  const out = {};
  const walk = (d, prefix) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(d, e.name), rel);
      else out[rel] = fs.readFileSync(path.join(d, e.name));
    }
  };
  walk(dir, "");
  return out;
}

function moveToBackup(dir, label) {
  const dest = path.join(backupsDir(), "skills", `${label}.${new Date().toISOString().replace(/[:.]/g, "-")}`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.renameSync(dir, dest);
  return dest;
}

/** Copy the bridge script to a stable path so config entries survive app updates. */
export function ensureBridge(runtime) {
  const dest = bridgeInstallPath();
  assertWritableDir(dest);
  const src = fs.readFileSync(runtime.bridgeSource);
  if (!fs.existsSync(dest) || !fs.readFileSync(dest).equals(src)) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, src, { mode: 0o755 });
  }
  return dest;
}

/** Config entries launch this app's own binary, so it must live somewhere stable. */
export function assertStableExecutable(execPath) {
  if (!execPath || !fs.existsSync(execPath)) throw new Error(`The app's executable was not found at ${execPath}.`);
  if (/^\/Volumes\//.test(execPath) || execPath.includes("/AppTranslocation/")) {
    throw new Error("Move Agents Catalog to your Applications folder and open it from there, then install again. Entries for Databricks and Figma run the app's own binary, and this copy will move.");
  }
}

function bridgeContext(runtime) {
  if (!runtime.nodePath) assertStableExecutable(runtime.execPath);
  const script = ensureBridge(runtime);
  if (runtime.nodePath) return { command: runtime.nodePath, args: [script], env: {} };
  return { command: runtime.execPath, args: [script], env: { ELECTRON_RUN_AS_NODE: "1" } };
}

/** Expand an item into its MCP and skill parts. Plugins reference other catalog items. */
export function expandItem(item, byId) {
  const mcps = [];
  const skills = [];
  const unavailable = [];
  const add = (it) => {
    if (it.kind === "mcp") mcps.push(it);
    else if (it.kind === "skill") skills.push({ name: it.name, item: it });
  };
  if (item.kind === "plugin") {
    for (const c of item.plugin.components || []) {
      if (c.ref) {
        const ref = byId.get(c.ref);
        if (ref && ref.kind !== "plugin") add(ref);
        else unavailable.push(c.ref);
      } else if (c.kind === "skill") skills.push({ name: c.name, files: c.files });
      else if (c.kind === "mcp" && c.mcp) mcps.push({ ...c, id: `${item.id}#mcp:${c.name}`, kind: "mcp" });
    }
  } else add(item);
  return { mcps, skills, unavailable };
}

// ---------- status ----------
function mcpStatus(it, target, settings, state) {
  const file = configPathFor(target, settings);
  const servers = readMcpServers(file);
  const res = state.resources[mcpKey(target, file, it.name)];
  if (res && servers[it.name] && isDeepStrictEqual(servers[it.name], res.entry)) return "installed";
  if (servers[it.name] && entryMatchesItem(servers[it.name], it)) return "external";
  if (Object.values(servers).some((e) => entryMatchesItem(e, it))) return "external";
  return "absent";
}

function skillStatus(name, state) {
  const dir = path.join(claudeCodeSkillsDir(), name);
  if (!fs.existsSync(path.join(dir, "SKILL.md"))) return "absent";
  return state.resources[skillKey(dir)] ? "installed" : "external";
}

function combine(statuses) {
  if (!statuses.length) return "absent";
  if (statuses.every((s) => s === "installed")) return "installed";
  if (statuses.every((s) => s === "installed" || s === "external")) return statuses.includes("installed") ? "installed" : "external";
  if (statuses.some((s) => s !== "absent")) return "partial";
  return "absent";
}

export function statusFor(item, byId, settings) {
  const state = loadState();
  const { mcps, skills } = expandItem(item, byId);
  const result = { managed: Boolean(state.items[item.id]), targets: {} };
  for (const target of TARGETS) {
    const parts = mcps.map((m) => mcpStatus(m, target, settings, state));
    if (target === "claude-code") parts.push(...skills.map((s) => skillStatus(s.name, state)));
    // Claude Desktop loads skills from a Cowork plugin the client registers per item.
    else if (skills.length) parts.push(Object.keys(state.resources).some((k) => k.startsWith(`cowork|`) && state.resources[k].owners.includes(item.id)) ? "installed" : "absent");
    result.targets[target] = combine(parts);
  }
  return result;
}

export function statusAll(items, settings) {
  const byId = new Map(items.map((i) => [i.id, i]));
  return Object.fromEntries(items.map((i) => [i.id, statusFor(i, byId, settings)]));
}

// ---------- install ----------
/**
 * @param item catalog item
 * @param byId Map of catalog items (to resolve plugin references)
 * @param opts { targets, inputs: { [mcpItemId]: { KEY: value } }, replaceExisting, settings, runtime, fetchSkill }
 */
export async function install(item, byId, opts) {
  const { settings, runtime } = opts;
  const targets = (opts.targets || []).filter((t) => TARGETS.includes(t));
  if (!targets.length) throw new Error("Choose at least one place to install into");
  const { mcps, skills, unavailable } = expandItem(item, byId);
  const state = loadState();
  const report = { installed: [], skipped: unavailable.map((r) => ({ what: r, reason: "not available in this catalog" })), backups: [] };
  const owner = item.id;
  const touched = [];
  let bridge = null;
  const ctxFor = (it) => {
    const needsBridge = it.mcp?.auth === "databricks" || it.mcp?.auth === "databricks-oauth" || Boolean(it.mcp?.desktopAuth);
    if (needsBridge && !bridge) bridge = bridgeContext(runtime);
    return {
      platform: platform(),
      inputs: opts.inputs?.[it.id] || {},
      bridge,
      databricks: { host: settings.databricksHost || it.workspaceHost, profile: settings.databricksProfile, cli: settings.databricksCli },
    };
  };

  // Fetch skill contents before touching any config, so a download failure changes nothing.
  const skillBundles = [];
  for (const s of skills) {
    const name = validSkillName(s.name);
    let files = s.files ? Object.fromEntries(Object.entries(s.files).map(([k, v]) => [k, Buffer.from(v)])) : null;
    if (!files && s.item?.skill?.files) files = Object.fromEntries(Object.entries(s.item.skill.files).map(([k, v]) => [k, Buffer.from(v)]));
    if (!files && s.item?.skill?.uc) files = await opts.fetchSkill(s.item);
    if (!files || !files["SKILL.md"]) throw new Error(`Skill ${name} has no SKILL.md`);
    skillBundles.push({ name, files });
  }

  // Build every entry first: missing inputs fail before anything is written.
  const plan = [];
  for (const target of targets) {
    const file = configPathFor(target, settings);
    for (const it of mcps) {
      const entry = target === "claude-code" ? buildClaudeCodeEntry(it, ctxFor(it)) : buildDesktopEntry(it, ctxFor(it));
      plan.push({ target, file, it, entry });
    }
  }

  const byFile = new Map();
  for (const p of plan) {
    if (!byFile.has(p.file)) byFile.set(p.file, []);
    byFile.get(p.file).push(p);
  }
  for (const [file, entries] of byFile) {
    const current = readMcpServers(file);
    const writes = [];
    for (const p of entries) {
      const key = mcpKey(p.target, file, p.it.name);
      const res = state.resources[key];
      const existing = current[p.it.name];
      if (res) {
        // Already ours: add this owner and refresh the entry if the user has not edited it.
        if (!res.owners.includes(owner)) res.owners.push(owner);
        if (existing && !isDeepStrictEqual(existing, res.entry)) {
          report.skipped.push({ what: `${p.it.name} (${p.target})`, reason: "you edited this entry, so it was left as is" });
          touched.push(key);
          continue;
        }
        writes.push({ p, key, previous: res.previous });
        continue;
      }
      if (existing !== undefined || Object.entries(current).some(([, e]) => entryMatchesItem(e, p.it))) {
        if (!opts.replaceExisting || existing === undefined) {
          report.skipped.push({
            what: `${p.it.name} (${p.target})`,
            reason: existing !== undefined ? "a server with this name is already configured" : "this server is already configured under another name",
          });
          continue;
        }
        writes.push({ p, key, previous: existing });
        continue;
      }
      writes.push({ p, key, previous: undefined });
    }
    if (!writes.length) continue;
    const { backupPath } = updateMcpServers(file, (servers) => {
      for (const w of writes) servers[w.p.it.name] = w.p.entry;
    });
    if (backupPath) report.backups.push(backupPath);
    for (const w of writes) {
      const prev = state.resources[w.key];
      state.resources[w.key] = {
        type: "mcp",
        target: w.p.target,
        file,
        name: w.p.it.name,
        entry: w.p.entry,
        previous: w.previous,
        owners: [...new Set([...(prev?.owners || []), owner])],
      };
      touched.push(w.key);
      report.installed.push(`${w.p.it.name} → ${w.p.target === "claude-code" ? "Claude Code" : "Claude Desktop"}`);
    }
  }

  if (skillBundles.length && targets.includes("claude-desktop")) {
    try {
      const reg = await installCoworkPlugin(item, skillBundles, { variant: settings.desktopVariant || "auto", claudeCli: opts.claudeCli || settings.claudeCli });
      const key = `cowork|${reg.profileDir}|${reg.plugin}`;
      state.resources[key] = { type: "cowork", name: reg.plugin, plugin: reg.plugin, profileDir: reg.profileDir, owners: [owner] };
      touched.push(key);
      report.installed.push(`plugin ${reg.plugin} with ${skillBundles.length} skill${skillBundles.length > 1 ? "s" : ""} → Claude Desktop`);
    } catch (e) {
      report.skipped.push({ what: "skills in Claude Desktop", reason: e.message });
    }
  }

  for (const { name, files } of targets.includes("claude-code") ? skillBundles : []) {
    const dir = assertWritableDir(path.join(claudeCodeSkillsDir(), name));
    const key = skillKey(dir);
    const res = state.resources[key];
    const hash = hashFiles(files);
    if (fs.existsSync(dir)) {
      if (res) {
        if (!res.owners.includes(owner)) res.owners.push(owner);
        const onDisk = hashFiles(readSkillDir(dir));
        if (onDisk !== res.hash) {
          report.skipped.push({ what: `skill ${name}`, reason: "you edited this skill, so it was left as is" });
          touched.push(key);
          continue;
        }
        if (onDisk === hash) {
          touched.push(key);
          report.installed.push(`skill ${name} (already up to date)`);
          continue;
        }
        fs.rmSync(dir, { recursive: true, force: true });
      } else if (opts.replaceExisting) {
        report.backups.push(moveToBackup(dir, name));
      } else {
        report.skipped.push({ what: `skill ${name}`, reason: "a skill with this name already exists in ~/.claude/skills" });
        continue;
      }
    }
    for (const [rel, content] of Object.entries(files)) {
      const target = assertWritableDir(path.join(dir, safeRelative(rel)));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content);
    }
    state.resources[key] = { type: "skill", dir, name, hash, owners: [...new Set([...(res?.owners || []), owner])] };
    touched.push(key);
    report.installed.push(`skill ${name} → ~/.claude/skills`);
  }

  if (touched.length) {
    const prev = state.items[owner];
    state.items[owner] = {
      title: item.title,
      kind: item.kind,
      installedAt: new Date().toISOString(),
      targets: [...new Set([...(prev?.targets || []), ...targets])],
      resources: [...new Set([...(prev?.resources || []), ...touched])],
    };
  }
  saveState(state);
  return report;
}

// ---------- uninstall ----------
export async function uninstall(itemId, opts = {}) {
  const state = loadState();
  const rec = state.items[itemId];
  const report = { removed: [], kept: [], backups: [] };
  if (!rec) return report;
  const byFile = new Map();
  for (const key of rec.resources) {
    const res = state.resources[key];
    if (!res) continue;
    res.owners = res.owners.filter((o) => o !== itemId);
    if (res.owners.length) {
      report.kept.push(`${res.name} (still used by another installed item)`);
      continue;
    }
    if (res.type === "mcp") {
      if (!byFile.has(res.file)) byFile.set(res.file, []);
      byFile.get(res.file).push({ key, res });
    } else if (res.type === "cowork") {
      try {
        await uninstallCoworkPlugin(res, { claudeCli: opts.claudeCli });
        report.removed.push(`plugin ${res.plugin} from Claude Desktop`);
      } catch (e) {
        report.kept.push(`${res.plugin} in Claude Desktop (${e.message})`);
      }
      delete state.resources[key];
    } else if (res.type === "skill") {
      if (fs.existsSync(res.dir)) {
        const onDisk = hashFiles(readSkillDir(res.dir));
        if (onDisk === res.hash) fs.rmSync(assertWritableDir(res.dir), { recursive: true, force: true });
        else report.backups.push(moveToBackup(assertWritableDir(res.dir), res.name));
      }
      delete state.resources[key];
      report.removed.push(`skill ${res.name}`);
    }
  }
  for (const [file, list] of byFile) {
    if (!fs.existsSync(file)) {
      for (const { key } of list) delete state.resources[key];
      continue;
    }
    const { backupPath } = updateMcpServers(
      file,
      (servers) => {
        for (const { res } of list) {
          const current = servers[res.name];
          if (current === undefined) continue;
          if (!isDeepStrictEqual(current, res.entry)) {
            report.kept.push(`${res.name} (edited outside Agents Catalog, left in place)`);
            continue;
          }
          if (res.previous !== undefined) servers[res.name] = res.previous;
          else delete servers[res.name];
        }
      },
      { createIfMissing: false },
    );
    if (backupPath) report.backups.push(backupPath);
    for (const { key, res } of list) {
      delete state.resources[key];
      report.removed.push(`${res.name} from ${res.target === "claude-code" ? "Claude Code" : "Claude Desktop"}`);
    }
  }
  delete state.items[itemId];
  saveState(state);
  return report;
}
