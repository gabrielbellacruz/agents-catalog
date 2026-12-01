import {
  KIND_PLURAL,
  SOURCE_LABELS,
  cardHtml,
  componentsHtml,
  emptyStateHtml,
  facetEntries,
  describeMcp,
  detailHeaderHtml,
  escapeHtml,
  filterItems,
} from "./shared/catalog-ui.mjs";
import { CLAUDE_CODE_OAUTH, buildDesktopEntry, claudeMcpAddCommand } from "./shared/entries.mjs";

const state = { catalog: null, byId: new Map(), kind: "all", source: "all", category: "all", query: "" };
const $ = (id) => document.getElementById(id);

async function load() {
  try {
    const res = await fetch("api/catalog");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    state.catalog = await res.json();
    state.byId = new Map(state.catalog.items.map((i) => [i.id, i]));
    const notices = state.catalog.warnings.map((w) => `<div class="notice">${escapeHtml(w)}</div>`).join("");
    $("notices").innerHTML = notices;
    render();
    const fromHash = decodeURIComponent(location.hash.slice(1));
    if (fromHash === "client") showClient();
    else if (fromHash && state.byId.has(fromHash)) showDetail(fromHash);
  } catch (e) {
    $("grid").innerHTML = `<div class="empty">Could not load the catalog: ${escapeHtml(e.message)}</div>`;
  }
}

function facetButtons(group, entries, labels, active) {
  return entries
    .map(
      ([value, count]) =>
        `<button class="facet ${value === active ? "active" : ""}" data-group="${group}" data-value="${escapeHtml(value)}"><span>${escapeHtml(
          labels?.[value] || value,
        )}</span><span class="count">${count}</span></button>`,
    )
    .join("");
}

function render() {
  const items = state.catalog.items;
  $("sidebar").innerHTML = `
    <h4>Type</h4>${facetButtons("kind", facetEntries(items, "kind", state, ["plugin", "mcp", "skill"]), KIND_PLURAL, state.kind)}
    <h4>Source</h4>${facetButtons("source", facetEntries(items, "source", state), { all: "All sources", ...SOURCE_LABELS }, state.source)}
    <h4>Category</h4>${facetButtons("category", facetEntries(items, "category", state), { all: "All categories" }, state.category)}`;
  const filtered = filterItems(items, state);
  $("heading").textContent = state.category !== "all" ? state.category : KIND_PLURAL[state.kind];
  $("grid").innerHTML = filtered.length ? filtered.map((i) => cardHtml(i)).join("") : emptyStateHtml(state, "The catalog is empty.");
}

function clearFilters() {
  Object.assign(state, { kind: "all", source: "all", category: "all", query: "" });
  $("q").value = "";
  render();
}

function codeBlock(label, text) {
  return `<div class="snippet-label">${escapeHtml(label)} <button class="btn copy" data-copy="${escapeHtml(text)}">Copy</button></div><pre>${escapeHtml(text)}</pre>`;
}

function installHelp(item) {
  const parts = [
    `<div class="notice info">The <a href="#client" data-show-client>Agents Catalog desktop client</a> installs this in one click into Claude Code and Claude Desktop, without touching your Unity Gateway or third-party inference settings.</div>`,
  ];
  if (item.kind === "mcp") {
    if (item.mcp.auth === "databricks-oauth") {
      const entry = { type: "http", url: item.mcp.url, oauth: CLAUDE_CODE_OAUTH };
      parts.push(codeBlock("Claude Code (~/.claude.json → mcpServers)", JSON.stringify({ [item.name]: entry }, null, 2)));
      parts.push(codeBlock("Or with the UG CLI", `ug mcp add`));
    } else if (item.mcp.auth === "databricks") {
      parts.push(codeBlock("Claude Code / Claude Desktop", "Install with the Agents Catalog desktop client. It runs a local bridge that signs requests with your Databricks CLI login."));
    } else {
      parts.push(codeBlock("Claude Code", claudeMcpAddCommand(item)));
      try {
        const mac = buildDesktopEntry(item, { platform: "darwin", inputs: placeholderInputs(item) });
        const win = buildDesktopEntry(item, { platform: "win32", inputs: placeholderInputs(item) });
        parts.push(codeBlock("Claude Desktop on macOS (claude_desktop_config.json → mcpServers)", JSON.stringify({ [item.name]: mac }, null, 2)));
        parts.push(codeBlock("Claude Desktop on Windows", JSON.stringify({ [item.name]: win }, null, 2)));
      } catch (e) {
        parts.push(`<p class="muted">Claude Desktop: ${escapeHtml(e.message)}.</p>`);
      }
    }
  }
  if (item.kind === "skill") {
    parts.push(`<p class="row"><a class="btn" href="api/skills/zip?id=${encodeURIComponent(item.id)}">Download skill (.zip)</a>
      <span class="muted">Unzip into <code>~/.claude/skills/</code> for Claude Code, or upload the zip in Claude Desktop under Settings → Capabilities → Skills.</span></p>`);
  }
  if (item.kind === "plugin") {
    const skills = (item.plugin.components || []).filter((c) => c.kind === "skill");
    if (skills.length) {
      parts.push(
        `<p class="row">${skills
          .map((c) => `<a class="btn" href="api/skills/zip?id=${encodeURIComponent(`${item.id}#skill:${c.name}`)}">${escapeHtml(c.name)}.zip</a>`)
          .join("")}</p>`,
      );
    }
  }
  return parts.join("");
}

function placeholderInputs(item) {
  return Object.fromEntries((item.mcp.inputs || []).map((i) => [i.key, `<${i.key}>`]));
}

function showDetail(id) {
  const item = state.byId.get(id);
  if (!item) return;
  history.replaceState(null, "", `#${encodeURIComponent(id)}`);
  $("detail-body").innerHTML = `
    ${detailHeaderHtml(item)}
    ${item.mcp ? `<div class="section"><h3>Connection</h3>${describeMcp(item)}</div>` : ""}
    ${item.kind === "plugin" ? `<div class="section"><h3>Includes</h3>${componentsHtml(item, state.byId)}</div>` : ""}
    ${item.uc ? `<div class="section"><h3>Unity Catalog</h3><dl class="facts"><dt>Securable</dt><dd><code>${escapeHtml(item.uc.fqn || `${item.uc.catalog}.${item.uc.schema}`)}</code></dd>${item.version ? `<dt>Version</dt><dd>${escapeHtml(item.version)}</dd>` : ""}</dl></div>` : ""}
    <div class="section"><h3>Install</h3>${installHelp(item)}</div>`;
  $("detail").showModal();
}

async function showClient() {
  history.replaceState(null, "", "#client");
  $("detail-body").innerHTML = `<h2>Agents Catalog desktop client</h2>
    <p>Browse this catalog from your desktop and install MCP servers, plugins and skills into Claude Code and Claude Desktop on macOS and Windows.</p>
    <p class="muted">The client only edits the <code>mcpServers</code> section of <code>~/.claude.json</code> and <code>claude_desktop_config.json</code>, backs both up first, and never changes Unity Gateway or third-party inference configuration.</p>
    <div class="release-list" id="releases"><div class="muted">Looking for downloads…</div></div>
    <div class="section"><h3>Connect the client</h3>
      <p>On first launch, open <strong>Settings</strong> in the client and paste these two values. The client signs in with your Databricks CLI login (<code>databricks auth login</code>).</p>
      ${codeBlock("Catalog app URL", location.origin)}
      ${codeBlock("Databricks workspace URL", state.catalog?.workspaceHost || "")}
    </div>`;
  $("detail").showModal();
  try {
    const res = await fetch("api/releases");
    const data = await res.json();
    const rows = data.releases.map(
      (r) => `<div class="release"><span>${escapeHtml(r.name)} <span class="muted">${r.size ? (r.size / 1048576).toFixed(1) + " MB" : ""}</span></span><a class="btn primary" href="${escapeHtml(r.url)}">Download</a></div>`,
    );
    if (data.github) rows.push(`<div class="release"><span>All releases and source code</span><a class="btn" href="${escapeHtml(data.github)}" target="_blank" rel="noopener">GitHub ↗</a></div>`);
    $("releases").innerHTML = rows.join("") || `<div class="muted">No builds have been published yet.</div>`;
  } catch (e) {
    $("releases").innerHTML = `<div class="muted">Could not list downloads: ${escapeHtml(e.message)}</div>`;
  }
}

document.addEventListener("click", (e) => {
  const facet = e.target.closest(".facet");
  if (facet) {
    state[facet.dataset.group] = facet.dataset.value;
    render();
    return;
  }
  if (e.target.closest('[data-action="clear-filters"]')) return clearFilters();
  const card = e.target.closest(".card");
  if (card) return showDetail(card.dataset.id);
  const copy = e.target.closest("[data-copy]");
  if (copy) {
    navigator.clipboard.writeText(copy.dataset.copy);
    copy.textContent = "Copied";
    setTimeout(() => (copy.textContent = "Copy"), 1200);
    return;
  }
  if (e.target.closest("[data-show-client]")) {
    e.preventDefault();
    $("detail").close();
    showClient();
  }
});
$("q").addEventListener("input", (e) => {
  state.query = e.target.value;
  render();
});
$("close").addEventListener("click", () => $("detail").close());
$("detail").addEventListener("close", () => history.replaceState(null, "", location.pathname));
$("get-client").addEventListener("click", showClient);
window.__agentsStarted = true;
load();
