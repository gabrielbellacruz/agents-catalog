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
  pluginComponents,
} from "../shared/catalog-ui.mjs";

const api = window.agents;
const $ = (id) => document.getElementById(id);
const state = {
  catalog: null,
  origin: null,
  error: null,
  status: {},
  byId: new Map(),
  env: null,
  view: "browse",
  kind: "all",
  source: "all",
  category: "all",
  query: "",
  openId: null,
  busy: false,
};

const TARGET_LABELS = { "claude-code": "Claude Code", "claude-desktop": "Claude Desktop" };

function toast(msg, isErr = false) {
  const t = $("toast");
  t.textContent = msg;
  t.className = `toast${isErr ? " err" : ""}`;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), isErr ? 7000 : 3500);
}

function overallStatus(id) {
  const s = state.status[id];
  if (!s) return "absent";
  const vals = Object.values(s.targets);
  if (vals.includes("installed")) return "installed";
  if (vals.includes("external")) return "external";
  if (vals.includes("partial")) return "partial";
  return "absent";
}

function statusPill(id) {
  const s = overallStatus(id);
  if (s === "installed") return `<span class="status installed">Installed</span>`;
  if (s === "external") return `<span class="status external" title="Already configured outside Agents Catalog">Configured</span>`;
  if (s === "partial") return `<span class="status external">Partly installed</span>`;
  return "";
}

async function loadCatalog(refresh = false) {
  $("conn").innerHTML = `<span class="status-dot"></span>Loading…`;
  try {
    const res = await api.loadCatalog(refresh);
    state.catalog = res.catalog;
    state.origin = res.origin;
    state.error = res.error;
    state.status = res.status;
    state.byId = new Map(res.catalog.items.map((i) => [i.id, i]));
    const label = { remote: "Connected", cache: "Offline (cached)", bundled: "Offline (bundled)" }[res.origin];
    const dot = res.origin === "remote" ? "ok" : "warn";
    $("conn").innerHTML = `<span class="status-dot ${dot}"></span>${label}`;
    $("conn").title = res.error || res.catalog.workspaceHost || "";
    renderNotices();
    render();
    if (state.openId) showDetail(state.openId);
  } catch (e) {
    $("conn").innerHTML = `<span class="status-dot err"></span>Error`;
    $("grid").innerHTML = `<div class="empty">${escapeHtml(e.message)}</div>`;
  }
}

function renderNotices() {
  const out = [];
  if (state.error) {
    const signIn = /sign-in|auth/i.test(state.error) ? ` <button class="btn" data-action="login">Sign in to Databricks</button>` : "";
    out.push(`<div class="notice">Could not reach the remote catalog, so this is the ${state.origin === "cache" ? "last downloaded" : "bundled"} copy. ${escapeHtml(state.error)}${signIn}</div>`);
  }
  for (const w of state.catalog.warnings || []) if (state.origin === "remote") out.push(`<div class="notice">${escapeHtml(w)}</div>`);
  $("notices").innerHTML = out.join("");
}

function facetButtons(group, entries, labels, active) {
  return entries
    .map(
      ([value, count]) =>
        `<button class="facet ${value === active ? "active" : ""}" data-group="${group}" data-value="${escapeHtml(value)}"><span>${escapeHtml(labels?.[value] || value)}</span><span class="count">${count}</span></button>`,
    )
    .join("");
}

function render() {
  const items = state.catalog.items;
  const installedIds = new Set(items.filter((i) => overallStatus(i.id) !== "absent").map((i) => i.id));
  const filters = { ...state, installedIds: state.view === "installed" ? installedIds : null };
  const inView = state.view === "installed" ? items.filter((i) => installedIds.has(i.id)) : items;
  $("sidebar").innerHTML = `
    <h4>Library</h4>
    ${facetButtons("view", [["browse", items.length], ["installed", installedIds.size]], { browse: "Browse catalog", installed: "Installed" }, state.view)}
    <h4>Type</h4>${facetButtons("kind", facetEntries(inView, "kind", filters, ["plugin", "mcp", "skill"]), KIND_PLURAL, state.kind)}
    <h4>Source</h4>${facetButtons("source", facetEntries(inView, "source", filters), { all: "All sources", ...SOURCE_LABELS }, state.source)}
    <h4>Category</h4>${facetButtons("category", facetEntries(inView, "category", filters), { all: "All categories" }, state.category)}`;
  const filtered = filterItems(items, filters);
  $("heading").textContent = state.view === "installed" ? "Installed" : state.category !== "all" ? state.category : KIND_PLURAL[state.kind];
  $("grid").innerHTML = filtered.length
    ? filtered.map((i) => cardHtml(i, statusPill(i.id))).join("")
    : emptyStateHtml(state, state.view === "installed" ? "Nothing installed yet." : "The catalog is empty.");
}

function clearFilters() {
  Object.assign(state, { kind: "all", source: "all", category: "all", query: "" });
  $("q").value = "";
  render();
}

/** All MCP items an install touches, to collect their required inputs. */
function mcpParts(item) {
  if (item.kind === "mcp") return [item];
  if (item.kind === "plugin") return pluginComponents(item, state.byId).filter((c) => c.item?.kind === "mcp").map((c) => c.item);
  return [];
}

function statusText(s) {
  return { installed: "Installed", external: "Already configured", partial: "Partly installed", absent: "Not installed" }[s] || s;
}

function installPanel(item) {
  const st = state.status[item.id] || { targets: {}, managed: false };
  const env = state.env;
  const defaults = env.settings.defaultTargets || ["claude-code", "claude-desktop"];
  const pathsFor = { "claude-code": env.claudeCodeConfig, "claude-desktop": env.desktopConfig };
  const targets = ["claude-code", "claude-desktop"]
    .map(
      (t) => `<label class="check"><input type="checkbox" name="target" value="${t}" ${defaults.includes(t) ? "checked" : ""} />
      <div><div class="title-row"><strong>${TARGET_LABELS[t]}</strong><span class="target-status status ${st.targets[t] === "installed" ? "installed" : st.targets[t] === "absent" ? "" : "external"}">${statusText(st.targets[t])}</span></div>
      <small class="paths">${escapeHtml(pathsFor[t])}${item.kind !== "mcp" ? ` · skills in ${escapeHtml(env.skillsDir)}` : ""}</small></div></label>`,
    )
    .join("");
  const inputs = mcpParts(item)
    .flatMap((m) => (m.mcp.inputs || []).map((inp) => ({ ...inp, owner: m })))
    .map(
      (inp) => `<div class="field"><label for="in-${escapeHtml(inp.owner.id)}-${inp.key}">${escapeHtml(inp.label)}${inp.owner.id !== item.id ? ` <span class="muted">(${escapeHtml(inp.owner.title)})</span>` : ""}</label>
      <input id="in-${escapeHtml(inp.owner.id)}-${inp.key}" data-owner="${escapeHtml(inp.owner.id)}" data-key="${inp.key}" type="${inp.secret ? "password" : "text"}" placeholder="${escapeHtml(inp.placeholder || "")}" value="${escapeHtml(inp.default || "")}" ${inp.required && !inp.default ? "required" : ""} autocomplete="off" />
      ${inp.hint ? `<span class="hint">${escapeHtml(inp.hint)}</span>` : ""}
      ${inp.secret ? `<span class="hint">Stored in the MCP entry of the config file you install into.</span>` : ""}</div>`,
    )
    .join("");
  const hasSkills = item.kind === "skill" || (item.kind === "plugin" && pluginComponents(item, state.byId).some((c) => c.kind === "skill"));
  const dbAuth = mcpParts(item).some((m) => m.mcp.auth === "databricks" || m.mcp.auth === "databricks-oauth");
  return `
    <div class="section"><h3>Install into</h3>${targets}${inputs}
      <label class="check"><input type="checkbox" id="replace" /><div><strong>Replace existing entries with the same name</strong><small>Off by default. The replaced entry is backed up and restored if you uninstall.</small></div></label>
      ${dbAuth ? `<p class="muted">Databricks servers sign requests with your Databricks CLI login${env.settings.databricksProfile ? ` (profile <code>${escapeHtml(env.settings.databricksProfile)}</code>)` : ""}. Claude Code uses Databricks OAuth for system.ai services, and Claude Desktop uses a local bridge.</p>` : ""}
      <div class="row">
        <button class="btn primary" data-action="install" ${state.busy ? "disabled" : ""}>${st.managed ? "Update" : "Install"}</button>
        ${st.managed ? `<button class="btn danger" data-action="uninstall" ${state.busy ? "disabled" : ""}>Uninstall</button>` : ""}
        ${hasSkills ? `<button class="btn" data-action="export">Export skill .zip for Claude Desktop</button>` : ""}
      </div>
      <p class="muted">Restart Claude Desktop to load new MCP servers. Claude Code loads them in new sessions.${hasSkills ? " Skills go into the Claude Code skills folder, and into Claude Desktop as a plugin named after this item (this needs the Claude Code CLI, and a Cowork session started once). Start a new Claude Desktop session to see them." : ""}</p>
      <div id="report"></div>
    </div>`;
}

function showDetail(id) {
  const item = state.byId.get(id);
  if (!item) return;
  state.openId = id;
  $("detail-body").innerHTML = `
    ${detailHeaderHtml(item)}
    ${item.mcp ? `<div class="section"><h3>Connection</h3>${describeMcp(item)}</div>` : ""}
    ${item.kind === "plugin" ? `<div class="section"><h3>Includes</h3>${componentsHtml(item, state.byId)}</div>` : ""}
    ${item.uc ? `<div class="section"><h3>Unity Catalog</h3><dl class="facts"><dt>Securable</dt><dd><code>${escapeHtml(item.uc.fqn || `${item.uc.catalog}.${item.uc.schema}`)}</code></dd>${item.version ? `<dt>Version</dt><dd>${escapeHtml(item.version)}</dd>` : ""}</dl></div>` : ""}
    ${installPanel(item)}`;
  if (!$("detail").open) $("detail").showModal();
}

function reportHtml(r) {
  const list = (title, arr, fmt = (x) => escapeHtml(x)) => (arr?.length ? `<strong>${title}</strong><ul>${arr.map((x) => `<li>${fmt(x)}</li>`).join("")}</ul>` : "");
  return `<div class="report">${list("Done", r.installed || r.removed)}${list("Skipped", r.skipped, (s) => `${escapeHtml(s.what)}: ${escapeHtml(s.reason)}`)}${list("Left in place", r.kept)}${list("Backups", r.backups)}</div>`;
}

async function doInstall() {
  const item = state.byId.get(state.openId);
  const targets = [...document.querySelectorAll('input[name="target"]:checked')].map((i) => i.value);
  const inputs = {};
  for (const el of document.querySelectorAll("input[data-key]")) {
    if (el.required && !el.value.trim()) {
      el.focus();
      return toast(`${el.previousElementSibling.textContent.trim()} is required`, true);
    }
    (inputs[el.dataset.owner] ||= {})[el.dataset.key] = el.value.trim();
  }
  state.busy = true;
  try {
    const res = await api.install(item.id, { targets, inputs, replaceExisting: $("replace").checked });
    state.status = res.status;
    render();
    showDetail(item.id);
    $("report").innerHTML = reportHtml(res.report);
    toast(res.report.installed.length ? `Installed ${item.title}` : "Nothing new was installed");
  } catch (e) {
    toast(e.message, true);
  } finally {
    state.busy = false;
  }
}

async function doUninstall() {
  const item = state.byId.get(state.openId);
  if (!confirm(`Uninstall ${item.title}? Only what Agents Catalog added is removed.`)) return;
  state.busy = true;
  try {
    const res = await api.uninstall(item.id);
    state.status = res.status;
    render();
    showDetail(item.id);
    $("report").innerHTML = reportHtml(res.report);
    toast(`Uninstalled ${item.title}`);
  } catch (e) {
    toast(e.message, true);
  } finally {
    state.busy = false;
  }
}

function showSettings() {
  const env = state.env;
  const s = env.settings;
  const profiles = env.profiles.filter((p) => !s.databricksHost || p.host === s.databricksHost);
  $("settings-body").innerHTML = `
    <h2>Settings</h2>
    <div class="field"><label for="s-url">Catalog app URL</label><input id="s-url" value="${escapeHtml(s.catalogUrl)}" placeholder="https://agents-catalog-….databricksapps.com" /><span class="hint">The Databricks App that serves the catalog.</span></div>
    <div class="field"><label for="s-host">Databricks workspace URL</label><input id="s-host" value="${escapeHtml(s.databricksHost)}" placeholder="https://dbc-….cloud.databricks.com" /></div>
    <div class="field"><label for="s-profile">Databricks CLI profile</label><select id="s-profile"><option value="">Automatic (by workspace URL)</option>${profiles
      .map((p) => `<option ${p.name === s.databricksProfile ? "selected" : ""} value="${escapeHtml(p.name)}">${escapeHtml(p.name)} · ${escapeHtml(p.host)}</option>`)
      .join("")}</select><span class="hint">Databricks CLI: ${escapeHtml(env.cli || "not found")}</span></div>
    <div class="field"><label for="s-desktop">Claude Desktop config</label><select id="s-desktop"><option value="auto">Automatic</option>${env.desktopVariants
      .map((v) => `<option value="${v.id}" ${s.desktopVariant === v.id ? "selected" : ""}>${escapeHtml(v.label)}${v.exists ? "" : " (not found)"}</option>`)
      .join("")}</select><span class="hint">${escapeHtml(env.desktopConfig)}</span></div>
    <div class="row"><button class="btn primary" data-action="save-settings">Save</button><button class="btn" data-action="login">Sign in to Databricks</button></div>
    <div class="section"><h3>What this app changes</h3>
      <p>Only the <code>mcpServers</code> section of <code>${escapeHtml(env.claudeCodeConfig)}</code> and <code>${escapeHtml(env.desktopConfig)}</code>, plus skill folders in <code>${escapeHtml(env.skillsDir)}</code>. Each config file is backed up to <code>~/.agents-catalog/backups</code> before every change.</p>
      <p>It never writes these files, which hold your Unity Gateway and third-party inference setup:</p>
      <ul class="protected">${env.protectedPaths.map((p) => `<li><code>${escapeHtml(p)}</code></li>`).join("")}</ul>
    </div>
    <p class="muted">Agents Catalog ${escapeHtml(env.version)} · ${escapeHtml(env.platform)}</p>`;
  $("settings").showModal();
}

async function saveSettingsFromForm() {
  try {
    await api.saveSettings({
      catalogUrl: $("s-url").value.trim(),
      databricksHost: $("s-host").value.trim(),
      databricksProfile: $("s-profile").value,
      desktopVariant: $("s-desktop").value,
    });
    state.env = await api.envInfo();
    $("settings").close();
    toast("Settings saved");
    loadCatalog(true);
  } catch (e) {
    toast(e.message, true);
  }
}

async function doLogin() {
  toast("Finish signing in in your browser…");
  try {
    await api.login();
    toast("Signed in");
    loadCatalog(true);
  } catch (e) {
    toast(e.message, true);
  }
}

document.addEventListener("click", (e) => {
  const facet = e.target.closest(".facet");
  if (facet) {
    state[facet.dataset.group] = facet.dataset.value;
    return render();
  }
  const card = e.target.closest(".card");
  if (card) return showDetail(card.dataset.id);
  const close = e.target.closest("[data-close]");
  if (close) return close.closest("dialog").close();
  const link = e.target.closest("a[href^='https://']");
  if (link) {
    e.preventDefault();
    return api.openExternal(link.href);
  }
  const action = e.target.closest("[data-action]")?.dataset.action;
  if (action === "clear-filters") clearFilters();
  else if (action === "install") doInstall();
  else if (action === "uninstall") doUninstall();
  else if (action === "export") api.exportSkill(state.openId).then((p) => p.length && toast(`Saved ${p.join(", ")}`), (err) => toast(err.message, true));
  else if (action === "save-settings") saveSettingsFromForm();
  else if (action === "login") doLogin();
});
$("detail").addEventListener("close", () => (state.openId = null));
$("q").addEventListener("input", (e) => {
  state.query = e.target.value;
  render();
});
$("refresh").addEventListener("click", () => loadCatalog(true));
$("open-settings").addEventListener("click", showSettings);

(async () => {
  state.env = await api.envInfo();
  await loadCatalog(false);
  // First run: nothing configured yet, so ask for the catalog and workspace URLs.
  if (!state.env.settings.catalogUrl || !state.env.settings.databricksHost) {
    showSettings();
    $("settings-body").insertAdjacentHTML(
      "afterbegin",
      `<div class="notice info">Welcome. Paste the <strong>Catalog app URL</strong> and <strong>Databricks workspace URL</strong> from your catalog's “Get the desktop client” page, then save.</div>`,
    );
  }
})();
