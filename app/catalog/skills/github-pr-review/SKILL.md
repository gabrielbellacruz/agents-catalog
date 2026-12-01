---
name: github-pr-review
description: Review GitHub pull requests thoroughly with the GitHub MCP. Use when asked to review a PR, check a diff, or leave review comments on GitHub.
---

# GitHub PR review

## Workflow

1. Fetch the pull request, its description, linked issues, and the full diff.
2. Understand the intent before judging the code. Restate it in one sentence.
3. Review in this order:
   - Correctness: logic errors, edge cases, error handling, concurrency.
   - Security: injection, secrets in code, authorization checks, unsafe deserialization.
   - Tests: are the changed paths covered, and do the tests assert behavior?
   - Maintainability: naming, duplication, dead code, unclear abstractions.
4. Rank findings by severity: blocking, should-fix, nit.

## Output

For each finding, give the file and line, what is wrong, a concrete failure scenario, and a suggested fix.
Finish with an overall verdict: approve, approve with nits, or request changes.

## Rules

- Draft the review in the chat first. Post comments to GitHub only after the user approves.
- Do not flag style issues a formatter or linter would catch, unless the project has no such tooling.
