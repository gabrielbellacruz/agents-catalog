---
name: jira-triage
description: Triage Jira issues with the Atlassian MCP. Use when asked to triage a backlog, groom a sprint, find duplicates, set priority, or summarize what needs attention in a Jira project.
---

# Jira triage

Use the Atlassian MCP tools (`searchJiraIssuesUsingJql`, `getJiraIssue`, `editJiraIssue`, `addCommentToJiraIssue`) to triage issues.

## Workflow

1. Confirm the project key and the scope: new issues, unassigned issues, or a specific sprint.
2. Pull candidates with JQL. Start narrow, for example:
   `project = KEY AND status = "To Do" AND created >= -14d ORDER BY created DESC`
3. For each issue, read the description and comments before judging it.
4. Classify each issue as one of: bug, feature, task, question, duplicate, or needs-info.
5. Look for duplicates with a text search on the key terms before marking anything as a duplicate.
6. Propose priority with a one-line reason tied to user impact and urgency.

## Output

Present a table with key, summary, classification, proposed priority, and the reason.
List the issues that need more information separately, with the exact question to ask.

## Rules

- Never transition, reassign, or edit an issue until the user approves the proposed changes.
- When the user approves, apply the changes one issue at a time and report each result.
- Quote issue keys exactly. Never invent keys or field values.
