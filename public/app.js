'use strict';

/* ---------------- State ---------------- */
const state = {
  view: 'projects',        // 'projects' | 'sessions'
  editorView: 'structured',// 'structured' | 'raw'
  projects: [],
  sessions: [],
  currentProject: null,    // { name, displayPath }
  currentSession: null,    // { id }
  sessionMeta: null,       // { mtime, endsWithNewline, ... }
  events: [],              // [{ uid, obj, text, collapsed, dirty, error }]
  uidSeq: 1,
  filter: '',
};

/* ---------------- DOM ---------------- */
const $ = (id) => document.getElementById(id);
const el = (tag, cls, txt) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (txt != null) e.textContent = txt;
  return e;
};
// Trigger the staggered entrance animation on a freshly-rendered list, then
// drop the class so later re-renders (e.g. filtering) don't replay it.
function playEnter(container) {
  container.classList.remove('enter');
  void container.offsetWidth; // force reflow so re-adding restarts the animation
  container.classList.add('enter');
  setTimeout(() => container.classList.remove('enter'), 650);
}

/* ---------------- Event type styling ---------------- */
const TYPE_COLORS = {
  user:      { bg: 'rgba(110,168,254,0.16)', fg: '#8bbaff' },
  assistant: { bg: 'rgba(89,212,153,0.16)',  fg: '#6fe0a8' },
  system:    { bg: 'rgba(154,161,180,0.16)', fg: '#b3b9c9' },
  attachment:{ bg: 'rgba(180,141,255,0.16)', fg: '#c3a6ff' },
  summary:   { bg: 'rgba(255,143,199,0.16)', fg: '#ff9fd0' },
  'file-history-snapshot': { bg: 'rgba(95,214,208,0.14)', fg: '#79dfd9' },
  mode:      { bg: 'rgba(242,184,102,0.16)', fg: '#f4c37e' },
  'permission-mode': { bg: 'rgba(242,184,102,0.12)', fg: '#e8b877' },
  'last-prompt': { bg: 'rgba(154,161,180,0.12)', fg: '#9aa1b4' },
};
function typeStyle(t) {
  if (TYPE_COLORS[t]) return TYPE_COLORS[t];
  // Deterministic fallback color from the type string.
  let h = 0;
  for (let i = 0; i < (t || '').length; i++) h = (h * 31 + t.charCodeAt(i)) % 360;
  return { bg: `hsla(${h},60%,60%,0.15)`, fg: `hsl(${h},70%,72%)` };
}

/* ---------------- Summaries ---------------- */
function extractText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((b) => {
      if (!b || typeof b !== 'object') return '';
      if (b.type === 'text') return b.text || '';
      if (b.type === 'tool_use') return `🔧 ${b.name || 'tool'}`;
      if (b.type === 'tool_result') {
        const c = b.content;
        return '↩︎ ' + (typeof c === 'string' ? c : extractText(c));
      }
      if (b.type === 'thinking') return '💭 ' + (b.thinking || '');
      if (b.type === 'image') return '🖼 image';
      return '';
    }).join('  ');
  }
  return '';
}
function summarize(obj) {
  if (!obj || typeof obj !== 'object') return '';
  if (obj.message && obj.message.content != null) return extractText(obj.message.content);
  if (typeof obj.content === 'string') return obj.content;
  if (obj.summary) return String(obj.summary);
  if (obj.lastPrompt) return String(obj.lastPrompt);
  if (obj.mode) return 'mode: ' + obj.mode;
  if (obj.permissionMode) return 'permission: ' + obj.permissionMode;
  if (obj.attachment) return 'attachment: ' + (obj.attachment.type || '');
  if (obj.snapshot) return 'snapshot ' + (obj.snapshot.messageId || '');
  // Fallback: compact key preview.
  const keys = Object.keys(obj).filter((k) => k !== 'type');
  return keys.slice(0, 4).join(', ');
}
function fmtTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (isNaN(d)) return '';
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}
function fmtBytes(n) {
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1024 / 1024).toFixed(1) + ' MB';
}
function fmtAgo(ms) {
  const d = Date.now() - ms;
  const m = Math.floor(d / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return m + 'm ago';
  const h = Math.floor(m / 60);
  if (h < 24) return h + 'h ago';
  return Math.floor(h / 24) + 'd ago';
}

/* ---------------- API ---------------- */
async function api(url, opts) {
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

/* ---------------- Toasts ---------------- */
function toast(msg, kind = '') {
  const t = el('div', 'toast ' + kind, msg);
  $('toast-wrap').appendChild(t);
  setTimeout(() => { t.style.opacity = '0'; t.style.transition = 'opacity .3s'; }, 3200);
  setTimeout(() => t.remove(), 3600);
}

/* ---------------- Projects sidebar ---------------- */
async function loadProjects() {
  state.view = 'projects';
  $('side-back').hidden = true;
  $('sidebar-title').textContent = 'Projects';
  $('sidebar-list').innerHTML = '<div class="loading">Loading…</div>';
  try {
    const data = await api('/api/projects');
    state.projects = data.projects;
    renderProjects();
    playEnter($('sidebar-list'));
  } catch (e) {
    $('sidebar-list').innerHTML = '';
    toast(e.message, 'err');
  }
}
function renderProjects() {
  const list = $('sidebar-list');
  list.innerHTML = '';
  const f = state.filter.toLowerCase();
  const items = state.projects.filter((p) =>
    !f || p.name.toLowerCase().includes(f) || p.displayPath.toLowerCase().includes(f));
  if (!items.length) { list.innerHTML = '<div class="loading">No projects match.</div>'; return; }
  for (const p of items) {
    const item = el('div', 'side-item');
    if (state.currentProject && state.currentProject.name === p.name) item.classList.add('active');
    const title = el('div', 'si-title', p.displayPath);
    const sub = el('div', 'si-sub', p.name);
    const meta = el('div', 'si-meta');
    meta.appendChild(el('span', null, `${p.sessions} session${p.sessions === 1 ? '' : 's'}`));
    meta.appendChild(el('span', null, '· ' + fmtAgo(p.lastModified)));
    item.append(title, sub, meta);
    item.onclick = () => openProject(p);
    list.appendChild(item);
  }
}

/* ---------------- Sessions sidebar ---------------- */
async function openProject(p) {
  state.currentProject = p;
  state.view = 'sessions';
  state.filter = '';
  $('side-filter').value = '';
  $('side-back').hidden = false;
  $('sidebar-title').textContent = p.displayPath.split('/').filter(Boolean).pop() || p.name;
  $('sidebar-title').title = p.displayPath;
  $('sidebar-list').innerHTML = '<div class="loading">Loading sessions…</div>';
  renderBreadcrumb();
  try {
    const data = await api(`/api/projects/${encodeURIComponent(p.name)}/sessions`);
    state.sessions = data.sessions;
    renderSessions();
    playEnter($('sidebar-list'));
  } catch (e) {
    $('sidebar-list').innerHTML = '';
    toast(e.message, 'err');
  }
}
function renderSessions() {
  const list = $('sidebar-list');
  list.innerHTML = '';
  const f = state.filter.toLowerCase();
  const items = state.sessions.filter((s) =>
    !f || s.id.toLowerCase().includes(f) || (s.firstPrompt || '').toLowerCase().includes(f));
  if (!items.length) { list.innerHTML = '<div class="loading">No sessions match.</div>'; return; }
  for (const s of items) {
    const item = el('div', 'side-item');
    if (state.currentSession && state.currentSession.id === s.id) item.classList.add('active');
    item.appendChild(el('div', 'si-title', s.firstPrompt || '(no prompt)'));
    item.appendChild(el('div', 'si-sub', s.id));
    const meta = el('div', 'si-meta');
    meta.appendChild(el('span', null, `${s.events} events`));
    meta.appendChild(el('span', null, '· ' + fmtBytes(s.size)));
    meta.appendChild(el('span', null, '· ' + fmtAgo(s.mtime)));
    item.appendChild(meta);
    item.onclick = () => openSession(s);
    list.appendChild(item);
  }
}

/* ---------------- Load a session into the editor ---------------- */
async function openSession(s) {
  if (state.events.some((e) => e.dirty) && !confirm('Discard unsaved changes?')) return;
  state.currentSession = s;
  renderSessions();
  $('empty-state').hidden = true;
  $('editor').hidden = false;
  $('events').innerHTML = '<div class="loading">Loading events…</div>';
  renderBreadcrumb();
  try {
    const data = await api(
      `/api/sessions/${encodeURIComponent(state.currentProject.name)}/${encodeURIComponent(s.id)}`);
    state.sessionMeta = { mtime: data.mtime, size: data.size, endsWithNewline: data.endsWithNewline };
    state.events = data.events.map((ev) => ({
      uid: state.uidSeq++,
      obj: ev.parsed,
      text: ev.parsed != null ? JSON.stringify(ev.parsed, null, 2) : ev.raw,
      collapsed: true,
      dirty: false,
      error: ev.parseError,
      editMode: 'form',
    }));
    state.editorView = 'structured';
    syncViewToggle();
    renderEvents();
    playEnter($('events'));
    updateSaveState();
  } catch (e) {
    $('events').innerHTML = '';
    toast(e.message, 'err');
  }
}

/* ---------------- Render events ---------------- */
function renderEvents() {
  const wrap = $('events');
  wrap.innerHTML = '';
  const f = state.filter2 ? state.filter2.toLowerCase() : '';
  let shown = 0;
  state.events.forEach((ev, i) => {
    const type = ev.obj ? (ev.obj.type || '?') : '⚠ invalid';
    const role = ev.obj && ev.obj.message ? ev.obj.message.role : '';
    const summary = ev.obj ? summarize(ev.obj) : ev.error;
    if (f) {
      const hay = (type + ' ' + role + ' ' + summary + ' ' + ev.text).toLowerCase();
      if (!hay.includes(f)) return;
    }
    shown++;
    wrap.appendChild(renderEvent(ev, i, type, role, summary));
  });
  $('event-count').textContent = f
    ? `${shown} / ${state.events.length} events`
    : `${state.events.length} events`;
  if (!shown) wrap.innerHTML = '<div class="loading">No events match the filter.</div>';
}

function renderEvent(ev, i, type, role, summary) {
  const node = el('div', 'event' + (ev.collapsed ? ' collapsed' : '') +
    (ev.dirty ? ' dirty' : '') + (ev.error ? ' invalid' : ''));
  node.dataset.uid = ev.uid;
  ev._node = node;

  // Head
  const head = el('div', 'event-head');
  head.appendChild(el('span', 'ev-caret', '▾'));
  head.appendChild(el('span', 'ev-index', String(i)));
  const badge = el('span', 'ev-badge', type);
  const st = typeStyle(type);
  badge.style.background = st.bg; badge.style.color = st.fg;
  head.appendChild(badge);
  if (role) head.appendChild(el('span', 'ev-role', role));
  head.appendChild(el('span', 'ev-summary', (summary || '').replace(/\s+/g, ' ').slice(0, 300)));
  if (ev.dirty) head.appendChild(el('span', 'ev-dirty-dot'));
  const ts = ev.obj && (ev.obj.timestamp);
  if (ts) head.appendChild(el('span', 'ev-time', fmtTime(ts)));
  head.onclick = () => toggleEvent(ev, node);
  node.appendChild(head);

  // Body
  const body = el('div', 'event-body');
  const actions = el('div', 'ev-actions');
  const mk = (label, cls, fn, title) => {
    const b = el('button', 'btn ' + (cls || ''), label);
    if (title) b.title = title;
    b.onclick = fn; return b;
  };

  // Form / JSON view toggle for this event.
  const canForm = ev.obj !== null && typeof ev.obj === 'object' && !Array.isArray(ev.obj);
  if (!canForm) ev.editMode = 'json';
  const toggle = el('div', 'ev-modetoggle');
  const bForm = el('button', 'seg' + (ev.editMode !== 'json' ? ' active' : ''), 'Form');
  const bJson = el('button', 'seg' + (ev.editMode === 'json' ? ' active' : ''), 'JSON');
  bForm.disabled = !canForm;
  bForm.onclick = () => {
    if (ev.error) { toast('Fix invalid JSON before switching to Form', 'err'); return; }
    ev.editMode = 'form'; bForm.classList.add('active'); bJson.classList.remove('active');
    renderEditor(ev, node);
  };
  bJson.onclick = () => {
    ev.editMode = 'json'; bJson.classList.add('active'); bForm.classList.remove('active');
    renderEditor(ev, node);
  };
  toggle.append(bForm, bJson);
  actions.appendChild(toggle);
  actions.appendChild(mk('Duplicate', 'ghost', () => duplicateEvent(i)));
  actions.appendChild(mk('↑', 'ghost', () => moveEvent(i, -1), 'Move up'));
  actions.appendChild(mk('↓', 'ghost', () => moveEvent(i, 1), 'Move down'));
  actions.appendChild(el('span', 'spacer'));
  actions.appendChild(mk('Delete', 'ghost danger', () => deleteEvent(i)));
  body.appendChild(actions);

  const wrap = el('div', 'ev-editwrap');
  ev._wrap = wrap;
  body.appendChild(wrap);
  node.appendChild(body);

  // Build the editor lazily — only when the card is open. Keeps large
  // sessions snappy (no textareas/forms rendered for collapsed events).
  ev._built = false;
  if (!ev.collapsed) { renderEditor(ev, node); ev._built = true; }
  return node;
}

function toggleEvent(ev, node) {
  ev.collapsed = !ev.collapsed;
  node.classList.toggle('collapsed');
  if (!ev.collapsed && !ev._built) { renderEditor(ev, node); ev._built = true; }
}

/* ---------------- Per-event editor: Form (JSON tree) or raw JSON ---------------- */
function renderEditor(ev, node) {
  const wrap = ev._wrap;
  if (!wrap) return;
  wrap.innerHTML = '';
  const canForm = ev.obj !== null && typeof ev.obj === 'object' && !Array.isArray(ev.obj);
  const mode = canForm ? (ev.editMode || 'form') : 'json';
  if (mode === 'form') {
    wrap.appendChild(buildObject(ev.obj, ev, node, 0));
  } else {
    if (ev.error) wrap.appendChild(el('div', 'ev-error', 'Parse error: ' + ev.error));
    const ta = el('textarea', 'json-editor');
    ta.value = ev.text; ta.spellcheck = false;
    ta.rows = Math.min(34, Math.max(4, ev.text.split('\n').length + 1));
    ta.oninput = () => onEventEdit(ev, ta, node);
    ta.onkeydown = (e) => handleTab(e, ta);
    wrap.appendChild(ta);
  }
}

const JTYPES = ['string', 'number', 'boolean', 'null', 'object', 'array'];
function typeOf(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v;
}
function convertType(value, to) {
  switch (to) {
    case 'string': return value == null ? '' : (typeof value === 'object' ? JSON.stringify(value) : String(value));
    case 'number': { const n = Number(value); return Number.isFinite(n) ? n : 0; }
    case 'boolean': return Boolean(value);
    case 'null': return null;
    case 'object': return (value && typeof value === 'object' && !Array.isArray(value)) ? value : {};
    case 'array': return Array.isArray(value) ? value : [];
    default: return value;
  }
}
function autosize(ta) {
  ta.style.height = 'auto';
  ta.style.height = Math.min(ta.scrollHeight + 2, 460) + 'px';
}

// An object → editable rows of key/value + "add field".
function buildObject(obj, ev, node, depth) {
  const box = el('div', 'jf-object');
  for (const key of Object.keys(obj)) box.appendChild(buildField(obj, key, false, ev, node, depth));
  const add = el('button', 'jf-add', '+ field');
  add.onclick = () => {
    let k = 'newField', n = 2;
    while (k in obj) k = 'newField' + (n++);
    obj[k] = '';
    commitStructural(ev, node);
  };
  box.appendChild(add);
  return box;
}
// An array → indexed rows + "add item".
function buildArray(arr, ev, node, depth) {
  const box = el('div', 'jf-array');
  arr.forEach((_, idx) => box.appendChild(buildField(arr, idx, true, ev, node, depth)));
  const add = el('button', 'jf-add', '+ item');
  add.onclick = () => { arr.push(''); commitStructural(ev, node); };
  box.appendChild(add);
  return box;
}
// One key/value (or index/value) row: label, value editor, type-select, delete.
function buildField(holder, key, isArray, ev, node, depth) {
  const row = el('div', 'jf-row');
  if (isArray) {
    row.appendChild(el('span', 'jf-index', key + ''));
  } else {
    const ki = el('input', 'jf-key-input');
    ki.value = key; ki.spellcheck = false;
    ki.size = Math.min(32, Math.max(3, String(key).length + 1));
    ki.onchange = () => renameKey(holder, key, ki.value.trim(), ev, node);
    row.appendChild(ki);
  }
  const cell = el('div', 'jf-val');
  buildValue(cell, holder, key, ev, node, depth);
  row.appendChild(cell);

  const ctrl = el('div', 'jf-ctrl');
  const sel = el('select', 'jf-type');
  for (const t of JTYPES) { const o = el('option', null, t); o.value = t; sel.appendChild(o); }
  sel.value = typeOf(holder[key]);
  sel.title = 'Change value type';
  sel.onchange = () => { holder[key] = convertType(holder[key], sel.value); commitStructural(ev, node); };
  ctrl.appendChild(sel);
  const del = el('button', 'jf-del', '✕'); del.title = 'Remove';
  del.onclick = () => {
    if (isArray) holder.splice(key, 1); else delete holder[key];
    commitStructural(ev, node);
  };
  ctrl.appendChild(del);
  row.appendChild(ctrl);
  return row;
}
// The value editor, chosen by JS type. Primitive edits mutate in place and do
// NOT re-render (focus preserved); structural changes call commitStructural.
function buildValue(cell, holder, key, ev, node, depth) {
  const v = holder[key];
  const t = typeOf(v);
  if (t === 'string') {
    const ta = el('textarea', 'jf-str');
    ta.value = v; ta.rows = 1; ta.spellcheck = false;
    ta.oninput = () => { holder[key] = ta.value; autosize(ta); commitValue(ev, node); };
    cell.appendChild(ta);
    requestAnimationFrame(() => autosize(ta));
  } else if (t === 'number') {
    const inp = el('input', 'jf-num');
    inp.value = String(v); inp.inputMode = 'decimal';
    inp.oninput = () => {
      const n = Number(inp.value);
      if (inp.value.trim() !== '' && Number.isFinite(n)) {
        holder[key] = n; inp.classList.remove('bad'); commitValue(ev, node);
      } else inp.classList.add('bad');
    };
    cell.appendChild(inp);
  } else if (t === 'boolean') {
    const sel = el('select', 'jf-bool');
    for (const o of ['true', 'false']) { const op = el('option', null, o); op.value = o; sel.appendChild(op); }
    sel.value = String(v);
    sel.onchange = () => { holder[key] = sel.value === 'true'; commitValue(ev, node); };
    cell.appendChild(sel);
  } else if (t === 'null') {
    cell.appendChild(el('span', 'jf-null', 'null'));
  } else { // object or array — collapsible nested editor
    const nested = el('div', 'jf-nested');
    const header = el('button', 'jf-nesthead');
    const count = t === 'array' ? v.length : Object.keys(v).length;
    header.textContent = t === 'array'
      ? `[ ${count} item${count === 1 ? '' : 's'} ]`
      : `{ ${count} field${count === 1 ? '' : 's'} }`;
    const child = t === 'array' ? buildArray(v, ev, node, depth + 1) : buildObject(v, ev, node, depth + 1);
    let open = true;
    const apply = () => { child.style.display = open ? '' : 'none'; header.classList.toggle('open', open); };
    header.onclick = () => { open = !open; apply(); };
    apply();
    nested.append(header, child);
    cell.appendChild(nested);
  }
}
// Rename a key while preserving property order (mutates holder in place so
// nested references from ev.obj stay valid).
function renameKey(holder, oldKey, newKey, ev, node) {
  if (newKey === oldKey) return;
  if (!newKey) { toast('Key cannot be empty', 'err'); commitStructural(ev, node); return; }
  if (newKey in holder) { toast(`Key "${newKey}" already exists`, 'err'); commitStructural(ev, node); return; }
  const rebuilt = {};
  for (const k of Object.keys(holder)) rebuilt[k === oldKey ? newKey : k] = holder[k];
  for (const k of Object.keys(holder)) delete holder[k];
  Object.assign(holder, rebuilt);
  commitStructural(ev, node);
}
function commitValue(ev, node) {
  ev.dirty = true;
  try { ev.text = JSON.stringify(ev.obj, null, 2); } catch { /* ignore */ }
  ev.error = null;
  node.classList.add('dirty'); node.classList.remove('invalid');
  refreshHead(node, ev);
  updateSaveState();
}
function commitStructural(ev, node) {
  commitValue(ev, node);
  renderEditor(ev, node);
}

function handleTab(e, ta) {
  if (e.key === 'Tab') {
    e.preventDefault();
    const s = ta.selectionStart, en = ta.selectionEnd;
    ta.value = ta.value.slice(0, s) + '  ' + ta.value.slice(en);
    ta.selectionStart = ta.selectionEnd = s + 2;
  }
}

/* ---------------- Event editing ---------------- */
function onEventEdit(ev, ta, node) {
  ev.text = ta.value;
  ev.dirty = true;
  try {
    ev.obj = JSON.parse(ta.value);
    ev.error = null;
    node.classList.remove('invalid');
  } catch (err) {
    ev.error = err.message;
    node.classList.add('invalid');
  }
  node.classList.add('dirty');
  // Refresh the head summary live (badge/summary) without full re-render.
  refreshHead(node, ev);
  updateSaveState();
}
function refreshHead(node, ev) {
  const head = node.querySelector('.event-head');
  if (!head || !ev.obj) return;
  const type = ev.obj.type || '?';
  const badge = head.querySelector('.ev-badge');
  const st = typeStyle(type);
  badge.textContent = type; badge.style.background = st.bg; badge.style.color = st.fg;
  const sum = head.querySelector('.ev-summary');
  if (sum) sum.textContent = summarize(ev.obj).replace(/\s+/g, ' ').slice(0, 300);
  if (!head.querySelector('.ev-dirty-dot')) {
    const dot = el('span', 'ev-dirty-dot');
    head.insertBefore(dot, head.querySelector('.ev-time') || null);
  }
}
function moveEvent(i, dir) {
  const j = i + dir;
  if (j < 0 || j >= state.events.length) return;
  [state.events[i], state.events[j]] = [state.events[j], state.events[i]];
  markGlobalDirty();
  renderEvents();
}
function duplicateEvent(i) {
  const src = state.events[i];
  const copy = { uid: state.uidSeq++, obj: src.obj ? JSON.parse(JSON.stringify(src.obj)) : null,
    text: src.text, collapsed: true, dirty: true, error: src.error, editMode: src.editMode || 'form' };
  state.events.splice(i + 1, 0, copy);
  markGlobalDirty();
  renderEvents();
}
function deleteEvent(i) {
  const ev = state.events[i];
  const type = ev.obj ? ev.obj.type : 'invalid';
  if (!confirm(`Delete event ${i} (${type})?`)) return;
  state.events.splice(i, 1);
  markGlobalDirty();
  renderEvents();
}
function addEvent() {
  const template = state.currentSession
    ? { type: 'user', sessionId: state.currentSession.id, message: { role: 'user', content: '' } }
    : { type: 'user', message: { role: 'user', content: '' } };
  state.events.push({ uid: state.uidSeq++, obj: template,
    text: JSON.stringify(template, null, 2), collapsed: false, dirty: true, error: null, editMode: 'form' });
  markGlobalDirty();
  renderEvents();
  $('events').lastElementChild?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}
function markGlobalDirty() {
  // Touch a flag so Save enables even if individual dirtiness is ambiguous.
  state._structurallyDirty = true;
  updateSaveState();
}

/* ---------------- Save state ---------------- */
function isDirty() {
  return state._structurallyDirty || state.events.some((e) => e.dirty);
}
function hasErrors() { return state.events.some((e) => e.error); }
function updateSaveState() {
  const dirty = isDirty();
  const btn = $('btn-save');
  btn.disabled = !dirty || hasErrors();
  const actions = $('topbar-actions');
  actions.innerHTML = '';
  if (dirty) {
    actions.appendChild(el('span', 'dirty-dot'));
    actions.appendChild(el('span', 'save-hint',
      hasErrors() ? 'Fix invalid events to save' : 'Unsaved changes'));
  } else if (state.currentSession) {
    actions.appendChild(el('span', 'save-hint', 'Saved'));
  }
}

/* ---------------- Save ---------------- */
async function save() {
  if (state.editorView === 'raw') return saveRaw();
  if (hasErrors()) { toast('Some events are invalid JSON.', 'err'); return; }
  const events = state.events.map((e) => e.obj);
  await doSave({ events, expectedMtime: state.sessionMeta.mtime });
}
async function saveRaw() {
  const raw = $('raw-editor').value;
  await doSave({ raw, expectedMtime: state.sessionMeta.mtime });
}
async function doSave(payload) {
  const btn = $('btn-save');
  btn.disabled = true; btn.textContent = 'Saving…';
  try {
    const data = await api(
      `/api/sessions/${encodeURIComponent(state.currentProject.name)}/${encodeURIComponent(state.currentSession.id)}`,
      { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    state.sessionMeta.mtime = data.mtime;
    state.events.forEach((e) => (e.dirty = false));
    state._structurallyDirty = false;
    toast('Saved', 'ok');
    // Refresh session list metadata (size/mtime/prompt may have changed).
    if (state.editorView === 'raw') await reloadSession(true);
    else renderEvents();
    updateSaveState();
  } catch (e) {
    if (String(e.message).includes('changed on disk')) {
      toast('File changed on disk. Reload before saving.', 'err');
    } else toast('Save failed: ' + e.message, 'err');
  } finally {
    btn.textContent = 'Save';
    updateSaveState();
  }
}

async function reloadSession(silent) {
  if (!state.currentSession) return;
  if (!silent && isDirty() && !confirm('Discard unsaved changes and reload?')) return;
  await openSession(state.currentSession);
  if (!silent) toast('Reloaded', 'ok');
}

/* ---------------- Raw view ---------------- */
function syncViewToggle() {
  $('view-structured').classList.toggle('active', state.editorView === 'structured');
  $('view-raw').classList.toggle('active', state.editorView === 'raw');
  $('events').hidden = state.editorView !== 'structured';
  $('raw-view').hidden = state.editorView !== 'raw';
  $('btn-add').style.display = state.editorView === 'structured' ? '' : 'none';
  $('event-filter').style.display = state.editorView === 'structured' ? '' : 'none';
}
function switchView(v) {
  if (v === state.editorView) return;
  if (v === 'raw') {
    // Build raw text from current events.
    const lines = state.events.map((e) => {
      if (e.obj != null) return JSON.stringify(e.obj);
      return e.text.replace(/\n/g, ' '); // keep invalid line as-is on one line
    });
    $('raw-editor').value = lines.join('\n') + '\n';
    validateRaw();
  } else {
    // Parse raw text back into events.
    if (!parseRawIntoEvents()) {
      toast('Raw JSONL has invalid lines — fix them before switching.', 'err');
      return;
    }
  }
  state.editorView = v;
  syncViewToggle();
}
function parseRawIntoEvents() {
  const lines = $('raw-editor').value.split('\n');
  const evs = [];
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    try {
      const obj = JSON.parse(t);
      evs.push({ uid: state.uidSeq++, obj, text: JSON.stringify(obj, null, 2),
        collapsed: true, dirty: true, error: null, editMode: 'form' });
    } catch { return false; }
  }
  state.events = evs;
  state._structurallyDirty = true;
  renderEvents();
  return true;
}
function validateRaw() {
  const lines = $('raw-editor').value.split('\n');
  let bad = 0, count = 0;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (!t) continue;
    count++;
    try { JSON.parse(t); } catch { bad++; }
  }
  const s = $('raw-status');
  if (bad) { s.textContent = `⚠ ${bad} invalid line(s) of ${count}`; s.className = 'raw-status err'; }
  else { s.textContent = `✓ ${count} valid events`; s.className = 'raw-status ok'; }
  $('btn-save').disabled = bad > 0;
}

/* ---------------- Breadcrumb ---------------- */
function renderBreadcrumb() {
  const bc = $('breadcrumb');
  bc.innerHTML = '';
  const root = el('span', 'crumb link', '~/.claude/projects');
  root.onclick = () => { loadProjects(); showEmpty(); };
  bc.appendChild(root);
  if (state.currentProject) {
    bc.appendChild(el('span', 'sep', '/'));
    const pc = el('span', 'crumb link', state.currentProject.displayPath);
    pc.title = state.currentProject.name;
    pc.onclick = () => openProject(state.currentProject);
    bc.appendChild(pc);
  }
  if (state.currentSession) {
    bc.appendChild(el('span', 'sep', '/'));
    bc.appendChild(el('span', 'crumb mono', state.currentSession.id.slice(0, 8) + '…'));
  }
}
function showEmpty() {
  state.currentSession = null;
  $('editor').hidden = true;
  $('empty-state').hidden = false;
  updateSaveState();
}

/* ---------------- Wire up ---------------- */
function init() {
  $('side-back').onclick = () => { state.filter = ''; $('side-filter').value = ''; loadProjects(); };
  $('side-filter').oninput = (e) => {
    state.filter = e.target.value;
    if (state.view === 'projects') renderProjects(); else renderSessions();
  };
  $('event-filter').oninput = (e) => { state.filter2 = e.target.value; renderEvents(); };
  $('btn-save').onclick = save;
  $('btn-reload').onclick = () => reloadSession(false);
  $('btn-add').onclick = addEvent;
  $('view-structured').onclick = () => switchView('structured');
  $('view-raw').onclick = () => switchView('raw');
  $('raw-editor').oninput = () => { state._structurallyDirty = true; validateRaw(); };

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 's') {
      e.preventDefault();
      if (!$('btn-save').disabled) save();
    }
  });
  window.addEventListener('beforeunload', (e) => {
    if (isDirty()) { e.preventDefault(); e.returnValue = ''; }
  });

  renderBreadcrumb();
  loadProjects();
}
init();
