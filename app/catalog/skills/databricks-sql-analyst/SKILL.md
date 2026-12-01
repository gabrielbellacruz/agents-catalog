---
name: databricks-sql-analyst
description: Answer data questions on Databricks with the system.ai DBSQL and Genie One MCP services. Use when asked to explore Unity Catalog tables, write or run SQL, or analyze data on Databricks.
---

# Databricks SQL analyst

Use the Databricks system.ai MCP services: Genie One for natural-language questions and table discovery, and DBSQL to run SQL.

## Workflow

1. If the user does not know which tables to use, ask Genie One first to find candidate tables.
2. Inspect the schema before writing SQL. Never guess column names.
3. Write the query. Always add a `LIMIT` while exploring.
4. Run it with DBSQL, then check the result for obvious problems: nulls, duplicate keys, or unexpected row counts.
5. Answer the question in plain language, then show the SQL you ran.

## Rules

- Use fully qualified names: `catalog.schema.table`. Backtick-quote names with special characters.
- Prefer aggregates over raw row dumps. Large results are slow and expensive.
- Never run DDL or DML (`CREATE`, `INSERT`, `UPDATE`, `DELETE`, `DROP`, `GRANT`) unless the user explicitly asks for that statement.
- Say which numbers are exact and which are estimates.
