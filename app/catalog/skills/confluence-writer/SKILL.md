---
name: confluence-writer
description: Write and update well-structured Confluence pages with the Atlassian MCP. Use when asked to document a decision, write a design doc, a runbook, meeting notes, or publish anything to Confluence.
---

# Confluence writer

Use the Atlassian MCP tools (`getConfluenceSpaces`, `searchConfluenceUsingCql`, `createConfluencePage`, `updateConfluencePage`) to publish pages.

## Workflow

1. Ask for the target space and parent page if the user did not give them. Search first so you do not create a duplicate page.
2. Pick a template from the list below and draft the page in the chat first.
3. Publish only after the user approves the draft.
4. Return the page link.

## Templates

**Decision record**: Context, Decision, Options considered, Consequences, Owner, Date.

**Design doc**: Summary, Goals and non-goals, Background, Proposal, Alternatives, Risks, Rollout, Open questions.

**Runbook**: Purpose, Prerequisites, Steps (numbered, one action each), Verification, Rollback, Escalation contacts.

**Meeting notes**: Attendees, Agenda, Decisions, Action items with owner and due date.

## Style

- Lead with the summary. Keep paragraphs short.
- Use tables for comparisons and numbered lists for procedures.
- When updating a page, preserve existing sections the user did not ask to change.
