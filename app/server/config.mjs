// Deployment configuration. Nothing here is specific to one workspace:
// volumes come from app resources (see app.yaml `valueFrom`), and per-deployment
// settings live in a JSON file inside the config volume, editable without a redeploy.

/** "catalog.schema.volume" -> "/Volumes/catalog/schema/volume" */
export function volumePath(fullName) {
  const raw = String(fullName || "").trim();
  if (raw.startsWith("/Volumes/")) return raw; // the platform may inject the path form
  const parts = raw.split(".");
  if (parts.length !== 3 || parts.some((p) => !p)) return "";
  return `/Volumes/${parts.join("/")}`;
}

const trim = (p) => String(p || "").replace(/\/+$/, "");

/** Folder whose files are offered as desktop client downloads. */
export const RELEASES_DIR = trim(process.env.RELEASES_PATH || volumePath(process.env.RELEASES_VOLUME));

/** Folder holding catalog-settings.json. */
export const CONFIG_DIR = trim(process.env.CONFIG_PATH || volumePath(process.env.CONFIG_VOLUME));

export const SETTINGS_FILE = CONFIG_DIR ? `${CONFIG_DIR}/catalog-settings.json` : "";
