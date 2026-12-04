# Changelog

## 0.1.0 — unreleased

First release. RightHTML is forked from [RightMD](https://github.com/yixuanG/RightMD)
0.3.0 and keeps its bridge, installer and harness integrations.

- Live page preview of `.html` / `.htm` files in a sandboxed iframe served from a
  separate, read-only preview origin.
- Click to select an element; the toolbar shows its tag and source lines.
- Edit text in place (double-click or `Enter`): only the element's bytes change;
  entity spellings and untouched children are kept.
- `⌘L` quotes an element (its exact source and line range, plus a CSS selector for
  script-drawn content) or selected text to the agent.
- `html_locate` / `/html-locate` flash an element by line range, selector or text.
- Editable source mode (CodeMirror) that keeps the place when switching.
- Interact mode (`⌘E`) to use the page normally.
- Claude Code mod (`/html`, `/html-locate`, `Ⓗ Selection` chips), MCP server for
  Codex, Antigravity and other harnesses, `npx righthtml install`.
- `scripts/corpus.mjs` checks byte-exact round trips on a folder of real HTML.

### Hardening before release

- Review fixes: mixed line endings, BOM and entity spellings survive edits; undo
  cannot carry one file into another; a force-save no longer hides a newer conflict.
- Only an edit the editor started can be committed; a visual edit being typed
  survives an external change (conflict bar); source edits are saved before the
  preview refreshes.
- Deep pages (thousands of nested elements) no longer overflow; parser-made
  copies and `<template>` content are quote-only.
- Root-relative URLs (`/x.css`, `<base href="/…">`) load in the preview.
- Child frames are selected as a whole in edit mode.
- Preview CSP: `form-action 'none'`, plain `http:` from other hosts blocked;
  the editor confines preview navigation to this machine.
- SVG and MathML text is quote-only.
