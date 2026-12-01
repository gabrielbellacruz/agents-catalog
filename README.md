# Agents Catalog

A connector marketplace for Claude on Databricks, in the spirit of Anthropic's connectors directory.

- **Catalog app.** A Databricks App that lists MCP servers, plugins and skills, as a web page and a JSON API.
- **Desktop client.** An Electron app for macOS and Windows that installs catalog items into Claude Code and Claude Desktop in one click.

The catalog combines four sources:

| Source | Examples | How it gets there |
| --- | --- | --- |
| Databricks system.ai MCP services | Atlassian, GitHub, Slack, Google, Microsoft 365, Genie One, DBSQL | Discovered live from Unity Catalog |
| Unity Catalog skills | Any `SKILL` securable your users can read | Discovered live, using each user's own permissions |
| Open MCP servers | Figma, Atlassian Rovo, AWS, Dynatrace, Microsoft Learn, Azure, Notion, Linear, Sentry, GitHub, Context7, Playwright and more | Curated in [`app/catalog/catalog.json`](app/catalog/catalog.json) |
| Curated plugins | Atlassian Workflows, Figma Design to Code, Databricks Data Analyst | Curated bundles of MCP servers and skills |

## Quickstart

You need Node.js 18 or later, and the [Databricks CLI](https://docs.databricks.com/dev-tools/cli/install.html) signed in to your workspace with `databricks auth login`. You also need permission to create apps and a Unity Catalog catalog where you can create a schema.

```bash
git clone <this repository> agents-catalog && cd agents-catalog
node scripts/deploy.mjs --profile <cli-profile> --catalog <catalog>
```

The script prints the catalog URL and the workspace URL. It is safe to re-run, and it does the following:

1. Creates the schema `<catalog>.agents_catalog` with two volumes: `releases` for client downloads and `config` for catalog settings.
2. Creates the app, attaches both volumes as app resources, and grants the app's service principal read access.
3. Uploads the app source and deploys it.

Then give the desktop client to your users. Download the installers from this repository's Releases page, or build your own, and upload them so the catalog's download page offers them:

```bash
cd client && npm install && npm run dist:mac      # or dist:win, on Windows
cd .. && node scripts/deploy.mjs --profile <cli-profile> --catalog <catalog> --installers client/dist
```

Users open the catalog, choose **Get the desktop client**, and paste the two URLs it shows into the client's Settings on first launch.

## Documentation

- [Deploying the catalog app](docs/DEPLOY.md): every deploy option, permissions, skills, updates and removal.
- [Customizing the catalog](docs/CATALOG.md): adding, replacing and hiding items without a redeploy, and the item format.
- [The desktop client](docs/CLIENT.md): what it changes on a machine, authentication, Figma, branded builds and releases.

## What the client never touches

The client edits only the `mcpServers` section of `~/.claude.json` and `claude_desktop_config.json`, backing each up first. It also writes skill folders in `~/.claude/skills` for Claude Code, and registers skills in Claude Desktop as Cowork plugins through Claude's own CLI. It refuses to write Claude Code settings, Unity Gateway CLI files, Claude Desktop's third-party inference configuration, or Databricks credentials. See [docs/CLIENT.md](docs/CLIENT.md) for the full list.

## Develop

```bash
npm test                         # sync shared code, then run the app and client tests
cd client && npm install && npm start
```

App icons are generated from one SVG design by `scripts/make-icons.mjs`, which needs `rsvg-convert`, plus `iconutil` on macOS. The outputs in `client/build/` are committed, so builds don't need those tools.

Code in `shared/` is used by both the app and the client. `scripts/sync-shared.mjs` copies it into `app/` and `client/`, so edit it in `shared/` and run `npm run sync`.

```
app/        Databricks App (Node, no npm dependencies): server/, public/ web UI, catalog/ curated items
client/     Electron client: src/lib installer and guards, src/renderer UI, bridge/ stdio MCP bridge, test/
shared/     Code shared by app and client
scripts/    deploy.mjs, configure-client.mjs, sync-shared.mjs, make-icons.mjs
docs/       Guides and an example catalog-settings.json
```

## License

MIT. See [LICENSE](LICENSE).
