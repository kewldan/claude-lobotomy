# 🧠 Claude Lobotomy

> Rewrite what Claude Code remembers.

![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A516-339933?style=flat&logo=node.js&logoColor=white)
![Dependencies](https://img.shields.io/badge/dependencies-0-blue?style=flat)
![Build](https://img.shields.io/badge/build%20step-none-lightgrey?style=flat)

A **meta-tool for [Claude Code](https://claude.com/claude-code)**: a local web app that lets you browse your
`~/.claude/projects` folders, open any session (`<UUID>.jsonl`), and edit every
event in its history — from the text of a single message to raw JSONL — through
a clean visual editor.

Claude Code keeps each conversation as a JSONL log of events. Claude Lobotomy
opens that log and lets you operate on it: fix a prompt, delete a turn, rewrite
a tool result, splice in a new event. Change the memory, change the mind.

```
zero dependencies · no build step · runs anywhere Claude Code runs
```

## 🚀 Run

```bash
node server.js
# or
npm start
```

It starts on <http://localhost:4517> and opens your browser automatically.

| Flag / env    | Meaning                          |
| ------------- | -------------------------------- |
| `--port 5000` | Change the port (or `PORT=5000`) |
| `--no-open`   | Don't auto-open the browser      |

## ✨ What you can do

- 📁 **Pick a project** — every folder under `~/.claude/projects` that has sessions, most-recently-used first, with a best-effort readable path.
- 🗂 **Pick a session** — each `.jsonl`, previewed with its first prompt, model, event count, size and age.
- ✏️ **Edit events** — every event is a card with a colored type badge, a live summary and a timestamp. Expand one to edit it in either of two modes:
  - **Form** (default) — a visual JSON-tree editor. Strings become auto-growing text fields, numbers/booleans/null get typed inputs, nested objects and arrays are collapsible. Rename keys inline, change a value's type, add or remove fields/items. No raw JSON required.
  - **JSON** — the raw event as pretty-printed JSON, with live validation, for surgical edits.
- 🔀 **Restructure the session** — duplicate, delete, reorder (↑/↓) and add events, filter by type or text, or switch the entire file to a **Raw JSONL** view and edit it as one document.
- 💾 **Save** (`Ctrl/Cmd+S`) — writes the file atomically (temp file + rename).

## 🛡 Safety

Editing a session's history is exactly as powerful — and as destructive — as it
sounds. The guard rails:

- **Optimistic locking.** If the file changed on disk since you loaded it, the save is refused (HTTP 409) so you can't clobber a session Claude Code is actively writing. Close the session in Claude Code (or reload here) first.
- **Local-only by design.** The server binds to `127.0.0.1`, rejects non-loopback `Host` headers (DNS-rebinding guard) and blocks cross-origin non-GET requests (CSRF guard).
- **Path-traversal protection** on every request — the server only ever touches files inside `~/.claude/projects`.
- **JSON validation** per event and per line — malformed JSONL cannot be saved.

> ⚠️ **There are no backups. Saves are irreversible.** Don't edit a session that
> Claude Code currently has open, and keep your own copy of anything you'd hate
> to lose before you start cutting.

## 🧱 Stack

- **Backend** — Node.js, zero dependencies (`http`, `fs`, `path`, `os`). One process serves both the JSON API and the static UI.
- **Frontend** — no build step: vanilla JS + modern CSS, served by the same process. All state lives in one object; the DOM is built directly.

Cross-platform: macOS, Linux and Windows. The only OS-specific code is the
browser-open call and the display-path decoder.

## 🔌 API (for scripting)

| Method | Route                          | Purpose                       |
| ------ | ------------------------------ | ----------------------------- |
| GET    | `/api/projects`                | list project folders          |
| GET    | `/api/projects/:name/sessions` | list sessions in a project    |
| GET    | `/api/sessions/:name/:id`      | parsed events of a session    |
| PUT    | `/api/sessions/:name/:id`      | save `{events}` or `{raw}`    |

`PUT` accepts `{events: [obj, …]}` (each object re-serialized to one JSONL line)
or `{raw: "full jsonl text"}`. It also requires `expectedMtime` (from the
matching `GET`) for the optimistic-lock check — or `force: true` to overwrite
without one.

---

Not affiliated with Anthropic. Operates only on your own local Claude Code
session files.
