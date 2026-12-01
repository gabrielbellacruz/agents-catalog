import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stateDir } from "./paths.js";
import { normalizeHost, profilesForHost } from "./databricks.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULTS_FILE = path.join(HERE, "..", "defaults.json");
const settingsFile = () => path.join(stateDir(), "settings.json");

function defaults() {
  let d = {};
  try {
    d = JSON.parse(fs.readFileSync(DEFAULTS_FILE, "utf8"));
  } catch {
    /* no build-time defaults */
  }
  return {
    catalogUrl: process.env.AGENTS_CATALOG_URL || d.catalogUrl || "",
    databricksHost: process.env.AGENTS_DATABRICKS_HOST || d.databricksHost || "",
    databricksProfile: "",
    databricksCli: "",
    desktopVariant: "auto",
    defaultTargets: ["claude-code", "claude-desktop"],
  };
}

export function loadSettings() {
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(settingsFile(), "utf8"));
  } catch {
    /* first run */
  }
  const s = { ...defaults(), ...saved };
  s.databricksHost = normalizeHost(s.databricksHost);
  // Pick the profile that matches the workspace when none was chosen explicitly.
  if (!s.databricksProfile && s.databricksHost) {
    const matches = profilesForHost(s.databricksHost);
    if (matches.length === 1) s.databricksProfile = matches[0].name;
    else if (matches.length > 1) s.databricksProfile = (matches.find((p) => p.authType === "databricks-cli") || matches[0]).name;
  }
  return s;
}

export function saveSettings(patch) {
  const allowed = ["catalogUrl", "databricksHost", "databricksProfile", "databricksCli", "desktopVariant", "defaultTargets"];
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(settingsFile(), "utf8"));
  } catch {
    /* first save */
  }
  for (const k of allowed) if (k in patch) saved[k] = patch[k];
  if (saved.databricksHost) saved.databricksHost = normalizeHost(saved.databricksHost);
  fs.mkdirSync(stateDir(), { recursive: true, mode: 0o700 });
  fs.writeFileSync(settingsFile(), JSON.stringify(saved, null, 2), { mode: 0o600 });
  return loadSettings();
}
