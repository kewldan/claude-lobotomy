#!/usr/bin/env node
'use strict';

/*
 * Claude Lobotomy — a meta-tool for Claude Code.
 *
 * Serves a small web app that lets you browse ~/.claude/projects, pick a
 * session (.jsonl), and edit every event in it. Zero external dependencies:
 * only Node built-ins, so it runs anywhere Claude Code runs.
 */

const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const { exec, execFile } = require('child_process');

// --- Config ---------------------------------------------------------------

const HOME = os.homedir();
const PROJECTS_ROOT = path.join(HOME, '.claude', 'projects');
const PUBLIC_DIR = path.join(__dirname, 'public');

const args = process.argv.slice(2);
const getArg = (flag) => {
  const i = args.indexOf(flag);
  return i !== -1 && args[i + 1] ? args[i + 1] : null;
};
let PORT = Number(getArg('--port') || process.env.PORT || 4517);
// Must be a valid TCP port. This also guarantees the value is a plain integer
// with no shell metacharacters before it is ever used to open a browser.
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) PORT = 4517;
const NO_OPEN = args.includes('--no-open');
const MAX_BODY = 128 * 1024 * 1024; // 128 MB

// --- Small helpers --------------------------------------------------------

function send(res, status, body, headers = {}) {
  const data = typeof body === 'string' || Buffer.isBuffer(body)
    ? body
    : JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': typeof body === 'object' && !Buffer.isBuffer(body)
      ? 'application/json; charset=utf-8'
      : headers['Content-Type'] || 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(data);
}

function fail(res, status, message) {
  send(res, status, { error: message });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

// Reject path traversal; ensure the resolved path stays inside `root`.
function safeJoin(root, ...parts) {
  for (const p of parts) {
    if (typeof p !== 'string' || !p || p.includes('\0') ||
        p.includes('/') || p.includes('\\') || p === '..' || p === '.') {
      return null;
    }
  }
  const resolved = path.resolve(root, ...parts);
  const base = path.resolve(root);
  if (resolved !== base && !resolved.startsWith(base + path.sep)) return null;
  return resolved;
}

// A folder name like "C--Users-kewld-Downloads" -> best-effort readable path.
function prettifyProject(name) {
  // Claude encodes path separators as '-'. It's lossy, but "-- " tends to be a
  // drive root ("C:\") and single '-' a separator. Give a readable guess.
  let s = name.replace(/^([A-Za-z])--/, '$1:/');
  s = s.replace(/-/g, '/');
  return s;
}

function extractText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts = [];
    for (const b of content) {
      if (!b || typeof b !== 'object') continue;
      if (b.type === 'text' && b.text) parts.push(b.text);
      else if (b.type === 'tool_use') parts.push(`🔧 ${b.name || 'tool'}`);
      else if (b.type === 'tool_result') {
        const c = b.content;
        parts.push('↩︎ ' + (typeof c === 'string' ? c : extractText(c)));
      } else if (b.type === 'thinking') parts.push('💭 ' + (b.thinking || ''));
      else if (b.type === 'image') parts.push('🖼 image');
    }
    return parts.join(' ');
  }
  return '';
}

// Parse a session file into rich metadata without holding everything.
function summarizeSession(text) {
  const lines = text.split('\n');
  let count = 0;
  let firstPrompt = null;
  let model = null;
  let lastTimestamp = null;
  let firstTimestamp = null;
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    count++;
    let o;
    try { o = JSON.parse(t); } catch { continue; }
    if (o.timestamp) {
      if (!firstTimestamp) firstTimestamp = o.timestamp;
      lastTimestamp = o.timestamp;
    }
    if (!firstPrompt && o.type === 'user' && o.message && !o.isMeta) {
      const txt = extractText(o.message.content).trim();
      if (txt && !txt.startsWith('<')) firstPrompt = txt.slice(0, 200);
    }
    if (!model && o.type === 'assistant' && o.message &&
        o.message.model && o.message.model !== '<synthetic>') {
      model = o.message.model;
    }
  }
  return { events: count, firstPrompt, model, firstTimestamp, lastTimestamp };
}

// --- API handlers ---------------------------------------------------------

async function listProjects(res) {
  let entries;
  try {
    entries = await fsp.readdir(PROJECTS_ROOT, { withFileTypes: true });
  } catch {
    return send(res, 200, { root: PROJECTS_ROOT, projects: [] });
  }
  const projects = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const dir = path.join(PROJECTS_ROOT, e.name);
    let sessions = 0;
    let lastModified = 0;
    try {
      const files = await fsp.readdir(dir);
      for (const f of files) {
        if (!f.endsWith('.jsonl')) continue;
        sessions++;
        try {
          const st = await fsp.stat(path.join(dir, f));
          if (st.mtimeMs > lastModified) lastModified = st.mtimeMs;
        } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
    if (sessions === 0) continue;
    projects.push({
      name: e.name,
      displayPath: prettifyProject(e.name),
      sessions,
      lastModified,
    });
  }
  projects.sort((a, b) => b.lastModified - a.lastModified);
  send(res, 200, { root: PROJECTS_ROOT, projects });
}

async function listSessions(res, projectName) {
  const dir = safeJoin(PROJECTS_ROOT, projectName);
  if (!dir) return fail(res, 400, 'Invalid project name');
  let files;
  try {
    files = await fsp.readdir(dir);
  } catch {
    return fail(res, 404, 'Project not found');
  }
  const sessions = [];
  for (const f of files) {
    if (!f.endsWith('.jsonl')) continue;
    const full = path.join(dir, f);
    let st, text;
    try {
      st = await fsp.stat(full);
      if (!st.isFile()) continue;
      text = await fsp.readFile(full, 'utf8');
    } catch { continue; }
    const meta = summarizeSession(text);
    sessions.push({
      id: f.replace(/\.jsonl$/, ''),
      file: f,
      size: st.size,
      mtime: st.mtimeMs,
      ...meta,
    });
  }
  sessions.sort((a, b) => b.mtime - a.mtime);
  send(res, 200, { project: projectName, displayPath: prettifyProject(projectName), sessions });
}

async function getSession(res, projectName, sessionId) {
  const file = safeJoin(PROJECTS_ROOT, projectName, sessionId + '.jsonl');
  if (!file) return fail(res, 400, 'Invalid path');
  let text, st;
  try {
    st = await fsp.stat(file);
    text = await fsp.readFile(file, 'utf8');
  } catch {
    return fail(res, 404, 'Session not found');
  }
  const endsWithNewline = text.endsWith('\n');
  const rawLines = text.split('\n');
  // Drop a single trailing empty line produced by a final newline.
  if (rawLines.length && rawLines[rawLines.length - 1] === '') rawLines.pop();
  const events = rawLines.map((raw, index) => {
    let parsed = null, parseError = null;
    try { parsed = JSON.parse(raw); }
    catch (e) { parseError = e.message; }
    return { index, raw, parsed, parseError };
  });
  send(res, 200, {
    project: projectName,
    id: sessionId,
    size: st.size,
    mtime: st.mtimeMs,
    endsWithNewline,
    events,
  });
}

async function saveSession(res, projectName, sessionId, req) {
  const file = safeJoin(PROJECTS_ROOT, projectName, sessionId + '.jsonl');
  if (!file) return fail(res, 400, 'Invalid path');

  let payload;
  try {
    payload = JSON.parse(await readBody(req));
  } catch (e) {
    return fail(res, 400, 'Bad request body: ' + e.message);
  }

  // Accept either { events: [obj, ...] } or { raw: "full text" }.
  let outText;
  if (Array.isArray(payload.events)) {
    const lines = [];
    for (let i = 0; i < payload.events.length; i++) {
      const ev = payload.events[i];
      if (ev === null || typeof ev !== 'object' || Array.isArray(ev)) {
        return fail(res, 422, `Event ${i} is not a JSON object`);
      }
      lines.push(JSON.stringify(ev));
    }
    outText = lines.join('\n') + '\n';
  } else if (typeof payload.raw === 'string') {
    // Validate every non-empty line parses.
    const ls = payload.raw.split('\n');
    for (let i = 0; i < ls.length; i++) {
      const t = ls[i].trim();
      if (!t) continue;
      try { JSON.parse(t); }
      catch (e) { return fail(res, 422, `Line ${i + 1} is invalid JSON: ${e.message}`); }
    }
    outText = payload.raw.endsWith('\n') ? payload.raw : payload.raw + '\n';
  } else {
    return fail(res, 400, 'Expected { events: [...] } or { raw: "..." }');
  }

  // Optimistic concurrency: refuse to clobber if the file changed since load.
  // Require expectedMtime by default so a caller can't silently skip the check;
  // pass `force: true` to intentionally overwrite without one.
  let current;
  try { current = await fsp.stat(file); }
  catch { return fail(res, 404, 'Session not found'); }
  if (payload.expectedMtime == null) {
    if (payload.force !== true) {
      return fail(res, 428, 'Provide expectedMtime (from GET) or force:true to overwrite.');
    }
  } else if (Math.abs(current.mtimeMs - payload.expectedMtime) > 1) {
    return fail(res, 409, 'File changed on disk since it was loaded. Reload to merge.');
  }

  // Atomic-ish write: write temp then rename.
  const tmp = file + '.tmp-' + process.pid;
  await fsp.writeFile(tmp, outText, 'utf8');
  await fsp.rename(tmp, file);

  const st = await fsp.stat(file);
  send(res, 200, { ok: true, mtime: st.mtimeMs, size: st.size });
}

// --- Static file serving --------------------------------------------------

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

async function serveStatic(res, urlPath) {
  let rel = urlPath === '/' ? '/index.html' : urlPath;
  rel = decodeURIComponent(rel.split('?')[0]);
  const file = safeJoin(PUBLIC_DIR, ...rel.split('/').filter(Boolean));
  if (!file) return fail(res, 400, 'Bad path');
  try {
    const data = await fsp.readFile(file);
    send(res, 200, data, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  } catch {
    fail(res, 404, 'Not found');
  }
}

// --- Router ---------------------------------------------------------------

const LOOPBACK = ['localhost', '127.0.0.1', '::1'];

const server = http.createServer(async (req, res) => {
  try {
    // Defense-in-depth for a tool that reads/writes private session files.
    // The socket is already bound to 127.0.0.1, but a malicious web page could
    // still try to reach it. Reject any Host that isn't loopback (blocks DNS
    // rebinding) and any cross-origin state-changing request (blocks CSRF).
    const hostHeader = (req.headers.host || '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase();
    if (hostHeader && !LOOPBACK.includes(hostHeader)) return fail(res, 403, 'Forbidden host');
    if (req.method !== 'GET' && req.headers.origin) {
      let originHost = null;
      try { originHost = new URL(req.headers.origin).hostname.replace(/^\[|\]$/g, ''); } catch { /* malformed */ }
      if (!LOOPBACK.includes(originHost)) return fail(res, 403, 'Cross-origin request blocked');
    }

    const url = new URL(req.url, `http://${req.headers.host}`);
    const p = url.pathname;
    const seg = p.split('/').filter(Boolean).map(decodeURIComponent);

    // API routes
    if (seg[0] === 'api') {
      // /api/projects
      if (seg.length === 2 && seg[1] === 'projects' && req.method === 'GET')
        return await listProjects(res);
      // /api/projects/:name/sessions
      if (seg.length === 4 && seg[1] === 'projects' && seg[3] === 'sessions' && req.method === 'GET')
        return await listSessions(res, seg[2]);
      // /api/sessions/:name/:id
      if (seg.length === 4 && seg[1] === 'sessions' && req.method === 'GET')
        return await getSession(res, seg[2], seg[3]);
      if (seg.length === 4 && seg[1] === 'sessions' && req.method === 'PUT')
        return await saveSession(res, seg[2], seg[3], req);
      return fail(res, 404, 'Unknown API route');
    }

    // Static
    if (req.method === 'GET') return await serveStatic(res, p);
    fail(res, 405, 'Method not allowed');
  } catch (e) {
    fail(res, 500, 'Server error: ' + e.message);
  }
});

// Bind to loopback only — never expose Claude's session files to the LAN.
server.listen(PORT, '127.0.0.1', () => {
  const url = `http://localhost:${PORT}`;
  console.log('\n  Claude Lobotomy 🧠');
  console.log('  ─────────────────────');
  console.log(`  Projects: ${PROJECTS_ROOT}`);
  console.log(`  Serving:  ${url}\n`);
  if (!NO_OPEN) {
    // `url` contains only "http://localhost:<integer>" — no user-controlled
    // text — but we still avoid a shell where we can. `start` is a cmd.exe
    // builtin, so Windows needs one; the numeric-only PORT makes it safe.
    if (process.platform === 'win32') exec(`start "" "${url}"`, () => {});
    else if (process.platform === 'darwin') execFile('open', [url], () => {});
    else execFile('xdg-open', [url], () => {});
  }
});
