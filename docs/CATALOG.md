# Customizing the catalog

The catalog has three layers, in order of precedence:

1. `catalog-settings.json` in the app's `config` volume. Edit it any time, and the app picks it up within 5 minutes, with no redeploy.
2. Live items from Unity Catalog: system.ai MCP services, other MCP services, and skills.
3. The curated catalog in `app/catalog/catalog.json`, shipped with the app.

## catalog-settings.json

The file lives at `/Volumes/<catalog>/<schema>/config/catalog-settings.json`. See [catalog-settings.example.json](catalog-settings.example.json) for an example. Edit it in Catalog Explorer, or use the CLI:

```bash
databricks fs cp dbfs:/Volumes/<catalog>/<schema>/config/catalog-settings.json ./catalog-settings.json --profile <p>
# edit, then upload it again
databricks fs cp ./catalog-settings.json dbfs:/Volumes/<catalog>/<schema>/config/catalog-settings.json --overwrite --profile <p>
```

| Key | Meaning |
| --- | --- |
| `settings.skillSchemas` | `catalog.schema` list to scan for skills. If empty, the app scans every schema it can read. |
| `settings.githubRepo` | `owner/repo` linked from the download page |
| `hide` | Item ids to remove from the catalog, for example `"open.notion"` or `"system-ai.gmail"` |
| `items` | Items to add. An item with an existing id replaces it. |

Add your organization's internal MCP servers through `items`. That way you don't need to fork the code.

## Item format

Every item has these fields:

| Field | Meaning |
| --- | --- |
| `id` | Unique id. Use a prefix such as `org.` for your own items. |
| `kind` | `mcp`, `plugin` or `skill` |
| `name` | Key written into the Claude config files, in lowercase |
| `title`, `publisher`, `category`, `description`, `tags`, `homepage` | Display fields |
| `source` | `open` or `curated` for your own items |
| `verified` | Shows the Verified badge |

### MCP servers

A remote server that signs in with OAuth:

```json
{
  "id": "org.wiki", "kind": "mcp", "name": "wiki", "title": "Company Wiki", "publisher": "IT",
  "category": "Knowledge", "source": "open", "description": "Search the company wiki.",
  "mcp": { "transport": "http", "url": "https://wiki.example.com/mcp", "auth": "oauth" }
}
```

A remote server with a token the user provides at install time:

```json
"mcp": {
  "transport": "http", "url": "https://api.example.com/mcp", "auth": "header",
  "headers": { "Authorization": "Bearer ${input:API_TOKEN}" },
  "inputs": [{ "key": "API_TOKEN", "label": "API token", "secret": true, "required": true }]
}
```

A local server:

```json
"mcp": {
  "transport": "stdio", "command": "npx", "args": ["-y", "@example/mcp", "--region", "${input:REGION}"],
  "env": { "EXAMPLE_PROFILE": "${input:PROFILE}" },
  "inputs": [
    { "key": "REGION", "label": "Region", "default": "us-east-1" },
    { "key": "PROFILE", "label": "Profile", "required": true }
  ]
}
```

These `mcp` fields are optional:

| Field | Meaning |
| --- | --- |
| `auth` | `oauth`, `none`, `header`, `databricks` (the user's Databricks CLI login) or `databricks-oauth` (AI Gateway MCP services) |
| `inputs[].default` | Used when the user leaves the field blank |
| `inputs[].hint` | Help text under the field |
| `desktopUrl` | A different URL for Claude Desktop's `mcp-remote` wrapper |
| `desktopAuth` | `{ "type": "claude-code-oauth", "match": "<url fragment>" }`. Claude Desktop then reuses the sign-in that Claude Code holds for servers whose OAuth only admits approved clients, such as Figma. |

Remote servers are written as `http` entries for Claude Code. For Claude Desktop they are wrapped with `npx -y mcp-remote`, except for the Databricks and `desktopAuth` modes, which use the bundled bridge.

### Plugins

A plugin bundles references to other items with inline skills:

```json
{
  "id": "org.oncall", "kind": "plugin", "name": "oncall", "title": "On-call kit", "publisher": "SRE",
  "category": "Observability", "source": "curated", "description": "Dynatrace plus our runbook skill.",
  "plugin": { "components": [
    { "ref": "open.dynatrace" },
    { "kind": "skill", "name": "oncall-runbook", "files": { "SKILL.md": "---\nname: oncall-runbook\ndescription: ...\n---\n..." } }
  ] }
}
```

In `app/catalog/catalog.json`, inline skills can use `"path": "skills/<name>"`, pointing at a folder in `app/catalog/skills/`.

### Skills

Publish skills to Unity Catalog, and they appear automatically for users who can read them. A schema that holds two or more skills is also offered as a plugin that installs all of them.
