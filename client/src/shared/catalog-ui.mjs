// Generated from shared/catalog-ui.mjs by scripts/sync-shared.mjs. Do not edit.
// Browser rendering helpers shared by the web catalog and the desktop client.

export const KIND_LABELS = { mcp: "MCP server", plugin: "Plugin", skill: "Skill" };
export const KIND_PLURAL = { all: "Everything", mcp: "MCP servers", plugin: "Plugins", skill: "Skills" };
export const SOURCE_LABELS = {
  curated: "Curated",
  "databricks-system-ai": "Databricks system.ai",
  "databricks-managed": "Databricks managed",
  "unity-catalog": "Unity Catalog",
  open: "Open / third party",
};

export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  return h >>> 0;
}

export function monogram(item, size = "md") {
  const base = (item.title || item.name || "?").replace(/\(.*\)/, "").trim();
  const words = base.split(/[\s_-]+/).filter(Boolean);
  const letters = (words.length > 1 ? words[0][0] + words[1][0] : base.slice(0, 2)).toUpperCase();
  const tone = hash(item.publisher || item.name || "") % 6;
  return `<div class="mono mono-${size} t${tone}" aria-hidden="true">${escapeHtml(letters)}</div>`;
}

export function filterItems(items, { query = "", kind = "all", source = "all", category = "all", installedIds = null } = {}) {
  const q = query.trim().toLowerCase();
  return items.filter((it) => {
    if (kind !== "all" && it.kind !== kind) return false;
    if (source !== "all" && it.source !== source) return false;
    if (category !== "all" && it.category !== category) return false;
    if (installedIds && !installedIds.has(it.id)) return false;
    if (!q) return true;
    return [it.title, it.name, it.description, it.publisher, it.category, ...(it.tags || [])]
      .join(" ")
      .toLowerCase()
      .includes(q);
  });
}

export function facetCounts(items, field) {
  const counts = new Map();
  for (const it of items) counts.set(it[field], (counts.get(it[field]) || 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));
}

/**
 * Counts for one facet group, computed with every *other* active filter applied,
 * so a facet's number always equals the results you get by clicking it.
 * Facets with no results are dropped, except the active one.
 */
export function facetEntries(items, field, filters, values = null) {
  const scoped = filterItems(items, { ...filters, [field]: "all" });
  const counts = new Map();
  for (const it of scoped) counts.set(it[field], (counts.get(it[field]) || 0) + 1);
  const keys = values || [...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a) || String(a).localeCompare(String(b)));
  const entries = [["all", scoped.length]];
  for (const k of keys) {
    const n = counts.get(k) || 0;
    if (n > 0 || filters[field] === k) entries.push([k, n]);
  }
  if (filters[field] !== "all" && !entries.some(([k]) => k === filters[field])) entries.push([filters[field], 0]);
  return entries;
}

export function hasActiveFilters(filters) {
  return Boolean(filters.query?.trim()) || ["kind", "source", "category"].some((k) => filters[k] && filters[k] !== "all");
}

export function emptyStateHtml(filters, fallback = "Nothing to show yet.") {
  if (!hasActiveFilters(filters)) return `<div class="empty">${escapeHtml(fallback)}</div>`;
  const what = filters.query?.trim() ? `Nothing matches “${escapeHtml(filters.query.trim())}” with these filters.` : "Nothing matches these filters.";
  return `<div class="empty">${what}<div class="row" style="justify-content:center;margin-top:12px"><button class="btn" type="button" data-action="clear-filters">Clear filters</button></div></div>`;
}

export function badgesHtml(item) {
  const out = [`<span class="pill pill-kind pill-${item.kind}">${KIND_LABELS[item.kind]}</span>`];
  out.push(`<span class="pill pill-source">${escapeHtml(SOURCE_LABELS[item.source] || item.source)}</span>`);
  if (item.verified) out.push(`<span class="pill pill-verified" title="Reviewed by the catalog maintainers">Verified</span>`);
  return out.join("");
}

export function cardHtml(item, statusHtml = "") {
  return `
  <button class="card" data-id="${escapeHtml(item.id)}" type="button">
    <div class="card-head">
      ${monogram(item)}
      <div class="card-title">
        <div class="title">${escapeHtml(item.title)}</div>
        <div class="publisher">${escapeHtml(item.publisher || "")}</div>
      </div>
      ${statusHtml}
    </div>
    <p class="desc">${escapeHtml(item.description)}</p>
    <div class="badges">${badgesHtml(item)}</div>
  </button>`;
}

/** Describe the parts of a plugin, resolving referenced catalog items. */
export function pluginComponents(item, byId) {
  return (item.plugin?.components || []).map((c) => {
    if (c.ref) {
      const ref = byId.get(c.ref);
      return { ref: c.ref, kind: ref?.kind || "mcp", title: ref?.title || c.ref, available: Boolean(ref), item: ref };
    }
    return { kind: c.kind, title: c.name, available: true, inline: c };
  });
}

export function componentsHtml(item, byId) {
  const comps = pluginComponents(item, byId);
  if (!comps.length) return "";
  return `<ul class="components">${comps
    .map(
      (c) =>
        `<li class="${c.available ? "" : "unavailable"}"><span class="pill pill-kind pill-${c.kind}">${KIND_LABELS[c.kind] || c.kind}</span> ${escapeHtml(c.title)}${
          c.available ? "" : ' <span class="muted">(not available in this workspace)</span>'
        }</li>`,
    )
    .join("")}</ul>`;
}

export function detailHeaderHtml(item) {
  return `
  <div class="detail-head">
    ${monogram(item, "lg")}
    <div>
      <h2>${escapeHtml(item.title)}</h2>
      <div class="publisher">${escapeHtml(item.publisher || "")} · ${escapeHtml(item.category || "")}</div>
      <div class="badges">${badgesHtml(item)}</div>
    </div>
  </div>
  <p class="detail-desc">${escapeHtml(item.description)}</p>
  ${item.homepage ? `<p><a href="${escapeHtml(item.homepage)}" target="_blank" rel="noopener noreferrer">Documentation ↗</a></p>` : ""}`;
}

export function describeMcp(item) {
  const m = item.mcp;
  if (!m) return "";
  const auth = {
    oauth: "OAuth in the browser on first use",
    none: "No authentication",
    header: "Token you provide",
    databricks: "Your Databricks login (Databricks CLI)",
    "databricks-oauth": "Databricks OAuth through AI Gateway",
  }[m.auth || "none"];
  const rows = [
    ["Transport", m.transport === "http" ? "Remote (streamable HTTP)" : "Local process (stdio)"],
    [m.transport === "http" ? "URL" : "Command", m.transport === "http" ? m.url : [m.command, ...(m.args || [])].join(" ")],
  ];
  if (m.transport === "http") rows.push(["Authentication", auth]);
  if (m.desktopAuth?.type === "claude-code-oauth") rows.push(["Claude Desktop", "Reuses your Claude Code sign-in through a local bridge"]);
  const plain = new Set(["Authentication", "Claude Desktop"]);
  return `<dl class="facts">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${plain.has(k) ? escapeHtml(v) : `<code>${escapeHtml(v)}</code>`}</dd>`).join("")}</dl>`;
}
