# RightHTML mod for Claude Code

The Claude Code integration (CLI and Desktop). Other harnesses use the MCP server
in `adapters/mcp/` instead; see [docs/harnesses.md](../docs/harnesses.md).

Select a passage in the editor, write one instruction, and it lands in the prompt
box as a chip; the passage is attached when the prompt is sent.

The mod speaks English or Chinese: the language picked in the editor's settings,
else the session's locale (`LC_ALL`, `LC_MESSAGES`, `LANG`), else English. The
slash commands' descriptions are registered in that language at session start (the
bridge is asked first) and again when it changes. Its strings are one table, `STRINGS` in `mod/hooks/register.tsx`. What goes to the
model (the `<selection_quote>` block, tool results) is English either way.

| Part | What it does |
|---|---|
| Local server | Starts `server/index.mjs` at session start (listens on 127.0.0.1:4527 only); the workspace root is the session's working directory |
| Quote delivery | Reads the quote queue every 600ms. If the prompt box accepts it, a chip `Ⓗ Selection 1` (`Ⓗ 网页选区 1` in Chinese; the lowest number not already in the box) and the instruction are written in; if the desktop box refuses, the quote rides along with your next message as context |
| Chips | Painted as a pill; a key that cuts into one deletes the whole chip. A chip is known by its number: `Ⓗ Selection 2` and `Ⓗ 网页选区 2` are the same chip in either language, and a bare label (as earlier builds and 0.2 wrote the first chip) is chip 1. See "Chip rules" below |
| Band above the prompt | Lists the chips in the box. In the terminal, one line each: file, lines, passage, "⌖ Locate", ✕. On Desktop, hovering a chip opens a card with the file name, the passage, "⌖ Locate" (scroll the editor to the passage and flash it) and "✕ Remove" (drop the quote) |
| Default Markdown editor on Desktop | On Claude Desktop the editor is the right-hand pane's Markdown editor, shown in the app's built-in browser: a click on a `.md` link in a reply, `/md`, and Claude showing a `.md` file in the file pane all open it there (at the linked line). Other file links in those replies still open in the app's file pane, and so does a `.md` file while the editor cannot be reached |
| Right-pane preview (`md-editor`) | Optional: starts `md-editor` in Claude Desktop's right Preview pane from a launch configuration, attaches to the 4527 bridge and completes local session auth |
| Status pane | `/md --status` opens it: bridge status, current file, recent quotes. Where there is no built-in browser (the terminal), `/md` opens it with a link to the editor |
| File links in chat | After a `Write` or `Edit` on a Markdown/text file, the tool row gets "Open in the Markdown editor on the right" |
| `/md <path>` or `/md --new <path>` | Open an existing file, or create one, in the editor in the right-hand pane |
| `/md-locate <text>` | Scroll and flash that passage in the current file |
| `/md-locate <file>:12-14` or `/md-locate <file> <text>` | Switch to that file and highlight. Quote paths with spaces: `/md-locate "design notes.md":12-14` |
| `html_locate` tool | Lets Claude point at a change after editing a file |
| `html_status` tool | Mod build, where the server starts from, parked quotes, delivery reports |
| Tab strip | Saves the current file before switching. A save conflict keeps your edits and blocks the switch |

## Quote format

The prompt box gets a chip and the instruction:

```
Ⓗ Selection 1 your instruction
```

The quote is kept in session state (`staged`) and attached as context by the
mod's `prompt.submit` hook when a prompt still containing the chip is
sent (a deleted chip drops it; a quote older than 24 hours is dropped too).
"Send now" submits the whole `<selection_quote>` block directly, because a
mod's own `$.prompt.submit` does not pass through its own `prompt.submit` hook:

```
<selection_quote source="docs/plan.md" heading="## Approach" lines="12-14">
the selected text
</selection_quote>
```

## Chip rules

One tokenizer (`chipTokens` in `mod/hooks/register.tsx`) reads the chips of a
draft for painting, numbering, removal and the submit alike:

- A chip is a label (`Ⓗ Selection` or `Ⓗ 网页选区`), then optionally one space
  and a number (`1`, `2`, … with no leading zero).
- The number must not run on into a digit or an ASCII letter: `Ⓗ Selection 1a`
  is no chip at all. A label followed directly by an ASCII letter or digit is no
  chip either (`Ⓗ Selections`, `Ⓗ Selection9`). Chinese text may follow a chip
  directly.
- A label with no number is chip 1, unless a space and a digit follow it
  (`Ⓗ Selection 0` is no chip).
- A chip is known by its number. A staged quote is kept under its number, so a
  new chip 1 replaces whatever was staged as 1 in either language, and at submit a
  number with no live quote behind it attaches nothing (the text goes as typed).
  The `ref` of an attached quote names the chip as the draft spells it.
- ✕ removes the exact span of that chip's token.

## Editor actions

| Action | Shortcut |
|---|---|
| Quote the selection | ⌘L, or "AI edit" on the selection toolbar |
| Insert into chat / send directly | ↵ inserts, ⌘↵ sends, ⇧↵ newline, Esc closes |
| Search, switch, create files | Click the file name, or ⌘P |
| Save | ⌘S (autosave every 1.2s) |
| Outline | "Outline" in the toolbar, then click a heading. Slides in from the left on a narrow pane |

## Mermaid

Write the diagram in a Markdown code block tagged `mermaid`. The editor shows a
preview under the source and redraws as you type. "Diagram only" hides the source,
"Edit source" brings it back. Saving keeps the original Mermaid block.

````markdown
```mermaid
flowchart LR
  A[Open file] --> B[Edit] --> C[Quote to chat]
```
````

## Security

- Binds 127.0.0.1 only and checks the Host header (DNS-rebinding guard).
- API calls and the change stream need this server's session token. Writes also
  need the `x-righthtml: 1` header.
- Only `.md` / `.markdown` / `.mdx` / `.txt`. Symlinks are checked against their
  real target. Image responses are CSP-sandboxed.
- Saves compare hashes: if the file changed on disk, the save is refused and the
  editor shows a conflict bar with a diff.

## Development

```bash
npm run build
npm run install-mod        # installs the plugin at user scope and writes the server config
npm test                   # server + preserve tests
claude plugin test mod     # mod hook tests
```

`install-mod` installs the plugin for every session at user scope, from this checkout
as a local marketplace, and writes `~/.righthtml/config.json` (absolute
paths to `server` and `node`). Claude Code runs the plugin from a copy it makes at
install time, so after editing `mod/` run `install-mod` again, then `/reload-plugins`
in an open session. `install-mod -- --session <id>` copies `mod/` into one session's
dev-mods folder instead; changes saved there during a turn load when the turn ends.

The mod finds the server without the config when it runs from the checkout (for
example `claude --plugin-dir mod`), and finds a Node 22.12+ on PATH, under nvm, Volta
or Homebrew when none is configured.

The Desktop right-pane preview needs a launch configuration. Copy
`.claude/launch.example.json` to `.claude/launch.json` in the checkout root;
`runtimeArgs` are relative to that root, and `runtimeExecutable` must be a
`node` that resolves from the app's environment (use the absolute path when your
`node` comes from a version manager). The `md-editor-test` profile in the
example uses `/tmp/righthtml-test` as its workspace.

If the checkout is somewhere else, point the mod at it directly:

```
RIGHTHTML_SERVER=/path/to/repo/server/index.mjs
RIGHTHTML_NODE=/path/to/node
```
