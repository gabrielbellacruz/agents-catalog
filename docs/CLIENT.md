# The desktop client

The client runs on macOS (Apple silicon and Intel) and Windows (x64). It browses the catalog and installs items into Claude Code and Claude Desktop.

## First launch

Users need the [Databricks CLI](https://docs.databricks.com/dev-tools/cli/install.html), signed in once with `databricks auth login --host <workspace-url>`. On first launch the client opens Settings and asks for two values, both shown on the catalog's **Get the desktop client** page:

- **Catalog app URL**, for example `https://agents-catalog-1234567890.aws.databricksapps.com`
- **Databricks workspace URL**, for example `https://my-workspace.cloud.databricks.com`

The client picks the CLI profile that matches the workspace URL. To choose another, use Settings.

## What it changes on a machine

| Location | What the client does |
| --- | --- |
| `~/.claude.json` | Adds and removes entries in `mcpServers` only (Claude Code, user scope) |
| `claude_desktop_config.json` | Adds and removes entries in `mcpServers` only. It uses the `Claude-3p` folder when Claude Desktop runs on third-party inference, otherwise the `Claude` folder. On macOS these are in `~/Library/Application Support/`, on Windows in `%APPDATA%`. |
| `~/.claude/skills/<name>/` | Writes skill folders for Claude Code |
| Claude Desktop Cowork profile | Registers one plugin per installed item that has skills, from a local marketplace named `agents-catalog` in `~/.agents-catalog/cowork-marketplace`. It uses Claude's own `claude plugin … --cowork` commands, and leaves other marketplaces and plugins alone. |
| `~/.agents-catalog/` | Its own settings, install records, backups and the bridge script |

It refuses to write these files:

- `~/.claude/settings.json`, `~/.claude/settings.local.json` and `~/.claude/ucode-settings.json`, which hold Claude Code settings and the Unity Gateway CLI setup.
- `~/.claude/.credentials.json` and `~/.databrickscfg`, which hold credentials.
- Claude Desktop's `config.json` and `configLibrary/`, which hold the third-party inference configuration.

Every config change follows these rules:

- A timestamped backup goes to `~/.agents-catalog/backups/` first.
- The write is atomic, and it is checked so that nothing outside `mcpServers` changes.
- If another program changes the file during the write, the client starts over.
- An existing entry with the same name is never replaced unless the user ticks **Replace**. A replaced entry is restored on uninstall.
- Uninstall removes only what the client added. Entries the user edited afterwards stay in place, and a server shared by two installed plugins stays until both are removed.

Restart Claude Desktop after installing. Claude Code picks up new servers in new sessions.

### Skills in Claude Desktop

Claude Desktop does not read `~/.claude/skills`. It loads skills from plugins in its Cowork profile, under `local-agent-mode-sessions/<account>/<org>` in the Claude Desktop folder. When you install an item with skills into Claude Desktop, the client does the following:

1. It writes the skills as a plugin into its local marketplace.
2. It registers that marketplace in the most recently used Cowork profile.
3. It installs the plugin with `claude plugin install <item>@agents-catalog --cowork`.

This needs the Claude Code CLI (`claude`) on the machine, and Claude Desktop must have started a Cowork session once. The registry files are backed up to `~/.agents-catalog/backups/cowork/` before each change. Start a new session in Claude Desktop to see the skills. Uninstall removes the plugin, and removes the marketplace once it is empty.

Bridge entries launch the client's own binary. Move the app to Applications before installing, rather than running it from the disk image.

## Authentication

The client never stores tokens.

- **Catalog app and Unity Catalog.** The client asks the Databricks CLI for a token with `databricks auth token` each time it needs one.
- **Databricks MCP servers in Claude Code.** system.ai services use Claude Code's own OAuth with Databricks, the same format the Unity Gateway CLI writes.
- **Databricks MCP servers in Claude Desktop.** The entry runs the bundled `agents-mcp-bridge`. This stdio MCP server forwards requests to Databricks and signs them with a fresh CLI token. It runs on the client's own Electron binary, so Node.js is not required.
- **Figma in Claude Desktop.** Figma's OAuth only admits approved clients. The bridge therefore reuses the Figma token that Claude Code stored, from the macOS Keychain or `~/.claude/.credentials.json`. It never refreshes that token, so Claude Code's copy stays valid. Users sign in to Figma in Claude Code (`/mcp`) first.
- **Other servers** use their own OAuth in the browser, or a token the user types at install time. That token is stored in the MCP entry of the config file.

The bridge also has a `--headers-helper <command>` mode for servers that need custom headers. The command must print a JSON object of headers, the same contract as Claude Code's `headersHelper`.

## Branded builds

Bake your catalog into the installers so users skip the first-run setup:

```bash
node scripts/deploy.mjs --profile <p> --catalog <c> --write-client-defaults
cd client && npm install
npm run dist:mac        # on macOS: .dmg and .zip for Apple silicon and Intel
npm run dist:win        # on Windows, or on macOS: NSIS installer and .zip
cd .. && node scripts/deploy.mjs --profile <p> --catalog <c> --installers client/dist
```

You can also run `node scripts/configure-client.mjs --catalog-url <url> --host <workspace-url>` directly. Run it with no flags to clear the defaults before building generic installers.

The builds are not code-signed. On macOS, right-click the app and choose **Open** the first time. On Windows, choose **More info**, then **Run anyway**. To sign, set the standard electron-builder variables: `CSC_LINK` and `CSC_KEY_PASSWORD`, plus Apple notarization credentials.

## Releases

Pushing a tag such as `v1.2.3` runs `.github/workflows/build.yml`. It tests, builds generic installers on macOS and Windows, and attaches them to the GitHub release.

## Self-test

```bash
cd client
AGENTS_TEST_HOME=/tmp/agents AGENTS_SCREENSHOT=/tmp/agents/shot.png npx electron . --self-test
```

`AGENTS_TEST_HOME` points the client at a sandbox home folder, so the self-test changes nothing on the machine. Add `AGENTS_SELFTEST_INSTALL=<item id>` to test an install, and `AGENTS_CATALOG_URL` and `AGENTS_DATABRICKS_HOST` to target a catalog without saving settings.
