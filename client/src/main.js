// Agents Catalog desktop client: Electron main process.
import { app, BrowserWindow, dialog, ipcMain, shell } from "electron";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fetchCatalog, fetchUcSkill } from "./lib/catalog-client.js";
import { findDatabricksCli, listProfiles, login, normalizeHost } from "./lib/databricks.js";
import { configPathFor, expandItem, install, loadState, statusAll, uninstall } from "./lib/installer.js";
import { claudeCodeConfigPath, claudeCodeSkillsDir, desktopVariants, protectedPaths } from "./lib/paths.js";
import { loadSettings, saveSettings } from "./lib/settings.js";
import { buildZip } from "./shared/zip.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
let catalogCache = null;

function runtime() {
  const bridgeSource = app.isPackaged
    ? path.join(process.resourcesPath, "bridge", "agents-mcp-bridge.cjs")
    : path.join(HERE, "..", "bridge", "agents-mcp-bridge.cjs");
  return { execPath: process.execPath, bridgeSource, nodePath: process.env.AGENTS_BRIDGE_NODE || "" };
}

function byId() {
  return new Map((catalogCache?.catalog.items || []).map((i) => [i.id, i]));
}

async function loadCatalog(refresh) {
  const settings = loadSettings();
  const result = await fetchCatalog(settings, { refresh });
  if (!settings.databricksHost && result.catalog.workspaceHost) {
    saveSettings({ databricksHost: result.catalog.workspaceHost });
  }
  catalogCache = result;
  return { ...result, status: statusAll(result.catalog.items, loadSettings()) };
}

function findItem(id) {
  const item = byId().get(id);
  if (!item) throw new Error(`Unknown catalog item ${id}`);
  return item;
}

async function envInfo() {
  const settings = loadSettings();
  const cli = await findDatabricksCli(settings.databricksCli);
  return {
    version: app.getVersion(),
    platform: process.platform,
    cli,
    profiles: listProfiles(),
    claudeCodeConfig: claudeCodeConfigPath(),
    skillsDir: claudeCodeSkillsDir(),
    desktopVariants: desktopVariants(),
    desktopConfig: configPathFor("claude-desktop", settings),
    protectedPaths: protectedPaths(),
    settings,
  };
}

function skillFilesFor(item, settings) {
  const { skills } = expandItem(item, byId());
  return Promise.all(
    skills.map(async (s) => {
      if (s.files) return { name: s.name, files: Object.fromEntries(Object.entries(s.files).map(([k, v]) => [k, Buffer.from(v)])) };
      if (s.item?.skill?.files) return { name: s.name, files: Object.fromEntries(Object.entries(s.item.skill.files).map(([k, v]) => [k, Buffer.from(v)])) };
      return { name: s.name, files: await fetchUcSkill(s.item, settings) };
    }),
  );
}

function registerIpc() {
  const handle = (channel, fn) =>
    ipcMain.handle(channel, async (_e, ...args) => {
      try {
        return { ok: true, value: await fn(...args) };
      } catch (err) {
        return { ok: false, error: err.message, code: err.code };
      }
    });

  handle("env:info", envInfo);
  handle("settings:save", (patch) => saveSettings(patch));
  handle("catalog:load", (refresh) => loadCatalog(Boolean(refresh)));
  handle("item:install", async (id, opts) => {
    const settings = loadSettings();
    const report = await install(findItem(id), byId(), {
      targets: opts.targets,
      inputs: opts.inputs,
      replaceExisting: Boolean(opts.replaceExisting),
      settings,
      runtime: runtime(),
      fetchSkill: (item) => fetchUcSkill(item, settings),
    });
    return { report, status: statusAll(catalogCache.catalog.items, settings) };
  });
  handle("item:uninstall", async (id) => {
    const report = await uninstall(id);
    return { report, status: statusAll(catalogCache.catalog.items, loadSettings()) };
  });
  handle("state:get", () => loadState());
  handle("skill:export", async (id) => {
    const item = findItem(id);
    const bundles = await skillFilesFor(item, loadSettings());
    if (!bundles.length) throw new Error("This item has no skills");
    const saved = [];
    for (const b of bundles) {
      const { canceled, filePath } = await dialog.showSaveDialog({ defaultPath: `${b.name}.zip`, filters: [{ name: "Zip", extensions: ["zip"] }] });
      if (canceled || !filePath) continue;
      fs.writeFileSync(filePath, buildZip(Object.fromEntries(Object.entries(b.files).map(([k, v]) => [`${b.name}/${k}`, v]))));
      saved.push(filePath);
    }
    return saved;
  });
  handle("auth:login", async () => {
    const s = loadSettings();
    if (!s.databricksHost) throw new Error("Set the Databricks workspace URL first");
    await login({ host: s.databricksHost, profile: s.databricksProfile, cli: s.databricksCli });
    return true;
  });
  handle("open:external", (url) => {
    if (!/^https:\/\//i.test(url)) throw new Error("Only https links can be opened");
    return shell.openExternal(url);
  });
  handle("open:path", (p) => shell.showItemInFolder(p));
}

const ICON = path.join(HERE, "assets", "icon.png");

function createWindow() {
  const win = new BrowserWindow({
    icon: ICON, // window and taskbar icon on Windows and Linux; macOS uses the bundle icon
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    title: "Agents Catalog",
    backgroundColor: "#f9f7f4",
    webPreferences: {
      preload: path.join(HERE, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.loadFile(path.join(HERE, "renderer", "index.html"));
  return win;
}

/** Headless smoke test: load the catalog, render the UI, capture a screenshot. Used by `npm run selftest`. */
async function selfTest() {
  const out = { ok: true, steps: [] };
  const step = (name, data) => out.steps.push({ name, ...data });
  try {
    const cat = await loadCatalog(false);
    step("catalog", { origin: cat.origin, error: cat.error, items: cat.catalog.items.length, counts: cat.catalog.counts });
    const win = createWindow();
    await new Promise((r) => win.webContents.once("did-finish-load", r));
    await new Promise((r) => setTimeout(r, 2500));
    const cards = await win.webContents.executeJavaScript("document.querySelectorAll('.card').length");
    step("render", { cards });
    if (process.env.AGENTS_SCREENSHOT) {
      const img = await win.webContents.capturePage();
      fs.writeFileSync(process.env.AGENTS_SCREENSHOT, img.toPNG());
      step("screenshot", { path: process.env.AGENTS_SCREENSHOT });
    }
    if (process.env.AGENTS_SELFTEST_INSTALL) {
      const id = process.env.AGENTS_SELFTEST_INSTALL;
      const settings = loadSettings();
      const report = await install(findItem(id), byId(), {
        targets: ["claude-code", "claude-desktop"],
        inputs: {},
        settings,
        runtime: runtime(),
        fetchSkill: (item) => fetchUcSkill(item, settings),
      });
      step("install", { id, report, status: statusAll(catalogCache.catalog.items, settings)[id] });
      if (process.env.AGENTS_SELFTEST_UNINSTALL) step("uninstall", { id, report: await uninstall(id) });
    }
    if (cards < 1) out.ok = false;
  } catch (e) {
    out.ok = false;
    out.error = e.stack || e.message;
  }
  process.stdout.write(`AGENTS_SELFTEST ${JSON.stringify(out)}\n`);
  app.exit(out.ok ? 0 : 1);
}

app.setName("Agents Catalog");
app.whenReady().then(() => {
  // When running from source (npm start), show the app icon in the Dock too.
  if (process.platform === "darwin" && !app.isPackaged) app.dock?.setIcon(ICON);
  registerIpc();
  if (process.argv.includes("--self-test")) return selfTest();
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});
app.on("window-all-closed", () => {
  if (process.platform !== "darwin" || process.argv.includes("--self-test")) app.quit();
});

export { normalizeHost };
