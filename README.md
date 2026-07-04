# Claude Session Editor

A **meta-tool for Claude Code**: a local web app that lets you browse your
`~/.claude/projects` folders, pick any session (`<UUID>.jsonl`), and edit every
event in it — from a single message's text to raw JSONL — with a clean UI.

![events](https://img.shields.io/badge/deps-0-brightgreen) built on Node
built-ins only.

## Run

```bash
node server.js
# or
npm start
```

It starts on <http://localhost:4517> and opens your browser automatically.

Options:

| Flag / env      | Meaning                          |
| --------------- | -------------------------------- |
| `--port 5000`   | Change the port (or `PORT=5000`) |
| `--no-open`     | Don't auto-open the browser      |

## What you can do

1. **Pick a project** — every folder under `~/.claude/projects` with sessions,
   sorted by most-recently used, with a best-effort readable path.
2. **Pick a session** — each `.jsonl`, previewed with its first prompt, model,
   event count, size and age.
3. **Edit events** — two modes:
   - **Events**: a card per event with a colored type badge, live summary and
     timestamp. Expand to edit the pretty-printed JSON with live validation.
     Duplicate, delete, reorder (↑/↓), format, or add new events.
   - **Raw JSONL**: edit the whole file as text; every line is validated before
     save.
4. **Save** (`Ctrl/Cmd+S`) — writes the file atomically (temp file + rename).

## Safety

- **Optimistic locking** — if the file changed on disk since you loaded it, the
  save is refused so you don't clobber a live Claude Code session. Close the
  session in Claude Code (or reload here) before editing.
- **Path-traversal protection** on every request; the server only ever touches
  files inside `~/.claude/projects`.
- Per-event / per-line **JSON validation** — you cannot save malformed JSONL.

> Saves are destructive (no backups) — don't edit a session that Claude Code
> currently has open, and keep your own copy if you're doing something risky.

## Stack

- **Backend**: Node.js, zero dependencies (`http`, `fs`, `path`, `os`). Serves
  the API and the static UI.
- **Frontend**: no build step — vanilla JS + modern CSS, served by the same
  process.

## API (for scripting)

| Method | Route                                       | Purpose                    |
| ------ | ------------------------------------------- | -------------------------- |
| GET    | `/api/projects`                             | list project folders       |
| GET    | `/api/projects/:name/sessions`              | list sessions in a project |
| GET    | `/api/sessions/:name/:id`                   | parsed events of a session |
| PUT    | `/api/sessions/:name/:id`                   | save `{events}` or `{raw}` |
