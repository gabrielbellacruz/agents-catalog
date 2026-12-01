# Deploying the catalog app

The catalog app is a Databricks App written in Node.js with no npm dependencies. `scripts/deploy.mjs` creates or updates everything it needs. Run the script again whenever you pull a new version.

## Prerequisites

- Node.js 18 or later, and the Databricks CLI, signed in with `databricks auth login --host <workspace-url> --profile <name>`.
- Permission to create Databricks Apps in the workspace.
- `USE CATALOG` and `CREATE SCHEMA` on the catalog you choose, or an existing schema that you own.

## Deploy

```bash
node scripts/deploy.mjs --profile <cli-profile> --catalog <catalog> [options]
```

| Option | Default | Purpose |
| --- | --- | --- |
| `--profile` | `DATABRICKS_CONFIG_PROFILE` | Databricks CLI profile of the target workspace |
| `--catalog` | required | Catalog that holds the app's schema |
| `--schema` | `agents_catalog` | Schema for the `releases` and `config` volumes |
| `--app-name` | `agents-catalog` | App name, which becomes part of the app URL |
| `--skill-schemas` | none | Comma-separated `catalog.schema` list to scan for Unity Catalog skills on the web page |
| `--github-repo` | none | `owner/repo` linked from the download page |
| `--installers` | none | Folder whose `.dmg` and `.exe` files are uploaded to the releases volume |
| `--write-client-defaults` | off | Writes this deployment's URLs into `client/src/defaults.json` for branded client builds |

The script is idempotent. On each run it:

1. Creates `<catalog>.<schema>` and its `releases` and `config` volumes if they are missing.
2. Creates or updates `catalog-settings.json` in the `config` volume, keeping any `hide` and `items` entries you added.
3. Creates the app if needed, and attaches both volumes as app resources named `releases-volume` and `config-volume`. `app/app.yaml` reads them through `valueFrom`, so the app source contains no workspace-specific values.
4. Grants the app's service principal `USE CATALOG`, `USE SCHEMA` and `READ VOLUME` on what it reads.
5. Uploads `app/` to `/Workspace/Users/<you>/apps/<app-name>` and deploys it.

## Give users access

Grant users or groups `CAN_USE` on the app, from the app's **Permissions** page or with `databricks apps set-permissions`. Users sign in with their own Databricks identity.

## What users see, and why

The catalog combines what the app can see with what each user can see.

- **The web page** lists system.ai MCP services and curated items, plus Unity Catalog skills the app's service principal can read.
- **The desktop client** adds every Unity Catalog skill and MCP service the signed-in user can read. It queries the workspace directly with the user's own login.

To list skills on the web page, pass `--skill-schemas` so the service principal gets `USE CATALOG` and `USE SCHEMA` on those schemas. It also needs read access to the skills themselves. Grant that from Catalog Explorer, on the schema or on each skill, to the service principal shown on the app's page.

The Databricks-managed MCP servers, Databricks SQL and Unity Catalog functions, are a workspace preview. The app hides them automatically when the preview is off.

## Update

Pull the new version and run the same deploy command again.

## Remove

```bash
databricks apps delete <app-name> --profile <cli-profile>
databricks schemas delete <catalog>.<schema> --force --profile <cli-profile>   # deletes both volumes and their files
```

## Troubleshooting

| Symptom | Check |
| --- | --- |
| The page stays on "Loading catalog…" | Open `<app-url>/api/health`. It shows the resolved volume paths and the workspace. |
| No client downloads are listed | Upload installers with `--installers`, or copy files into `/Volumes/<catalog>/<schema>/releases`. |
| A warning about catalog settings | `catalog-settings.json` in the `config` volume must be valid JSON. |
| Users get a login page in the desktop client | They need `CAN_USE` on the app, and a working `databricks auth login` for the workspace. |
