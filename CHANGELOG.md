# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Changed

- The demo is a video now: `npm run demo` (`demo/`, a Remotion project outside the
  npm package) records the real editor beside a generic chat, frame-stepped at 60 fps,
  adds camera push-ins, a pointer and keycaps, and writes `site/assets/demo.{en,zh}.mp4`
  and their posters for the landing page, and `docs/demo.gif` for the README. The
  Chinese cut has its own Chinese document. It replaces `scripts/record-demo.mjs`.
- The landing page plays the video; its GIF fallback and placeholder still are gone.

## [0.3.0] - 2026-11-29

Renamed MarkItRight to **RightMD** (直改). The package, command, Claude plugin and
marketplace, MCP server key and runtime folder are now `rightmd`, environment
variables `RIGHTMD_*`, and the HTTP headers `x-rightmd` and `x-rightmd-token`.
Running the installer on a machine with MarkItRight or EditInClaude leaves one
RightMD install:

- The RightMD Claude plugin is installed first; only once that succeeded are the
  `markitright` and `edit-in-claude` plugins and marketplaces uninstalled and their
  session copies removed. A failed install leaves the earlier one in place.
- Codex: one MCP table is kept, `[mcp_servers.rightmd]` if there is one, else the
  newest earlier name's, renamed to `rightmd`. The installer sets only its `command`
  and `args`; everything else in it (comments, `env`, timeouts, subtables such as
  `.env`) stays as written, and in an entry carried from an earlier name the env
  variable names `MARKITRIGHT_*` and `EDIT_IN_CLAUDE_*` become `RIGHTMD_*`. The other
  names' tables go. Antigravity entries are handled the same way. This also means
  a re-install over a RightMD entry no longer drops its `env`. Uninstall removes all
  three names.
- `~/.markitright/config.json` (or, failing that, EditInClaude's) is carried over to
  `~/.rightmd/` when that has none yet. A runtime folder that is `~/.rightmd` under
  another name (a link either way) is left as it is. An old token file is removed
  once its bridge is stopped or nothing listens on its port; while something else
  still holds the port, the token stays and the installer says so. An old runtime
  folder goes when nothing unrelated is left in it.
- A bridge still running under an earlier name is stopped, by the installer or by
  the new bridge and MCP adapter when they find it holding the port. Only a bridge
  that accepts the token from its own runtime folder is stopped, and only when the
  system reports that process, owned by the same user, listening on 127.0.0.1 at that
  port, and it has the same start time just before the signal.
- Claude Code: quote chips waiting in the prompt box under MarkItRight or
  EditInClaude are taken over by the new plugin, so a draft kept across the upgrade
  still sends its selections.

`MARKITRIGHT_*` and `EDIT_IN_CLAUDE_*` variables remain fallbacks, in that order,
after `RIGHTMD_*`. Saved browser preferences keep their storage key.

### Added

- One-command install: `npx rightmd install`, or `npm install -g rightmd` then
  `rightmd install`; `rightmd uninstall` takes the same flags. Run from npm's cache
  (npx), the installer first copies the package to `~/.rightmd/app/<version>/` and
  registers every harness from there, so the paths in the hosts' configs survive
  npm cleaning its cache. A complete version folder is reused, never rewritten; an
  install removes no earlier version and leaves anything else in `~/.rightmd/app`
  alone; uninstall removes the copies once no host names them. A node that itself sits in npm's cache is not registered: the first
  Node.js 22.12 or later on `PATH` outside it is, and with none the install stops
  before changing anything. A global install or a checkout registers its own folder,
  as before.
- The Claude Code plugin speaks English or Chinese: the language picked in the
  editor's settings, else the session's locale, else English, and the slash
  commands' descriptions follow it. New chips read `Ⓣ Selection 1`, `Ⓣ Selection 2`…
  (`Ⓣ 文字选区 1`… in Chinese). A chip is known by its number, so both spellings of
  a number are the same chip, and a bare label from an earlier draft (or from 0.2)
  is chip 1. The editor page tells the bridge its language through `POST /api/lang`,
  and `/api/state` reports it.
- Text size and page width settings for both the editor and the Markdown source view.

### Changed

- The band above the prompt shows each selection as its mark and number (`Ⓣ 2`); the prompt box keeps the full label.
- Claude Code: a new quote chip starts a line of its own when the prompt box already holds text before the cursor, and the line above it keeps no trailing space. The line break matches the draft's own (`\r\n` in a CRLF draft). Removing a chip that stood alone on its line takes the line with it.
- Claude Desktop: the quote card no longer keeps four empty rows above the chips. It is drawn only while a chip or the card is under the pointer, with the file name, a two-line excerpt, and locate and remove at the bottom right.

### Fixed

- Claude Code: a new quote chip takes the lowest number not used in the prompt box.
  A chip deleted from the draft by hand used to keep its number (remove 1, add one,
  and it became 2); a reused number now carries the new passage, never the old one,
  whatever language either was made in. A chip number with no passage behind it
  attaches nothing (it used to borrow chip 1's), and removing chip 1 no longer cuts
  into a `… 2` standing before it.
- Installing the Claude plugin from a different folder than last time (a newer copy,
  a moved checkout) no longer fails on the marketplace already registered under the
  same name. If the new install fails after the earlier registration was taken out,
  the earlier one and `~/.rightmd/config.json` are put back, or the installer says
  what is left and the command that fixes it.
- The "Editor link expired" page follows the browser's language.
- The published package carries the built editor and leaves out the demo GIF, docs
  and the smoke and demo-recording scripts.
- `scripts/record-demo.mjs` runs again: it waits on state and selectors, not
  interface text, plays the chat's poll so quotes are queued, and takes `--lang` and
  `--out`. `docs/demo.gif` is re-recorded under the new name.
- `SECURITY.md` describes the one-time "Open in Chrome" ticket in the address bar
  and the conditions under which a bridge of an earlier name is stopped.
- Antigravity install and uninstall preserve line endings and spacing in unrelated JSON entries.
- Both block controls stay clickable at narrow page widths.
- A quote ending partway through a fenced code block reports the last selected line.
- Codex install, uninstall and dry-run report the line of an invalid TOML value or duplicate definition before editing any config.
- Codex installation and removal preserve the config when TOML strings, arrays, inline tables or headers are incomplete.
- A file that is not UTF-8 opens read-only. Saving one used to replace its non-UTF-8 bytes.
- A selection reference is never issued twice, however many others come between.
- A file put back to an earlier saved state by another program now refreshes the open editor.
- After the connection to the bridge drops and returns, the editor picks up changes made on disk meanwhile.
- The 51st selection waiting for the chat is refused with a message, in place of silently dropping the oldest.
- The MCP server answers JSON-RPC batches under the 2025-03-26 and 2024-11-05 revisions.
- A selection ending with a code block reports its closing fence line.
- A file at the 8 MiB limit can be saved.
- An install over several harnesses checks every config first and changes nothing if one cannot be read; `--dry-run` reports the same problems.
- The Antigravity config keeps its own indentation, and uninstalling removes the table the install added.
- In full page width the block handle stays on screen; the editor starts when browser storage is blocked.

## [0.2.0] - 2026-11-29

Renamed EditInClaude to **MarkItRight**. The installers replace legacy harness
registrations and remove the old runtime directory when it contains only product
files. Browser preferences migrate on first load, and legacy environment variable
names remain silent fallbacks for this release.

### Added

- Works in any MCP harness, not only Claude Code: a dependency-free stdio MCP server
  (`md_open`, `md_locate`, `md_status`, `md_selection`) that starts the bridge on
  first use, and one installer for Claude Code, Codex and Antigravity
  (`npm run install-harness`).
- Outside Claude Code, ⌘L copies a short reference (`‹docs/plan.md:12-14›`) and the
  instruction to the clipboard; the agent reads the passage with `md_selection`.
- Color schemes: Neutral, Claude and Codex, each light and dark. "Auto" follows the
  app the editor sits in. Settings also hold appearance and interface language
  (English or Chinese).
- A `markitright` command (`start`, `mcp`, `install`), and a package with no runtime
  dependencies.

### Changed

- In Claude Code a quote is a chip in the prompt box (`Ⓣ 文字选区`) instead of a pasted
  `<selection_quote>` block: drawn as a pill, deleted as one unit. A row above the
  prompt lists the chips; on the desktop a card opens over a chip with the file, the
  passage, a locate button and a remove button. The passage is attached as context
  when the prompt is sent.
- Headings use the system sans font instead of a serif stack.
- Theme changes (including the system switching light/dark) redraw code blocks
  and Mermaid diagrams in place instead of reloading the page.
- Interface polish: larger hit targets, consistent focus rings, narrow-pane layout,
  shorter wording.

### Fixed

- "Send now" attaches the selected passage to that message: it submits the
  whole quote again, since a mod's own submissions skip its prompt.submit hook.
- A staged quote older than 24 hours is no longer attached.
- `POST /api/root` with an empty or missing root returns 400 instead of
  switching to the server's own working directory.
- `POST /api/locate` refuses line 0 and reversed ranges.
- Code-block buttons ("Copy", language search) follow the UI language.
- The file picker printed "nullnull" under its results.

### Added (Claude Desktop)

- Claude Desktop: the editor is the default Markdown editor of the right-hand pane. A
  click on a `.md` link in a reply, `/md <path>`, and Claude showing a `.md` file in the
  file pane open it in the app's built-in browser, at the linked line. `/md --status`
  opens the status pane.
- `md_status` reports where the server starts from.

### Fixed (Claude Desktop)

- The mod read `HOME` from `$.process.hookEnv()`, which carries only Claude's own
  variables, so it never found its config or token and the server did not start. It
  reads the session environment now, finds the server beside the mod or from the
  config, and finds a recent Node on its own.
- `install-mod` replaces the installed copy on every run, so edits to `mod/` reach sessions.
- Relative images in the first file opened after a page load, or after switching to a
  file in another folder, resolved against the wrong file (or none) and broke.
- Opening a file at a line from the chat while the editor showed another file switched
  files but lost the jump: the mod now sends one `/api/locate`, which answers with the
  file and how many editors it reached.
- A jump scrolls again once images above the passage finish loading.

## [0.1.0] - 2026-11-28

First public snapshot, published as **EditInClaude** (`edit-in-claude`).

### Added

- WYSIWYG Markdown editor (Milkdown Crepe) served from a local `127.0.0.1` bridge.
- Select text → "AI 编辑" (⌘L): deliver a `<selection_quote>` plus an instruction
  into the Claude Code chat, insert or send.
- `/md`, `/md-locate`, the `md_locate` tool and the side pane from the mod.
- File tabs, ⌘P quick open (with create), heading outline, source view.
- Byte-preserving save: untouched blocks round-trip exactly; edited blocks only.
- Hash-based conflict detection with diff, take-disk, and force options.
- Live external-change sync over SSE.
- Mermaid and LaTeX preview.
- Desktop right-pane preview through a keep-alive relay with its own session.
- Per-run session token, cookie handshake, Host guard, extension and symlink checks.

### Upgrading from a pre-release `md-bridge` install

`npm run install-mod` removes the old `md-bridge` mod from the session. If a
`md-bridge` server still holds port 4517, stop it (`lsof -ti tcp:4517 | xargs kill`)
and reload the session. The old `~/.claude/md-bridge/` directory can be deleted.

[Unreleased]: https://github.com/yixuanG/rightmd/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/yixuanG/rightmd/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/yixuanG/rightmd/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/yixuanG/rightmd/releases/tag/v0.1.0
