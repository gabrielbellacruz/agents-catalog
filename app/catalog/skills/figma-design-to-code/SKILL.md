---
name: figma-design-to-code
description: Turn a Figma frame or component into production code that reuses the project's existing components and design tokens. Use when the user shares a figma.com link and asks to build, implement, or update UI from it.
---

# Figma design to code

Use the Figma MCP tools (`get_design_context`, `get_screenshot`, `get_variable_defs`, `get_code_connect_map`).

## Workflow

1. Parse the URL. `figma.com/design/:fileKey/:name?node-id=1-2` means fileKey `:fileKey` and nodeId `1:2`.
2. Call `get_screenshot` to see the target and `get_design_context` for structure.
3. Call `get_variable_defs` and map Figma variables to the project's tokens. Never hardcode a color or spacing value that already exists as a token.
4. Check `get_code_connect_map` and the codebase for existing components before writing a new one.
5. Implement the smallest set of new components. Match the project's framework, styling approach, and file layout.
6. Compare your result against the screenshot and fix visible differences.

## Rules

- Treat the generated design context as a reference, not as final code.
- Keep accessibility: semantic elements, labels, focus states, and sufficient contrast.
- Report anything in the design you could not match, and why.
