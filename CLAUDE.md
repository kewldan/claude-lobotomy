# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A **meta-tool for Claude Code**: a local web app to browse `~/.claude/projects` and edit the raw events of any session file (`<project>/<UUID>.jsonl`). It reads and writes Claude Code's own session history.

## Commands

```bash
node server.js            # start on http://localhost:4517, auto-opens browser
npm start                 # same
node server.js --port 5000   # or PORT=5000 node server.js
node server.js --no-open  # don't auto-open a browser
node -c server.js         # syntax-check backend
node -e "new Function(require('fs').readFileSync('public/app.js','utf8'))"  # syntax-check frontend
```

There is **no build step, no dependencies, and no test suite.** Verify changes by smoke-testing the HTTP API with `curl` against a *throwaway* session you create under `~/.claude/projects/ZZ-test/`, then delete it — never mutate a real session for testing.

**Editing `public/*` (HTML/CSS/JS) needs only a browser refresh** — the server reads files from disk per request and sends `Cache-Control: no-store`. **Editing `server.js` requires a restart.**

## Architecture

Two halves, no framework on either side:

- **`server.js`** — a single Node `http` server (built-ins only: `http`/`fs`/`path`/`os`). It is *both* the JSON API and the static file server for `public/`. Routing is manual: the request path is split into segments and matched by length + method in the `http.createServer` handler.
- **`public/`** — a vanilla-JS single-page app (`index.html` + `styles.css` + `app.js`). All UI state lives in one `state` object in `app.js`; rendering is direct DOM construction via the `el()` helper (no templating/virtual DOM).

### Data model (read a real `.jsonl` before touching this)

A session file is **JSONL**: one JSON object per line, no wrapping array. Each object has a `type` (`user`, `assistant`, `system`, `mode`, `permission-mode`, `attachment`, `file-history-snapshot`, `last-prompt`, `summary`, …). For `user`/`assistant`, `message.content` is **either a string or an array of blocks** (`text`, `tool_use`, `tool_result`, `thinking`, `image`). `extractText()`/`summarize()` (duplicated in both `server.js` and `app.js`) exist to derive a human preview from these shapes — keep the two copies in sync if you change one.

### Save semantics

`PUT /api/sessions/:name/:id` accepts **two payload shapes**: `{events: [obj, …]}` (each object re-serialized to one line) or `{raw: "full jsonl text"}` (every non-empty line validated). Writes are atomic (temp file + `rename`). **Optimistic locking:** the client sends `expectedMtime` from load time; if the file changed on disk the server returns **409**. `expectedMtime` is **required** (or `force: true`) — omitting both returns **428** so a caller can't silently skip the check. **There are no backups — saves are destructive and irreversible.**

**Network hardening** (this tool touches private files): the server binds to `127.0.0.1` only, rejects any non-loopback `Host` header (DNS-rebinding guard), and blocks cross-origin non-GET requests via an `Origin` check (CSRF guard). Keep all three if you touch the request path.

### Security invariant

Every filesystem path derived from a request MUST go through `safeJoin(root, ...parts)`. It rejects segments containing `/`, `\`, `..`, `.`, or NUL, then resolves and confirms the result stays inside `root` (`PROJECTS_ROOT` or `PUBLIC_DIR`). Any new route that reads/writes files must reuse it — do not build paths by hand.

### Routes

| Method | Route | Purpose |
| --- | --- | --- |
| GET | `/api/projects` | project folders (with session count, mtime, prettified path) |
| GET | `/api/projects/:name/sessions` | sessions in a project (first prompt, model, event count) |
| GET | `/api/sessions/:name/:id` | parsed events (`{parsed, raw, parseError}` per line) |
| PUT | `/api/sessions/:name/:id` | save (`{events}` or `{raw}`, optional `expectedMtime`) |

`prettifyProject()` turns encoded folder names into readable paths (`C--Users-kewld` → `C:/Users/kewld`, `-Users-alice-code` → `/Users/alice/code`). It is **lossy and display-only** — a literal `-` in a real path also renders as `/`. All file operations use the real folder name, never the prettified string.

## Frontend gotchas

- **`[hidden]` must stay `!important`.** The global `[hidden] { display: none !important; }` in `styles.css` is load-bearing: class rules like `.raw-view { display: flex }` have equal specificity to the UA `[hidden]` rule and win by source order, so without it the hidden Raw-JSONL textarea leaks into the Events view. Any element toggled via the `hidden` attribute depends on this.
- **List entrance animations use the `.enter` class + `playEnter()`.** It's added only on *navigation* (open project/session), not on filter re-renders, so typing in a filter box doesn't replay/flicker the stagger. Don't move the animation onto the items unconditionally.
- Each event in `state.events` is `{uid, obj, text, collapsed, dirty, error, editMode}` (+ transient `_node`/`_wrap`/`_built` DOM refs). On save, `obj` (the parsed object) is serialized — `text` is the raw-JSON editing buffer. `dirty`/`_structurallyDirty` drive the Save button and `beforeunload` guard via `isDirty()`/`hasErrors()`.
- **Per-event editor has two modes** (`editMode`, default `'form'`): a **Form** — a recursive JSON-tree editor (`buildObject`/`buildArray`/`buildField`/`buildValue`) that mutates `ev.obj` in place — and raw **JSON** (`textarea` + `onEventEdit`). `renderEditor(ev, node)` renders whichever mode into `ev._wrap`. Editors are built **lazily** on first expand (`toggleEvent`) to keep large sessions fast. Two commit paths: `commitValue` (primitive edits — mutate + re-serialize, no re-render, preserves focus) and `commitStructural` (add/delete/rename/type-change — also re-renders the form). Form mode requires a valid object root, so parse-error events force JSON mode.

## Cross-platform

macOS/Linux/Windows all supported. The only OS-specific code is the browser-open block (`win32` → `start`, `darwin` → `open`, else `xdg-open`) and `prettifyProject`'s handling of Windows drive letters vs. POSIX roots.
