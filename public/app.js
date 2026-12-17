/* TaskApp — a shared Trello-style board backed by Supabase.
 * No login, by design: everyone with the link edits the same boards.
 * Data lives in the kb_* tables; changes stream in over Supabase Realtime.
 */
(() => {
'use strict';

// ---------------------------------------------------------------- setup
const CFG = window.KB_CONFIG;
const sb = window.supabase.createClient(CFG.url, CFG.key, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const T = {
  members: 'kb_members', boards: 'kb_boards', lists: 'kb_lists',
  labels: 'kb_labels', cards: 'kb_cards', comments: 'kb_comments',
};
const KIND_BY_TABLE = Object.fromEntries(Object.entries(T).map(([k, v]) => [v, k]));
const S = { members: {}, boards: {}, lists: {}, labels: {}, cards: {}, comments: {} };

const BACKGROUNDS = {
  linen: ['#f1ede4', '#e7eae2', 'light'], mist: ['#e9eef1', '#dde6ec', 'light'],
  sage: ['#e6eee7', '#d8e5db', 'light'], blush: ['#f4ebe7', '#ede3ea', 'light'],
  forest: ['#2f6b4f', '#5c9a73'], ocean: ['#2d5d8a', '#4f8fc0'], sunset: ['#c8553d', '#e3a04f'],
  plum: ['#5b3f7a', '#9a6fb0'], berry: ['#a33b5c', '#d9708a'], mint: ['#2f8f86', '#6cc3a9'],
  sand: ['#a88450', '#d3b67f'], moss: ['#5a6b2f', '#93a858'], slate: ['#3b4a56', '#6b7f8e'],
  night: ['#1f2a35', '#3a4a5c'],
};
const COLORS = ['#4b9a6a', '#8bb34a', '#e0b23a', '#e07b3a', '#d0533f', '#d46a9f', '#8a5fb0', '#3d7fc4', '#3aa6c4', '#7d8a92'];
const PRIORITIES = [
  { k: 'none', name: 'None' }, { k: 'low', name: 'Low' }, { k: 'medium', name: 'Medium' },
  { k: 'high', name: 'High' }, { k: 'urgent', name: '🔥 Urgent' },
];
const PRIO_FACE = { urgent: '🔥 Urgent', high: '▲ High', medium: 'Medium', low: 'Low' };
const PRIO_RANK = { urgent: 4, high: 3, medium: 2, low: 1, none: 0 };
const EMOJIS = ['📋', '✅', '🚀', '🎯', '💡', '🛠️', '📈', '🎨', '📣', '💼', '🧪', '🗓️', '🏡', '⭐', '🔥', '📦'];
const TEMPLATES = {
  kanban: { name: 'Kanban — To Do · In Progress · Done', lists: ['To Do', 'In Progress', 'Done'] },
  review: { name: 'With review — Backlog · To Do · Doing · Review · Done', lists: ['Backlog', 'To Do', 'Doing', 'Review', 'Done'] },
  weekly: { name: 'Weekly — Mon to Fri', lists: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'] },
  empty: { name: 'Empty board', lists: [] },
};
const DEFAULT_LABELS = [['Bug', '#d0533f'], ['Feature', '#4b9a6a'], ['Design', '#8a5fb0'], ['Admin', '#e0b23a'], ['Idea', '#3d7fc4']];

const ui = {
  boardId: localStorage.getItem('kb_board'),
  view: localStorage.getItem('kb_view') || 'board',
  me: localStorage.getItem('kb_me'),
  search: '',
  filters: { members: new Set(), labels: new Set(), due: '', hideDone: false },
  addedBy: localStorage.getItem('kb_by') || '', // '' = everyone, 'me', or a member id
  openCardId: null,
  modal: null,            // 'card' | 'settings' | 'new-board'
  settingsTab: 'team',
  composer: null,         // { listId, text }
  editingList: null,      // { id, text }
  addingList: null,       // string while the add-list form is open
  editingBoardTitle: null,
  calMonth: null,
  tableSort: { key: 'list', dir: 1 },
  popover: null,
  dragging: false,
  needsRender: false,
  rendering: false,
  modalStale: false,
  loaded: false,
  rt: 'connecting',
  rtEverLive: false,
};

// ---------------------------------------------------------------- helpers
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID()
  : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16); }));
const color = (c, fallback = '#7d8a92') => (/^#[0-9a-f]{3,8}$/i.test(c || '') ? c : fallback);
const bgCss = (key) => { const b = BACKGROUNDS[key] || BACKGROUNDS.forest; return `linear-gradient(135deg, ${b[0]} 0%, ${b[1]} 100%)`; };
const byPos = (a, b) => (a.position - b.position) || (a.created_at < b.created_at ? -1 : 1);

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseYmd = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const todayYmd = () => ymd(new Date());
const daysUntil = (s) => Math.round((parseYmd(s) - parseYmd(todayYmd())) / 86400000);
const fmtDate = (s) => parseYmd(s).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
function ago(iso) {
  const s = (Date.now() - new Date(iso)) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)}d ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
function dueState(c) {
  if (!c.due_date) return null;
  if (c.done) return 'done';
  const d = daysUntil(c.due_date);
  if (d < 0) return 'overdue';
  if (d === 0) return 'today';
  if (d <= 2) return 'soon';
  return '';
}
const initials = (name) => (name || '?').trim().split(/\s+/).map((w) => [...w][0] || '').slice(0, 2).join('').toUpperCase() || '?';
const avatar = (m, cls = '') => (m
  ? `<span class="avatar ${cls}" style="background:${color(m.color)}" title="${esc(m.name)}">${esc(initials(m.name))}</span>`
  : `<span class="avatar empty ${cls}" title="Choose who you are">?</span>`);

const boardsSorted = () => Object.values(S.boards).filter((b) => !b.archived).sort(byPos);
const listsOf = (bid) => Object.values(S.lists).filter((l) => l.board_id === bid && !l.archived).sort(byPos);
const cardsOf = (lid) => Object.values(S.cards).filter((c) => c.list_id === lid && !c.archived).sort(byPos);
const labelsOf = (bid) => Object.values(S.labels).filter((l) => l.board_id === bid).sort(byPos);
const membersSorted = () => Object.values(S.members).sort(byPos);
const commentsOf = (cid) => Object.values(S.comments).filter((c) => c.card_id === cid).sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
const board = () => S.boards[ui.boardId];
const me = () => S.members[ui.me] || null;
// Who added a card: the teammate picked under "Who are you?" (not a login).
let nudgedMe = false;
function creatorId() {
  if (!ui.me && !nudgedMe) {
    nudgedMe = true;
    toast('Pick who you are so cards show who added them', '', { label: 'Pick me', fn: () => { const b = document.querySelector('[data-act="me"]'); if (b) b.click(); } });
  }
  return ui.me || null;
}
function addedByTarget() { return ui.addedBy === 'me' ? (ui.me || '__nobody__') : ui.addedBy; }
function addedBySelectHtml() {
  const opts = [['', "Everyone's cards"], ['me', 'Only mine']].concat(membersSorted().map((m) => [m.id, `Added by ${m.name}`]));
  return `<select class="by-select ${ui.addedBy ? 'on' : ''}" id="by-select" title="Show cards added by">${opts.map(([v, n]) => `<option value="${v}" ${ui.addedBy === v ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>`;
}
const lastPos = (rows) => (rows.length ? rows[rows.length - 1].position + 1024 : 1024);

function posBetween(prev, next) {
  if (prev == null && next == null) return 1024;
  if (prev == null) return next - 1024;
  if (next == null) return prev + 1024;
  return (prev + next) / 2;
}

// ---------------------------------------------------------------- persistence
let chain = Promise.resolve();
let pending = 0;
let writeError = false;
const debounced = new Map();
// Local edits not yet confirmed by the server. Remote rows (realtime echoes of
// earlier writes, or a full reload) get these re-applied on top so newer local
// edits never flicker back to older values.
const inflight = new Map(); // "kind:id" -> [patch, ...]
const pendingDeletes = new Set(); // "kind:id"

function trackPatch(kind, id, patch) {
  const key = `${kind}:${id}`;
  const arr = inflight.get(key) || [];
  arr.push(patch);
  inflight.set(key, arr);
  return () => {
    const a = inflight.get(key);
    if (!a) return;
    const i = a.indexOf(patch);
    if (i >= 0) a.splice(i, 1);
    if (!a.length) inflight.delete(key);
  };
}

function withLocalEdits(kind, row) {
  const key = `${kind}:${row.id}`;
  for (const p of inflight.get(key) || []) Object.assign(row, p);
  const pend = debounced.get(key);
  if (pend) Object.assign(row, pend.patch);
  return row;
}

function persist(makeQuery, done) {
  pending++;
  syncBadge();
  chain = chain.then(async () => {
    try {
      const { error } = await makeQuery();
      if (error) throw error;
      writeError = false;
    } catch (err) {
      writeError = true;
      console.error(err);
      toast(`Couldn't save: ${err.message || err}`, 'err', { label: 'Reload', fn: () => loadAll() });
    } finally {
      if (done) done();
      pending--;
      syncBadge();
    }
  });
  return chain;
}

function insertRow(kind, row) {
  const now = new Date().toISOString();
  const full = { id: uid(), created_at: now, ...row };
  if (kind === 'boards' || kind === 'lists' || kind === 'cards') full.updated_at = now;
  S[kind][full.id] = full;
  persist(() => sb.from(T[kind]).insert(full), trackPatch(kind, full.id, { ...full }));
  scheduleRender();
  return full;
}

function updateRow(kind, id, patch, { silent = false } = {}) {
  const r = S[kind][id];
  if (!r) return;
  Object.assign(r, patch);
  persist(() => sb.from(T[kind]).update(patch).eq('id', id), trackPatch(kind, id, { ...patch }));
  if (!silent) scheduleRender();
}

function debouncedUpdate(kind, id, patch, ms = 600) {
  const r = S[kind][id];
  if (!r) return;
  Object.assign(r, patch);
  const key = `${kind}:${id}`;
  const cur = debounced.get(key) || { patch: {} };
  clearTimeout(cur.t);
  Object.assign(cur.patch, patch);
  cur.t = setTimeout(() => {
    debounced.delete(key);
    persist(() => sb.from(T[kind]).update(cur.patch).eq('id', id), trackPatch(kind, id, cur.patch));
  }, ms);
  debounced.set(key, cur);
  syncBadge();
}

function flushDebounced() {
  for (const [key, cur] of debounced) {
    clearTimeout(cur.t);
    const [kind, id] = key.split(':');
    persist(() => sb.from(T[kind]).update(cur.patch).eq('id', id), trackPatch(kind, id, cur.patch));
  }
  debounced.clear();
}

function dropLocal(kind, id) {
  delete S[kind][id];
  if (kind === 'boards') {
    for (const k of ['lists', 'labels', 'cards']) for (const r of Object.values(S[k])) if (r.board_id === id) dropLocal(k, r.id);
  }
  if (kind === 'lists') for (const c of Object.values(S.cards)) if (c.list_id === id) dropLocal('cards', c.id);
  if (kind === 'cards') for (const c of Object.values(S.comments)) if (c.card_id === id) delete S.comments[c.id];
}

function deleteRow(kind, id) {
  dropLocal(kind, id);
  const key = `${kind}:${id}`;
  pendingDeletes.add(key);
  persist(() => sb.from(T[kind]).delete().eq('id', id), () => pendingDeletes.delete(key));
  scheduleRender();
}

async function loadAll() {
  const results = await Promise.all(Object.entries(T).map(async ([kind, table]) => {
    const { data, error } = await sb.from(table).select('*').limit(5000);
    if (error) throw error;
    return [kind, data];
  }));
  for (const [kind, rows] of results) {
    S[kind] = {};
    for (const r of rows) {
      if (pendingDeletes.has(`${kind}:${r.id}`)) continue;
      S[kind][r.id] = withLocalEdits(kind, r);
    }
  }
  ui.loaded = true;
  scheduleRender();
}

function subscribe() {
  let ch = sb.channel('kb-all');
  for (const table of Object.values(T)) {
    ch = ch.on('postgres_changes', { event: '*', schema: 'public', table }, onRemoteChange);
  }
  ch.subscribe((status) => {
    if (status === 'SUBSCRIBED') {
      const recovering = ui.rtEverLive && ui.rt !== 'live';
      ui.rt = 'live';
      ui.rtEverLive = true;
      if (recovering) loadAll().catch(() => {});
    } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
      ui.rt = 'down';
    }
    syncBadge();
  });
}

function onRemoteChange(p) {
  const kind = KIND_BY_TABLE[p.table];
  if (!kind) return;
  if (p.eventType === 'DELETE') {
    if (p.old && p.old.id) dropLocal(kind, p.old.id);
  } else {
    const row = p.new;
    if (pendingDeletes.has(`${kind}:${row.id}`)) return;
    S[kind][row.id] = withLocalEdits(kind, row);
  }
  scheduleRender();
}

// ---------------------------------------------------------------- render
let renderQueued = false;
let sortables = [];

function scheduleRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; render(); });
}

function ensureBoard() {
  const b = S.boards[ui.boardId];
  if (!b || b.archived) {
    const first = boardsSorted()[0];
    ui.boardId = first ? first.id : null;
  }
  if (ui.boardId) localStorage.setItem('kb_board', ui.boardId);
}

function render() {
  if (ui.dragging) { ui.needsRender = true; return; }
  ui.needsRender = false;
  ui.rendering = true;
  try {
    if (!ui.loaded) return;
    ensureBoard();
    renderSidebar();
    renderHeader();
    renderView();
    if (ui.modal === 'card') {
      if (!S.cards[ui.openCardId]) { closeModal(); toast('That card was deleted'); }
      else if (isTypingInModal()) ui.modalStale = true;
      else renderCardModal();
    }
  } finally {
    ui.rendering = false;
  }
}

function renderSidebar() {
  const counts = {};
  for (const c of Object.values(S.cards)) if (!c.archived && !c.done) counts[c.board_id] = (counts[c.board_id] || 0) + 1;
  $('#board-nav').innerHTML = boardsSorted().map((b) => `
    <button class="board-link ${b.id === ui.boardId ? 'active' : ''}" data-act="board" data-id="${b.id}">
      <span class="board-swatch" style="background:${bgCss(b.background)}">${esc(b.emoji)}</span>
      <span class="name">${esc(b.name)}</span>
      <span class="num">${counts[b.id] || ''}</span>
    </button>`).join('') || '<div class="hint" style="padding:6px 8px">No boards yet</div>';
  $('#team-avatars').innerHTML = membersSorted().map((m) => avatar(m)).join('');
  if (!$('#board-nav').sortable) {
    $('#board-nav').sortable = Sortable.create($('#board-nav'), {
      animation: 150, draggable: '.board-link', delayOnTouchOnly: true, delay: 150,
      onStart: () => { ui.dragging = true; },
      onEnd: () => {
        ui.dragging = false;
        $$('#board-nav .board-link').forEach((el, i) => {
          const b = S.boards[el.dataset.id];
          if (b && b.position !== (i + 1) * 1024) updateRow('boards', b.id, { position: (i + 1) * 1024 }, { silent: true });
        });
        render();
      },
    });
  }
}

function filterCount() {
  const f = ui.filters;
  return f.members.size + f.labels.size + (f.due ? 1 : 0) + (f.hideDone ? 1 : 0);
}

function renderHeader() {
  const b = board();
  const main = $('#main');
  const head = $('#board-header');
  const active = document.activeElement;
  const searchFocused = active && active.id === 'search';
  const selStart = searchFocused ? active.selectionStart : 0;

  if (!b) {
    main.classList.remove('board-bg', 'bg-light');
    head.innerHTML = `<button class="icon-btn menu-btn" data-act="toggle-sidebar" title="Menu">☰</button>
      <strong style="font-size:17px">TaskApp</strong>
      <div class="header-right">${syncHtml()}${themeBtnHtml()}</div>`;
    return;
  }
  main.classList.add('board-bg');
  main.classList.toggle('bg-light', !!(BACKGROUNDS[b.background] || [])[2] && !isDark());
  main.style.setProperty('--board-bg', bgCss(b.background));
  const fc = filterCount();
  const views = [['board', '▦ Board'], ['table', '☰ Table'], ['calendar', '📅 Calendar']];
  head.innerHTML = `
    <button class="icon-btn menu-btn" data-act="toggle-sidebar" title="Show boards">☰</button>
    ${ui.editingBoardTitle != null
    ? `<input class="board-title-input" id="board-title-input" value="${esc(ui.editingBoardTitle)}" maxlength="80">`
    : `<button class="board-title" data-act="edit-board-title" title="Rename board">${esc(b.emoji)} ${esc(b.name)}</button>`}
    <div class="view-switch">${views.map(([k, n]) => `<button class="${ui.view === k ? 'active' : ''}" data-act="view" data-view="${k}">${n}</button>`).join('')}</div>
    <div class="header-right">
      <label class="search-box" title="Search (press /)"><span>🔍</span><input id="search" placeholder="Search cards" value="${esc(ui.search)}" autocomplete="off"></label>
      ${addedBySelectHtml()}
      <button class="hdr-btn ${fc ? 'on' : ''}" data-act="filter">⚲ Filter${fc ? ` <span class="count">${fc}</span>` : ''}</button>
      <button class="me-btn" data-act="me" title="${me() ? `You are ${esc(me().name)}` : 'Who are you?'}">${avatar(me())}</button>
      ${syncHtml()}
      ${themeBtnHtml()}
      <button class="icon-btn" data-act="board-settings" title="Board settings">•••</button>
    </div>`;
  if (searchFocused) { const s = $('#search'); s.focus(); s.setSelectionRange(selStart, selStart); }
  const bt = $('#board-title-input');
  if (bt && active && active.id === 'board-title-input') {
    const at = Math.min(active.selectionStart || 0, bt.value.length);
    bt.focus();
    bt.setSelectionRange(at, at);
  }
  syncBadge();
}

function syncHtml() { return '<span class="sync busy" id="sync"><span class="txt">Connecting…</span></span>'; }

function syncBadge() {
  const el = $('#sync');
  if (!el) return;
  let cls; let txt; let tip;
  if (pending > 0 || debounced.size > 0) { cls = 'busy'; txt = 'Saving…'; tip = 'Saving your changes'; }
  else if (writeError) { cls = 'err'; txt = 'Save failed'; tip = 'The last change could not be saved. Reload to resync.'; }
  else if (ui.rt === 'live') { cls = 'ok'; txt = 'Live'; tip = 'Saved. Changes from teammates appear instantly.'; }
  else if (ui.rt === 'connecting') { cls = 'busy'; txt = 'Connecting…'; tip = 'Connecting to the database'; }
  else { cls = 'err'; txt = 'Reconnecting'; tip = 'Live updates paused; refreshing every 20 seconds'; }
  el.className = `sync ${cls}`;
  el.title = tip;
  el.querySelector('.txt').textContent = txt;
}

function cardMatches(c) {
  const f = ui.filters;
  if (ui.addedBy && c.created_by !== addedByTarget()) return false;
  if (f.hideDone && c.done) return false;
  if (f.members.size && !c.member_ids.some((m) => f.members.has(m))) return false;
  if (f.labels.size && !c.label_ids.some((l) => f.labels.has(l))) return false;
  if (f.due === 'overdue' && !(c.due_date && !c.done && daysUntil(c.due_date) < 0)) return false;
  if (f.due === 'week' && !(c.due_date && daysUntil(c.due_date) >= 0 && daysUntil(c.due_date) <= 7)) return false;
  if (f.due === 'none' && c.due_date) return false;
  if (ui.search) {
    const q = ui.search.toLowerCase();
    if (!`${c.title} ${c.description}`.toLowerCase().includes(q)) return false;
  }
  return true;
}

function renderView() {
  sortables.forEach((s) => s.destroy());
  sortables = [];
  const view = $('#view');
  const b = board();
  if (!b) {
    view.innerHTML = `<div class="empty-state"><div class="big">📋</div><h2>Create your first board</h2>
      <p>Boards hold lists, lists hold cards. Everyone with this link sees the same boards.</p>
      <button class="btn btn-primary" data-act="new-board">＋ New board</button></div>`;
    return;
  }
  if (ui.view === 'table') renderTable(b, view);
  else if (ui.view === 'calendar') renderCalendar(b, view);
  else renderBoard(b, view);
}

// ---------------------------------------------------------------- board view
function commentCounts() {
  const cc = {};
  for (const c of Object.values(S.comments)) cc[c.card_id] = (cc[c.card_id] || 0) + 1;
  return cc;
}

// ---------- Theme (per device; not a login) ----------
function isDark() { return document.documentElement.dataset.theme === 'dark'; }
function themeBtnHtml() {
  return `<button class="icon-btn theme-btn" data-act="toggle-theme" title="${isDark() ? 'Switch to light mode' : 'Switch to dark mode'}">${isDark() ? '☀️' : '🌙'}</button>`;
}
function syncThemeLink() {
  const t = $('#theme-btn'); if (t) t.textContent = isDark() ? '☀️ Light mode' : '🌙 Dark mode';
}
function setTheme(t) {
  document.documentElement.dataset.theme = t;
  localStorage.setItem('kb_theme', t);
  syncThemeLink(); render();
}

function titleHtml(t) {
  const m = /^([A-Z]{1,4}-?\d{1,5})\s+[·\-:]\s+(.+)$/.exec(t || '');
  return m ? `<span class="card-code">${esc(m[1])}</span>${esc(m[2])}` : esc(t);
}
function cardHtml(c, cc) {
  const labels = c.label_ids.map((id) => S.labels[id]).filter(Boolean).sort(byPos);
  const members = c.member_ids.map((id) => S.members[id]).filter(Boolean).sort(byPos);
  const cl = c.checklist || [];
  const clDone = cl.filter((i) => i.done).length;
  const ds = dueState(c);
  const badges = [];
  if (c.priority && c.priority !== 'none') badges.push(`<span class="badge prio prio-${c.priority}">${PRIO_FACE[c.priority]}</span>`);
  if (c.due_date) badges.push(`<span class="badge due ${ds}" title="Due ${esc(c.due_date)}">🕑 ${fmtDate(c.due_date)}</span>`);
  if (c.description && c.description.trim()) badges.push('<span class="badge" title="Has a description">≡</span>');
  if (cl.length) badges.push(`<span class="badge check ${clDone === cl.length ? 'complete' : ''}">☑ ${clDone}/${cl.length}</span>`);
  if (cc[c.id]) badges.push(`<span class="badge" title="Comments">💬 ${cc[c.id]}</span>`);
  const by = c.created_by && S.members[c.created_by];
  if (by) badges.push(`<span class="by-badge" title="Added by ${esc(by.name)}">by ${avatar(by, 'xs')}</span>`);
  if (members.length) badges.push(`<span class="avatar-stack">${members.map((m) => avatar(m, 'sm')).join('')}</span>`);
  return `
    <div class="card ${c.done ? 'done' : ''} ${c.cover ? 'has-cover' : ''}" data-card="${c.id}" data-act="open-card" data-id="${c.id}">
      ${c.cover ? `<div class="card-cover" style="background:${color(c.cover)}"></div>` : ''}
      ${labels.length ? `<div class="card-labels">${labels.map((l) => `<span class="lbl soft ${l.name ? '' : 'empty-name'}" style="--c:${color(l.color)}" title="${esc(l.name)}">${esc(l.name)}</span>`).join('')}</div>` : ''}
      <div class="card-title-row">
        <button class="done-toggle" data-act="toggle-done" data-id="${c.id}" title="${c.done ? 'Mark incomplete' : 'Mark complete'}">✓</button>
        <span class="card-title">${titleHtml(c.title)}</span>
      </div>
      <div class="card-badges">${badges.join('')}</div>
    </div>`;
}

function renderBoard(b, view) {
  const prevScroll = { left: view.scrollLeft, top: view.scrollTop, lists: {} };
  $$('.cards', view).forEach((el) => { prevScroll.lists[el.dataset.cards] = el.scrollTop; });
  const active = document.activeElement;
  const activeId = active && active.id;
  const caret = active && 'selectionStart' in active ? active.selectionStart : null;

  const cc = commentCounts();
  const filtering = filterCount() > 0 || !!ui.search || !!ui.addedBy;
  const lists = listsOf(b.id);
  const listHtml = (l) => {
    const cards = cardsOf(l.id);
    const vis = cards.filter(cardMatches);
    const editing = ui.editingList && ui.editingList.id === l.id;
    return `
      <div class="list" data-list="${l.id}">
        ${l.color ? `<div class="list-band" style="background:${color(l.color)}"></div>` : ''}
        <div class="list-head">
          ${editing
    ? `<input class="list-title-input" id="list-title-input" data-id="${l.id}" value="${esc(ui.editingList.text)}" maxlength="80">`
    : `<h3 class="list-title" data-act="edit-list" data-id="${l.id}" title="Click to rename, drag to move">${esc(l.name)}</h3>`}
          <span class="list-count">${filtering ? `${vis.length}/${cards.length}` : cards.length}</span>
          <button class="icon-btn" data-act="list-menu" data-id="${l.id}" title="List actions">•••</button>
        </div>
        <div class="cards" data-cards="${l.id}">${vis.map((c) => cardHtml(c, cc)).join('')}</div>
        ${ui.composer && ui.composer.listId === l.id
    ? `<div class="composer"><textarea id="composer-input" placeholder="Card title… (Enter to add, Esc to close)">${esc(ui.composer.text)}</textarea>
            <div class="composer-actions"><button class="btn btn-primary btn-sm" data-act="composer-submit">Add card</button>
            <button class="icon-btn" data-act="composer-close" title="Close">✕</button></div></div>`
    : `<button class="add-card-btn" data-act="add-card" data-id="${l.id}">＋ Add a card</button>`}
      </div>`;
  };
  view.innerHTML = `
    <div class="lists" id="lists">
      ${lists.map(listHtml).join('')}
      ${ui.addingList != null
    ? `<div class="add-list-form"><input id="add-list-input" placeholder="List name… (Enter to add)" value="${esc(ui.addingList)}" maxlength="80">
          <div class="composer-actions"><button class="btn btn-primary btn-sm" data-act="add-list-submit">Add list</button>
          <button class="icon-btn" data-act="add-list-close" title="Close">✕</button></div></div>`
    : `<button class="add-list" data-act="add-list">＋ Add ${lists.length ? 'another' : 'a'} list</button>`}
    </div>`;

  view.scrollLeft = prevScroll.left;
  view.scrollTop = prevScroll.top;
  $$('.cards', view).forEach((el) => { if (prevScroll.lists[el.dataset.cards]) el.scrollTop = prevScroll.lists[el.dataset.cards]; });
  const refocus = activeId && document.getElementById(activeId);
  if (refocus && (activeId === 'composer-input' || activeId === 'list-title-input' || activeId === 'add-list-input')) {
    refocus.focus();
    const at = caret == null ? refocus.value.length : Math.min(caret, refocus.value.length);
    refocus.setSelectionRange(at, at);
  }
  autosize($('#composer-input'));

  sortables.push(Sortable.create($('#lists'), {
    animation: 150, draggable: '.list', handle: '.list-head',
    filter: 'input,button', preventOnFilter: false,
    ghostClass: 'list-ghost', delayOnTouchOnly: true, delay: 150,
    onStart: dragStart,
    onEnd: (e) => {
      ui.dragging = false;
      if (e.oldIndex !== e.newIndex) {
        const ids = $$('#lists > .list').map((el) => el.dataset.list);
        placeInOrder('lists', ids, e.item.dataset.list);
      }
      render();
    },
  }));
  $$('.cards', view).forEach((el) => {
    sortables.push(Sortable.create(el, {
      group: 'cards', animation: 150,
      ghostClass: 'card-ghost', dragClass: 'card-drag',
      delayOnTouchOnly: true, delay: 120, fallbackTolerance: 4,
      onStart: dragStart,
      onEnd: (e) => {
        ui.dragging = false;
        if (e.from !== e.to || e.oldIndex !== e.newIndex) {
          const listId = e.to.dataset.cards;
          const ids = $$(':scope > .card', e.to).map((x) => x.dataset.card);
          placeInOrder('cards', ids, e.item.dataset.card, { list_id: listId });
        }
        render();
      },
    }));
  });
}

function dragStart() { ui.dragging = true; closePopover(); }

// Give `movedId` a position between its new neighbours in `ids`.
function placeInOrder(kind, ids, movedId, extra = {}) {
  const i = ids.indexOf(movedId);
  const prev = i > 0 ? S[kind][ids[i - 1]] : null;
  const next = i < ids.length - 1 ? S[kind][ids[i + 1]] : null;
  const p = prev ? prev.position : null;
  const n = next ? next.position : null;
  if (p != null && n != null && n - p < 1e-6) {
    ids.forEach((id, k) => updateRow(kind, id, { position: (k + 1) * 1024, ...(id === movedId ? extra : {}) }, { silent: true }));
  } else {
    updateRow(kind, movedId, { position: posBetween(p, n), ...extra }, { silent: true });
  }
}

function autosize(el) {
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = `${el.scrollHeight + 2}px`;
}

// ---------------------------------------------------------------- table view
function renderTable(b, view) {
  const lists = listsOf(b.id);
  const listIdx = Object.fromEntries(lists.map((l, i) => [l.id, i]));
  const rows = Object.values(S.cards).filter((c) => c.board_id === b.id && !c.archived && listIdx[c.list_id] != null && cardMatches(c));
  const { key, dir } = ui.tableSort;
  const cmp = {
    title: (a, c) => a.title.localeCompare(c.title),
    list: (a, c) => (listIdx[a.list_id] - listIdx[c.list_id]) || (a.position - c.position),
    priority: (a, c) => PRIO_RANK[c.priority] - PRIO_RANK[a.priority],
    due: (a, c) => (a.due_date || '9999') .localeCompare(c.due_date || '9999'),
    members: (a, c) => c.member_ids.length - a.member_ids.length,
    checklist: (a, c) => progress(a) - progress(c),
  }[key] || (() => 0);
  rows.sort((a, c) => cmp(a, c) * dir || (listIdx[a.list_id] - listIdx[c.list_id]) || (a.position - c.position));
  const th = (k, label) => `<th data-act="sort" data-key="${k}">${label} ${ui.tableSort.key === k ? `<span class="arrow">${dir > 0 ? '▲' : '▼'}</span>` : ''}</th>`;
  const cc = commentCounts();
  view.innerHTML = `
    <div class="table-wrap">
      <div class="row" style="margin-bottom:12px; flex-wrap:wrap">
        <input class="text-input" id="table-add-title" placeholder="＋ Quick add a card… (Enter)" style="max-width:340px">
        <select class="side-select" id="table-add-list" style="width:auto; margin:0">${lists.map((l) => `<option value="${l.id}">${esc(l.name)}</option>`).join('')}</select>
      </div>
      ${rows.length ? `
      <table class="tbl">
        <thead><tr>${th('title', 'Card')}${th('list', 'List')}<th>Labels</th>${th('members', 'Members')}${th('priority', 'Priority')}${th('due', 'Due')}${th('checklist', 'Checklist')}</tr></thead>
        <tbody>${rows.map((c) => {
    const labels = c.label_ids.map((id) => S.labels[id]).filter(Boolean).sort(byPos);
    const members = c.member_ids.map((id) => S.members[id]).filter(Boolean);
    const cl = c.checklist || [];
    const ds = dueState(c);
    return `<tr data-act="open-card" data-id="${c.id}">
            <td><span class="t-title ${c.done ? 'done' : ''}">${esc(c.title)}</span>${cc[c.id] ? ` <span class="muted">💬${cc[c.id]}</span>` : ''}</td>
            <td><select data-table-list="${c.id}">${lists.map((l) => `<option value="${l.id}" ${l.id === c.list_id ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select></td>
            <td>${labels.map((l) => `<span class="lbl soft" style="--c:${color(l.color)}">${esc(l.name)}</span>`).join(' ') || '<span class="muted">—</span>'}</td>
            <td>${members.length ? `<span class="avatar-stack">${members.map((m) => avatar(m, 'sm')).join('')}</span>` : '<span class="muted">—</span>'}</td>
            <td>${c.priority !== 'none' ? `<span class="badge prio prio-${c.priority}">${PRIO_FACE[c.priority]}</span>` : '<span class="muted">—</span>'}</td>
            <td>${c.due_date ? `<span class="badge due ${ds}">${fmtDate(c.due_date)}</span>` : '<span class="muted">—</span>'}</td>
            <td>${cl.length ? `<span class="mini-progress"><span class="bar"><i style="width:${Math.round(progress(c) * 100)}%"></i></span>${cl.filter((i) => i.done).length}/${cl.length}</span>` : '<span class="muted">—</span>'}</td>
          </tr>`;
  }).join('')}</tbody>
      </table>` : `<div class="empty-state" style="margin-top:20px"><div class="big">🔍</div><h2>No cards here</h2><p>${filterCount() || ui.search || ui.addedBy ? 'Nothing matches your search or filters.' : 'Add a card above to get started.'}</p></div>`}
    </div>`;
}
const progress = (c) => { const cl = c.checklist || []; return cl.length ? cl.filter((i) => i.done).length / cl.length : -1; };

// ---------------------------------------------------------------- calendar view
function renderCalendar(b, view) {
  if (!ui.calMonth) { const d = new Date(); ui.calMonth = new Date(d.getFullYear(), d.getMonth(), 1); }
  const m = ui.calMonth;
  const start = new Date(m);
  start.setDate(1 - ((m.getDay() + 6) % 7)); // back to Monday
  const end = new Date(m.getFullYear(), m.getMonth() + 1, 0);
  const days = [];
  for (let d = new Date(start); d <= end || days.length % 7; d.setDate(d.getDate() + 1)) days.push(new Date(d));
  const listIds = new Set(listsOf(b.id).map((l) => l.id));
  const cards = Object.values(S.cards).filter((c) => c.board_id === b.id && !c.archived && listIds.has(c.list_id) && cardMatches(c));
  const byDay = {};
  for (const c of cards) if (c.due_date) (byDay[c.due_date] = byDay[c.due_date] || []).push(c);
  const chip = (c) => {
    const lab = c.label_ids.map((id) => S.labels[id]).filter(Boolean).sort(byPos)[0];
    const edge = color(c.cover || (lab && lab.color) || '#9aa59e');
    return `<div class="chip ${c.done ? 'done' : ''} ${dueState(c) === 'overdue' ? 'overdue' : ''}" style="border-left-color:${edge}" data-act="open-card" data-id="${c.id}" data-card="${c.id}" title="${esc(c.title)}">${esc(c.title)}</div>`;
  };
  const today = todayYmd();
  const unscheduled = cards.filter((c) => !c.due_date).sort(byPos);
  view.innerHTML = `
    <div class="cal-wrap">
      <div class="cal">
        <div class="cal-head">
          <h2>${m.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</h2>
          <button class="btn btn-soft btn-sm" data-act="cal-prev">‹</button>
          <button class="btn btn-soft btn-sm" data-act="cal-today">Today</button>
          <button class="btn btn-soft btn-sm" data-act="cal-next">›</button>
          <span class="hint" style="margin:0 0 0 auto">Drag cards between days to reschedule</span>
        </div>
        <div class="cal-grid">
          ${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => `<div class="cal-dow">${d}</div>`).join('')}
          ${days.map((d) => {
    const key = ymd(d);
    const list = (byDay[key] || []).sort((a, c) => (a.done - c.done) || byPos(a, c));
    return `<div class="cal-day ${d.getMonth() !== m.getMonth() ? 'other' : ''} ${key === today ? 'today' : ''} ${d.getDay() % 6 === 0 ? 'weekend' : ''}">
              <div class="cal-num"><span>${d.getDate()}</span><button class="cal-add" data-act="cal-add" data-date="${key}" title="Add a card due this day">＋</button></div>
              <div class="cal-cards" data-date="${key}">${list.map(chip).join('')}</div>
            </div>`;
  }).join('')}
        </div>
      </div>
      <div class="unscheduled">
        <h3>No due date</h3>
        <p>Drag onto a day to schedule.</p>
        <div class="cal-cards" data-date="">${unscheduled.map(chip).join('') || ''}</div>
      </div>
    </div>`;
  $$('.cal-cards', view).forEach((el) => {
    sortables.push(Sortable.create(el, {
      group: 'cal', sort: false, animation: 120, ghostClass: 'card-ghost',
      delayOnTouchOnly: true, delay: 120, fallbackTolerance: 4,
      onStart: dragStart,
      onEnd: (e) => {
        ui.dragging = false;
        if (e.from !== e.to) updateRow('cards', e.item.dataset.card, { due_date: e.to.dataset.date || null }, { silent: true });
        render();
      },
    }));
  });
}

// ---------------------------------------------------------------- modals
function openModal(kind, html, cls = '') {
  closePopover();
  ui.modal = kind;
  $('#modal-root').innerHTML = `<div class="modal-backdrop" data-modal="${kind}"><div class="modal ${cls}" role="dialog" aria-modal="true">
    <button class="icon-btn modal-close" data-act="close-modal" title="Close (Esc)">✕</button>${html}</div></div>`;
}

function closeModal() {
  flushDebounced();
  closePopover();
  if (ui.modal === 'card' && location.hash) history.replaceState(null, '', location.pathname + location.search);
  ui.modal = null;
  ui.openCardId = null;
  ui.modalStale = false;
  $('#modal-root').innerHTML = '';
  scheduleRender();
}

function isTypingInModal() {
  const a = document.activeElement;
  return !!(a && a.closest && a.closest('#modal-root') && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && a.type === 'text')));
}

function openCard(id) {
  const c = S.cards[id];
  if (!c) return;
  if (c.board_id !== ui.boardId) { ui.boardId = c.board_id; scheduleRender(); }
  ui.openCardId = id;
  ui.modal = 'card';
  history.replaceState(null, '', `#card=${id}`);
  renderCardModal(true);
}

function renderCardModal(fresh = false) {
  const c = S.cards[ui.openCardId];
  if (!c) return;
  ui.modalStale = false;
  const backdrop = $('#modal-root .modal-backdrop');
  const scroll = backdrop && !fresh ? backdrop.scrollTop : 0;
  const active = document.activeElement;
  const focusKey = active && active.closest && active.closest('#modal-root') ? active.dataset.fk : null;
  const caret = focusKey && 'selectionStart' in active ? active.selectionStart : null;

  const b = S.boards[c.board_id];
  const lists = listsOf(c.board_id);
  const labels = labelsOf(c.board_id);
  const members = membersSorted();
  const cl = c.checklist || [];
  const clDone = cl.filter((i) => i.done).length;
  const comments = commentsOf(c.id);
  const ds = dueState(c);

  const html = `
    ${c.cover ? `<div class="modal-cover" style="background:${color(c.cover)}"></div>` : ''}
    <div class="modal-body">
      <div class="card-modal-head">
        <span class="ico">🗂️</span>
        <div style="flex:1; min-width:0">
          <textarea class="title-input" id="card-title" data-fk="title" rows="1" maxlength="300">${esc(c.title)}</textarea>
          <div class="in-list">in list <select id="card-list" data-fk="list">${lists.map((l) => `<option value="${l.id}" ${l.id === c.list_id ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select>
            ${c.done ? '<span class="done-pill">✓ Complete</span>' : ''}
            ${c.due_date ? `<span class="badge due ${ds}" style="margin-left:6px">🕑 Due ${fmtDate(c.due_date)}</span>` : ''}
          </div>
        </div>
      </div>
      <div class="card-grid">
        <div class="card-main">
          <div class="section">
            <div class="section-title">📝 Description <span class="grow"></span><span class="saved-hint" id="desc-hint"></span></div>
            <textarea class="desc-input" id="card-desc" data-fk="desc" placeholder="Add more detail, links, notes…">${esc(c.description)}</textarea>
          </div>
          <div class="section">
            <div class="section-title">☑️ Checklist</div>
            ${cl.length ? `<div class="progress"><span>${Math.round((clDone / cl.length) * 100)}%</span><span class="bar"><i style="width:${(clDone / cl.length) * 100}%"></i></span></div>` : ''}
            ${cl.map((it) => `
              <div class="check-item ${it.done ? 'done' : ''}">
                <input type="checkbox" data-cl-check="${esc(it.id)}" ${it.done ? 'checked' : ''}>
                <input type="text" data-cl-text="${esc(it.id)}" data-fk="cl-${esc(it.id)}" value="${esc(it.text)}">
                <button class="icon-btn" data-act="cl-del" data-item="${esc(it.id)}" title="Remove item">✕</button>
              </div>`).join('')}
            <div class="check-add"><input id="cl-add" data-fk="cl-add" placeholder="Add an item… (Enter)"><button class="btn btn-soft btn-sm" data-act="cl-add">Add</button></div>
          </div>
          <div class="section">
            <div class="section-title">💬 Comments</div>
            <div class="comment-box">
              <textarea id="comment-input" data-fk="comment" placeholder="Write a comment… (Ctrl+Enter to save)"></textarea>
              <div class="comment-meta">Posting as
                <select id="comment-as"><option value="">Choose…</option>${members.map((m) => `<option value="${m.id}" ${m.id === ui.me ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select>
                <span style="flex:1"></span>
                <button class="btn btn-primary btn-sm" data-act="add-comment">Save</button>
              </div>
            </div>
            ${comments.map((cm) => {
    const who = S.members[cm.member_id];
    return `<div class="comment">${avatar(who)}
                <div class="comment-main">
                  <div class="comment-head">${esc(who ? who.name : 'Someone')}<span class="time" title="${esc(new Date(cm.created_at).toLocaleString())}">${ago(cm.created_at)}</span></div>
                  <div class="comment-text">${esc(cm.body)}</div>
                  <button class="comment-del" data-act="del-comment" data-id="${cm.id}">Delete</button>
                </div></div>`;
  }).join('')}
          </div>
        </div>
        <div class="card-side">
          <div class="side-block"><div class="side-title">Members</div>
            <div class="toggle-grid">${members.map((m) => `<button class="member-toggle ${c.member_ids.includes(m.id) ? 'on' : ''}" data-act="toggle-member" data-id="${m.id}" title="${esc(m.name)}">${avatar(m, 'lg')}</button>`).join('')}</div>
          </div>
          <div class="side-block"><div class="side-title">Labels</div>
            <div class="toggle-grid">${labels.map((l) => `<button class="label-toggle ${c.label_ids.includes(l.id) ? 'on' : ''}" style="background:${color(l.color)}" data-act="toggle-label" data-id="${l.id}">${esc(l.name)}</button>`).join('')}
            <button class="btn btn-ghost btn-sm" data-act="edit-labels">✎ Edit</button></div>
          </div>
          <div class="side-block"><div class="side-title">Priority</div>
            <div class="seg">${PRIORITIES.map((p) => `<button class="${c.priority === p.k ? 'on' : ''}" data-act="set-priority" data-k="${p.k}">${p.name}</button>`).join('')}</div>
          </div>
          <div class="side-block"><div class="side-title">Dates</div>
            <div class="date-row"><label>Start</label><input type="date" data-date-field="start_date" value="${esc(c.start_date || '')}">${c.start_date ? '<button class="icon-btn" data-act="clear-date" data-field="start_date" title="Clear">✕</button>' : ''}</div>
            <div class="date-row"><label>Due</label><input type="date" data-date-field="due_date" value="${esc(c.due_date || '')}">${c.due_date ? '<button class="icon-btn" data-act="clear-date" data-field="due_date" title="Clear">✕</button>' : ''}</div>
          </div>
          <div class="side-block"><div class="side-title">Cover</div>
            <div class="swatches"><button class="swatch none ${c.cover ? '' : 'on'}" data-act="set-cover" data-color="" title="No cover">⌀</button>
            ${COLORS.map((col) => `<button class="swatch ${c.cover === col ? 'on' : ''}" style="background:${col}" data-act="set-cover" data-color="${col}"></button>`).join('')}</div>
          </div>
          <div class="side-block"><div class="side-title">Move to board</div>
            <select class="side-select" id="card-board">${boardsSorted().map((x) => `<option value="${x.id}" ${x.id === c.board_id ? 'selected' : ''}>${esc(x.emoji)} ${esc(x.name)}</option>`).join('')}</select>
          </div>
          <div class="side-block"><div class="side-title">Actions</div>
            <div class="actions">
              <button class="btn ${c.done ? 'btn-soft' : 'btn-primary'} btn-block" data-act="modal-toggle-done">${c.done ? '↺ Mark incomplete' : '✓ Mark complete'}</button>
              <button class="btn btn-soft btn-block" data-act="duplicate-card">⧉ Duplicate</button>
              <button class="btn btn-soft btn-block" data-act="copy-link">🔗 Copy link</button>
              <button class="btn btn-soft btn-block" data-act="archive-card">🗄 Archive</button>
              <button class="btn btn-danger btn-block" data-act="delete-card">🗑 Delete</button>
            </div>
          </div>
          <div class="hint">${c.created_by && S.members[c.created_by] ? `Added by <b>${esc(S.members[c.created_by].name)}</b> · ` : 'Added '}${ago(c.created_at)} · ${esc(b ? b.name : '')}</div>
        </div>
      </div>
    </div>`;

  if (fresh || !backdrop) {
    openModal('card', html);
  } else {
    backdrop.querySelector('.modal').innerHTML = `<button class="icon-btn modal-close" data-act="close-modal" title="Close (Esc)">✕</button>${html}`;
    backdrop.scrollTop = scroll;
  }
  ui.modal = 'card';
  autosize($('#card-title'));
  autosize($('#card-desc'));
  if (focusKey) {
    const el = $(`#modal-root [data-fk="${CSS.escape(focusKey)}"]`);
    if (el) {
      el.focus();
      if (caret != null && el.setSelectionRange) { const at = Math.min(caret, el.value.length); el.setSelectionRange(at, at); }
    }
  }
}

function refreshModal() { if (ui.modal === 'card') renderCardModal(); }

// ---------------------------------------------------------------- settings / new board
function openSettings(tab = ui.settingsTab) {
  ui.settingsTab = tab;
  const b = board();
  const tabs = [['team', '👥 Team'], ...(b ? [['board', '🎨 Board'], ['archive', '🗄 Archive']] : [])];
  let body = '';
  if (tab === 'team') {
    body = `<p class="hint">No logins — everyone uses the same link. Teammates are just names for assigning cards and signing comments. Click a colour to change it.</p>
      ${membersSorted().map((m) => `
        <div class="member-row">
          ${avatar(m, 'lg')}
          <input class="text-input" data-member-name="${m.id}" value="${esc(m.name)}" maxlength="40" placeholder="Name">
          <input type="color" data-member-color="${m.id}" value="${color(m.color)}" title="Colour">
          <button class="icon-btn" data-act="remove-member" data-id="${m.id}" title="Remove teammate">🗑</button>
        </div>`).join('')}
      <button class="btn btn-soft" data-act="add-member">＋ Add teammate</button>`;
  } else if (tab === 'board' && b) {
    body = `
      <div class="field"><label>Board name</label><input class="text-input" data-board-name="${b.id}" value="${esc(b.name)}" maxlength="80"></div>
      <div class="field"><label>Icon</label>
        <div class="emoji-row">${EMOJIS.map((e) => `<button class="${b.emoji === e ? 'on' : ''}" data-act="set-emoji" data-emoji="${e}">${e}</button>`).join('')}
        <input class="text-input" data-board-emoji="${b.id}" value="${esc(b.emoji)}" maxlength="4" style="width:64px; text-align:center" title="Or type any emoji"></div></div>
      <div class="field"><label>Background</label>
        <div class="swatches">${Object.keys(BACKGROUNDS).map((k) => `<button class="swatch wide ${b.background === k ? 'on' : ''}" style="background:${bgCss(k)}" data-act="set-bg" data-bg="${k}" title="${k}"></button>`).join('')}</div></div>
      <div class="field"><label>Labels</label>
        ${labelsOf(b.id).map((l) => `
          <div class="label-row">
            <span class="lbl" style="background:${color(l.color)}; min-width:28px; height:28px"></span>
            <input class="text-input" data-label-name="${l.id}" value="${esc(l.name)}" maxlength="40" placeholder="Label name">
            <div class="color-pick">${COLORS.map((col) => `<button class="${l.color === col ? 'on' : ''}" style="background:${col}" data-act="label-color" data-id="${l.id}" data-color="${col}"></button>`).join('')}</div>
            <button class="icon-btn" data-act="remove-label" data-id="${l.id}" title="Delete label">🗑</button>
          </div>`).join('')}
        <button class="btn btn-soft btn-sm" data-act="add-label">＋ Add label</button>
      </div>
      <div class="danger-zone"><button class="btn btn-danger" data-act="delete-board">🗑 Delete this board</button>
        <span class="hint" style="margin-left:8px">Removes all its lists and cards for everyone.</span></div>`;
  } else if (tab === 'archive' && b) {
    const arch = Object.values(S.cards).filter((c) => c.board_id === b.id && c.archived).sort((a, c) => (a.updated_at < c.updated_at ? 1 : -1));
    body = `<p class="hint">Archived cards are hidden from the board but can be restored any time.</p>
      ${arch.map((c) => `<div class="archived-item"><span class="t">${esc(c.title)}</span><span class="l">${esc((S.lists[c.list_id] || {}).name || '')}</span>
        <button class="btn btn-soft btn-sm" data-act="restore-card" data-id="${c.id}">Restore</button>
        <button class="btn btn-danger btn-sm" data-act="purge-card" data-id="${c.id}">Delete</button></div>`).join('') || '<p class="hint">Nothing archived.</p>'}`;
  }
  const html = `<div class="modal-body"><h2>Settings</h2>
    <div class="tabs">${tabs.map(([k, n]) => `<button class="${tab === k ? 'on' : ''}" data-act="settings-tab" data-tab="${k}">${n}</button>`).join('')}</div>
    ${body}</div>`;
  const existing = $('#modal-root .modal-backdrop[data-modal="settings"]');
  if (existing) {
    const scroll = existing.scrollTop;
    existing.querySelector('.modal').innerHTML = `<button class="icon-btn modal-close" data-act="close-modal" title="Close (Esc)">✕</button>${html}`;
    existing.scrollTop = scroll;
  } else {
    openModal('settings', html, 'wide');
  }
}

function openNewBoard() {
  const draft = { emoji: '📋', bg: Object.keys(BACKGROUNDS)[Math.floor(Math.random() * 6)], template: 'kanban' };
  ui.newBoard = draft;
  const html = `<div class="modal-body"><h2>New board</h2>
    <div class="field"><label>Name</label><input class="text-input" id="nb-name" placeholder="e.g. Marketing, Sprint 12, Home projects" maxlength="80"></div>
    <div class="field"><label>Icon</label><div class="emoji-row" id="nb-emoji">${EMOJIS.map((e) => `<button class="${e === draft.emoji ? 'on' : ''}" data-act="nb-emoji" data-emoji="${e}">${e}</button>`).join('')}</div></div>
    <div class="field"><label>Background</label><div class="swatches" id="nb-bg">${Object.keys(BACKGROUNDS).map((k) => `<button class="swatch wide ${k === draft.bg ? 'on' : ''}" style="background:${bgCss(k)}" data-act="nb-bg" data-bg="${k}"></button>`).join('')}</div></div>
    <div class="field"><label>Start with</label><select class="side-select" id="nb-template">${Object.entries(TEMPLATES).map(([k, t]) => `<option value="${k}">${esc(t.name)}</option>`).join('')}</select></div>
    <div class="modal-foot"><button class="btn btn-ghost" data-act="close-modal">Cancel</button><button class="btn btn-primary" data-act="nb-create">Create board</button></div>
  </div>`;
  openModal('new-board', html, 'narrow');
  setTimeout(() => $('#nb-name') && $('#nb-name').focus(), 30);
}

function createBoard() {
  const name = ($('#nb-name').value || '').trim();
  if (!name) { $('#nb-name').focus(); toast('Give the board a name'); return; }
  const d = ui.newBoard;
  const tpl = TEMPLATES[$('#nb-template').value] || TEMPLATES.kanban;
  const b = insertRow('boards', { name, emoji: d.emoji, background: d.bg, position: lastPos(boardsSorted()), archived: false });
  tpl.lists.forEach((n, i) => insertRow('lists', { board_id: b.id, name: n, color: null, position: (i + 1) * 1024, archived: false }));
  DEFAULT_LABELS.forEach(([n, col], i) => insertRow('labels', { board_id: b.id, name: n, color: col, position: (i + 1) * 1024 }));
  ui.boardId = b.id;
  ui.view = 'board';
  localStorage.setItem('kb_view', 'board');
  closeModal();
  if (!tpl.lists.length) { ui.addingList = ''; scheduleRender(); setTimeout(() => $('#add-list-input') && $('#add-list-input').focus(), 60); }
}

// ---------------------------------------------------------------- popovers
function openPopover(anchor, renderFn, onAct) {
  closePopover();
  const el = document.createElement('div');
  el.className = 'popover';
  $('#popover-root').appendChild(el);
  ui.popover = { el, anchor, renderFn, onAct };
  refreshPopover();
  const r = anchor.getBoundingClientRect();
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  let left = Math.min(r.left, window.innerWidth - w - 8);
  let top = r.bottom + 6;
  if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 6);
  left = Math.max(8, left);
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
}
function refreshPopover() { if (ui.popover) ui.popover.el.innerHTML = ui.popover.renderFn(); }
function closePopover() { if (ui.popover) { ui.popover.el.remove(); ui.popover = null; } }

function filterPopover() {
  const f = ui.filters;
  const b = board();
  const item = (on, act, attrs, inner) => `<button class="pop-item ${on ? 'on' : ''}" data-pact="${act}" ${attrs}>${inner}${on ? '<span class="check">✓</span>' : ''}</button>`;
  return `<h4>Filter cards</h4>
    <div class="pop-section"><div class="side-title">Members</div>
      ${membersSorted().map((m) => item(f.members.has(m.id), 'fm', `data-id="${m.id}"`, `${avatar(m, 'sm')} ${esc(m.name)}${m.id === ui.me ? ' <span class="hint" style="margin:0">(you)</span>' : ''}`)).join('')}</div>
    <div class="pop-section"><div class="side-title">Labels</div>
      ${b ? labelsOf(b.id).map((l) => item(f.labels.has(l.id), 'fl', `data-id="${l.id}"`, `<span class="lbl" style="background:${color(l.color)}">${esc(l.name) || '&nbsp;'}</span>`)).join('') : ''}</div>
    <div class="pop-section"><div class="side-title">Due</div>
      ${[['', 'Any time'], ['overdue', '⚠ Overdue'], ['week', 'Due in the next 7 days'], ['none', 'No due date']].map(([k, n]) => item(f.due === k, 'fd', `data-k="${k}"`, n)).join('')}</div>
    <div class="pop-section">${item(f.hideDone, 'fh', '', 'Hide completed cards')}</div>
    <div class="pop-sep"></div>
    <button class="btn btn-soft btn-sm" data-pact="fclear" style="width:100%; justify-content:center">Clear all filters</button>`;
}
function onFilterAct(act, el) {
  const f = ui.filters;
  const toggle = (set, id) => (set.has(id) ? set.delete(id) : set.add(id));
  if (act === 'fm') toggle(f.members, el.dataset.id);
  if (act === 'fl') toggle(f.labels, el.dataset.id);
  if (act === 'fd') f.due = el.dataset.k;
  if (act === 'fh') f.hideDone = !f.hideDone;
  if (act === 'fclear') { f.members.clear(); f.labels.clear(); f.due = ''; f.hideDone = false; ui.search = ''; ui.addedBy = ''; localStorage.removeItem('kb_by'); }
  refreshPopover();
  renderHeader();
  renderView();
}

function mePopover() {
  return `<h4>Who are you?</h4>
    <p class="hint" style="text-align:center">Not a login — just so your comments show your name on this device.</p>
    ${membersSorted().map((m) => `<button class="pop-item ${m.id === ui.me ? 'on' : ''}" data-pact="me" data-id="${m.id}">${avatar(m, 'sm')} ${esc(m.name)}${m.id === ui.me ? '<span class="check">✓</span>' : ''}</button>`).join('')}
    <div class="pop-sep"></div>
    ${ui.me ? `<button class="pop-item" data-pact="my-cards">🔎 Show only my cards</button>` : ''}
    <button class="pop-item" data-pact="team">⚙ Edit team names</button>`;
}
function onMeAct(act, el) {
  if (act === 'me') { setMe(el.dataset.id); closePopover(); }
  if (act === 'my-cards') { ui.filters.members = new Set([ui.me]); closePopover(); render(); }
  if (act === 'team') { closePopover(); openSettings('team'); }
}
function setMe(id) {
  ui.me = id || null;
  if (ui.me) localStorage.setItem('kb_me', ui.me); else localStorage.removeItem('kb_me');
  renderHeader();
}

function listPopover(listId) {
  const l = S.lists[listId];
  if (!l) return '';
  return `<h4>${esc(l.name)}</h4>
    <button class="pop-item" data-pact="lp-add">＋ Add a card</button>
    <button class="pop-item" data-pact="lp-rename">✎ Rename list</button>
    <div class="pop-sep"></div>
    <div class="side-title" style="padding:4px 8px 2px">List colour</div>
    <div class="swatches" style="padding:4px 8px 8px"><button class="swatch none ${l.color ? '' : 'on'}" data-pact="lp-color" data-color="" title="None">⌀</button>
      ${COLORS.map((c) => `<button class="swatch ${l.color === c ? 'on' : ''}" style="background:${c}" data-pact="lp-color" data-color="${c}"></button>`).join('')}</div>
    <div class="pop-sep"></div>
    <div class="side-title" style="padding:4px 8px 2px">Sort cards by</div>
    <button class="pop-item" data-pact="lp-sort" data-k="due">🕑 Due date</button>
    <button class="pop-item" data-pact="lp-sort" data-k="priority">🔥 Priority</button>
    <button class="pop-item" data-pact="lp-sort" data-k="title">A→Z Title</button>
    <div class="pop-sep"></div>
    <button class="pop-item" data-pact="lp-archive-done">🗄 Archive completed cards</button>
    <button class="pop-item danger" data-pact="lp-delete">🗑 Delete list</button>`;
}
function onListAct(act, el, listId) {
  const l = S.lists[listId];
  if (!l) return closePopover();
  if (act === 'lp-add') { closePopover(); openComposer(listId); }
  if (act === 'lp-rename') { closePopover(); startEditList(listId); }
  if (act === 'lp-color') { updateRow('lists', listId, { color: el.dataset.color || null }); refreshPopover(); }
  if (act === 'lp-sort') {
    const k = el.dataset.k;
    const cards = cardsOf(listId).slice();
    const cmp = {
      due: (a, b) => (a.due_date || '9999').localeCompare(b.due_date || '9999'),
      priority: (a, b) => PRIO_RANK[b.priority] - PRIO_RANK[a.priority],
      title: (a, b) => a.title.localeCompare(b.title),
    }[k];
    cards.sort((a, b) => cmp(a, b) || byPos(a, b)).forEach((c, i) => updateRow('cards', c.id, { position: (i + 1) * 1024 }, { silent: true }));
    closePopover();
    render();
  }
  if (act === 'lp-archive-done') {
    const done = cardsOf(listId).filter((c) => c.done);
    done.forEach((c) => updateRow('cards', c.id, { archived: true }, { silent: true }));
    closePopover();
    render();
    toast(done.length ? `Archived ${done.length} completed card${done.length > 1 ? 's' : ''}` : 'No completed cards in this list');
  }
  if (act === 'lp-delete') {
    const n = cardsOf(listId).length;
    closePopover();
    if (confirm(`Delete the list "${l.name}"${n ? ` and its ${n} card${n > 1 ? 's' : ''}` : ''}? This can't be undone.`)) deleteRow('lists', listId);
  }
}

function calAddPopover(date) {
  const lists = listsOf(ui.boardId);
  return `<h4>New card due ${fmtDate(date)}</h4>
    ${lists.length ? `<input class="text-input" id="cal-add-title" placeholder="Card title…" style="margin-bottom:8px">
    <select class="side-select" id="cal-add-list">${lists.map((l) => `<option value="${l.id}">${esc(l.name)}</option>`).join('')}</select>
    <button class="btn btn-primary btn-sm" data-pact="cal-create" data-date="${date}" style="width:100%; justify-content:center">Add card</button>`
    : '<p class="hint">Add a list to this board first.</p>'}`;
}

// ---------------------------------------------------------------- actions
function openComposer(listId) {
  ui.composer = { listId, text: '' };
  ui.addingList = null;
  render();
  const el = $('#composer-input');
  if (el) { el.focus(); el.scrollIntoView({ block: 'nearest' }); }
}
function submitComposer() {
  const comp = ui.composer;
  if (!comp) return;
  const title = comp.text.trim();
  if (!title) { $('#composer-input') && $('#composer-input').focus(); return; }
  const l = S.lists[comp.listId];
  if (!l) { ui.composer = null; render(); return; }
  insertRow('cards', {
    board_id: l.board_id, list_id: l.id, title, description: '', position: lastPos(cardsOf(l.id)),
    start_date: null, due_date: null, priority: 'none', cover: null, label_ids: [], member_ids: [], checklist: [], done: false, archived: false, created_by: creatorId(),
  });
  comp.text = '';
  render();
  const el = $('#composer-input');
  if (el) { el.value = ''; el.focus(); el.scrollIntoView({ block: 'nearest' }); }
  const cardsEl = $(`.cards[data-cards="${l.id}"]`);
  if (cardsEl) cardsEl.scrollTop = cardsEl.scrollHeight;
}
function closeComposer() { ui.composer = null; render(); }

function startEditList(id) {
  const l = S.lists[id];
  if (!l) return;
  ui.editingList = { id, text: l.name };
  render();
  const el = $('#list-title-input');
  if (el) { el.focus(); el.select(); }
}
function commitEditList(save = true) {
  const e = ui.editingList;
  if (!e) return;
  ui.editingList = null;
  const name = e.text.trim();
  if (save && name && S.lists[e.id] && S.lists[e.id].name !== name) updateRow('lists', e.id, { name });
  render();
}

function submitAddList() {
  const name = (ui.addingList || '').trim();
  if (!name) return;
  insertRow('lists', { board_id: ui.boardId, name, color: null, position: lastPos(listsOf(ui.boardId)), archived: false });
  ui.addingList = '';
  render();
  const el = $('#add-list-input');
  if (el) { el.focus(); el.scrollIntoView({ inline: 'end', block: 'nearest' }); }
  $('#view').scrollLeft = $('#view').scrollWidth;
}

function commitBoardTitle(save = true) {
  const t = ui.editingBoardTitle;
  if (t == null) return;
  ui.editingBoardTitle = null;
  const name = t.trim();
  if (save && name && board() && board().name !== name) updateRow('boards', ui.boardId, { name });
  render();
}

function moveCardToBoard(cardId, boardId) {
  const c = S.cards[cardId];
  if (!c || c.board_id === boardId) return;
  const lists = listsOf(boardId);
  if (!lists.length) { toast('That board has no lists yet'); refreshModal(); return; }
  const target = labelsOf(boardId);
  const labelIds = c.label_ids.map((id) => S.labels[id]).filter(Boolean)
    .map((l) => (target.find((t) => t.name.toLowerCase() === l.name.toLowerCase()) || {}).id).filter(Boolean);
  updateRow('cards', cardId, { board_id: boardId, list_id: lists[0].id, position: lastPos(cardsOf(lists[0].id)), label_ids: labelIds });
  const bName = S.boards[boardId].name;
  closeModal();
  toast(`Moved to ${bName}`, '', { label: 'Open', fn: () => { ui.boardId = boardId; openCard(cardId); render(); } });
}

function setChecklist(cardId, fn) {
  const c = S.cards[cardId];
  if (!c) return;
  const next = fn((c.checklist || []).map((i) => ({ ...i })));
  updateRow('cards', cardId, { checklist: next }, { silent: true });
  refreshModal();
  renderView();
}

const ACTIONS = {
  'toggle-theme': () => setTheme(isDark() ? 'light' : 'dark'),
  'toggle-sidebar': () => {
    if (window.innerWidth <= 860) document.body.classList.toggle('sidebar-open');
    else document.body.classList.toggle('sidebar-collapsed');
  },
  board: (el) => {
    ui.boardId = el.dataset.id;
    ui.composer = null; ui.editingList = null; ui.addingList = null; ui.editingBoardTitle = null;
    ui.filters.labels.clear();
    document.body.classList.remove('sidebar-open');
    render();
    $('#view').scrollLeft = 0;
  },
  'new-board': openNewBoard,
  view: (el) => { ui.view = el.dataset.view; localStorage.setItem('kb_view', ui.view); render(); },
  'edit-board-title': () => {
    ui.editingBoardTitle = board().name;
    render();
    const el = $('#board-title-input');
    if (el) { el.focus(); el.select(); }
  },
  filter: (el) => openPopover(el, filterPopover, onFilterAct),
  me: (el) => openPopover(el, mePopover, onMeAct),
  'board-settings': () => openSettings('board'),
  settings: () => openSettings('team'),
  'open-card': (el, e) => {
    if (e.target.closest('select, input, button:not([data-act="open-card"])')) return;
    openCard(el.dataset.id);
  },
  'toggle-done': (el) => { const c = S.cards[el.dataset.id]; if (c) updateRow('cards', c.id, { done: !c.done }); },
  'add-card': (el) => openComposer(el.dataset.id),
  'composer-submit': submitComposer,
  'composer-close': closeComposer,
  'edit-list': (el) => startEditList(el.dataset.id),
  'list-menu': (el) => { const id = el.dataset.id; openPopover(el, () => listPopover(id), (act, x) => onListAct(act, x, id)); },
  'add-list': () => {
    ui.addingList = ''; ui.composer = null;
    render();
    const el = $('#add-list-input');
    if (el) { el.focus(); el.scrollIntoView({ inline: 'end', block: 'nearest' }); }
  },
  'add-list-submit': submitAddList,
  'add-list-close': () => { ui.addingList = null; render(); },
  sort: (el) => {
    const k = el.dataset.key;
    ui.tableSort = ui.tableSort.key === k ? { key: k, dir: -ui.tableSort.dir } : { key: k, dir: 1 };
    renderView();
  },
  'cal-prev': () => { ui.calMonth = new Date(ui.calMonth.getFullYear(), ui.calMonth.getMonth() - 1, 1); renderView(); },
  'cal-next': () => { ui.calMonth = new Date(ui.calMonth.getFullYear(), ui.calMonth.getMonth() + 1, 1); renderView(); },
  'cal-today': () => { ui.calMonth = null; renderView(); },
  'cal-add': (el) => {
    const date = el.dataset.date;
    openPopover(el, () => calAddPopover(date), (act, x) => {
      if (act !== 'cal-create') return;
      const title = ($('#cal-add-title').value || '').trim();
      if (!title) { $('#cal-add-title').focus(); return; }
      const l = S.lists[$('#cal-add-list').value];
      insertRow('cards', {
        board_id: l.board_id, list_id: l.id, title, description: '', position: lastPos(cardsOf(l.id)),
        start_date: null, due_date: x.dataset.date, priority: 'none', cover: null, label_ids: [], member_ids: [], checklist: [], done: false, archived: false, created_by: creatorId(),
      });
      closePopover();
    });
    setTimeout(() => $('#cal-add-title') && $('#cal-add-title').focus(), 20);
  },

  // modal
  'close-modal': closeModal,
  'toggle-member': (el) => {
    const c = S.cards[ui.openCardId];
    const id = el.dataset.id;
    updateRow('cards', c.id, { member_ids: c.member_ids.includes(id) ? c.member_ids.filter((x) => x !== id) : [...c.member_ids, id] });
  },
  'toggle-label': (el) => {
    const c = S.cards[ui.openCardId];
    const id = el.dataset.id;
    updateRow('cards', c.id, { label_ids: c.label_ids.includes(id) ? c.label_ids.filter((x) => x !== id) : [...c.label_ids, id] });
  },
  'edit-labels': () => openSettings('board'),
  'set-priority': (el) => updateRow('cards', ui.openCardId, { priority: el.dataset.k }),
  'clear-date': (el) => updateRow('cards', ui.openCardId, { [el.dataset.field]: null }),
  'set-cover': (el) => updateRow('cards', ui.openCardId, { cover: el.dataset.color || null }),
  'modal-toggle-done': () => { const c = S.cards[ui.openCardId]; updateRow('cards', c.id, { done: !c.done }); },
  'duplicate-card': () => {
    const c = S.cards[ui.openCardId];
    const siblings = cardsOf(c.list_id);
    const i = siblings.findIndex((x) => x.id === c.id);
    const next = siblings[i + 1];
    const copy = insertRow('cards', {
      board_id: c.board_id, list_id: c.list_id, title: `${c.title} (copy)`, description: c.description,
      position: posBetween(c.position, next ? next.position : null), start_date: c.start_date, due_date: c.due_date,
      priority: c.priority, cover: c.cover, label_ids: [...c.label_ids], member_ids: [...c.member_ids],
      checklist: (c.checklist || []).map((it) => ({ ...it, id: uid(), done: false })), done: false, archived: false, created_by: creatorId(),
    });
    openCard(copy.id);
    toast('Card duplicated');
  },
  'copy-link': () => {
    const url = `${location.origin}${location.pathname}#card=${ui.openCardId}`;
    (navigator.clipboard ? navigator.clipboard.writeText(url) : Promise.reject()).then(() => toast('Link copied')).catch(() => prompt('Copy this link:', url));
  },
  'archive-card': () => {
    const id = ui.openCardId;
    updateRow('cards', id, { archived: true });
    closeModal();
    toast('Card archived', '', { label: 'Undo', fn: () => updateRow('cards', id, { archived: false }) });
  },
  'delete-card': () => {
    const c = S.cards[ui.openCardId];
    if (!confirm(`Delete "${c.title}" for everyone? This can't be undone.\n\nTip: Archive hides it instead and can be undone.`)) return;
    closeModal();
    deleteRow('cards', c.id);
  },
  'cl-add': () => addChecklistItem(),
  'cl-del': (el) => setChecklist(ui.openCardId, (cl) => cl.filter((i) => i.id !== el.dataset.item)),
  'add-comment': () => addComment(),
  'del-comment': (el) => { if (confirm('Delete this comment?')) { deleteRow('comments', el.dataset.id); refreshModal(); } },

  // settings
  'settings-tab': (el) => openSettings(el.dataset.tab),
  'add-member': () => {
    const list = membersSorted();
    insertRow('members', { name: `Teammate ${list.length + 1}`, color: COLORS[list.length % COLORS.length], position: lastPos(list) });
    openSettings('team');
    const inputs = $$('[data-member-name]');
    if (inputs.length) { inputs[inputs.length - 1].focus(); inputs[inputs.length - 1].select(); }
  },
  'remove-member': (el) => {
    const m = S.members[el.dataset.id];
    if (!m || !confirm(`Remove ${m.name} from the team? They'll be unassigned from their cards.`)) return;
    for (const c of Object.values(S.cards)) {
      if (c.member_ids.includes(m.id)) updateRow('cards', c.id, { member_ids: c.member_ids.filter((x) => x !== m.id) }, { silent: true });
    }
    if (ui.me === m.id) setMe(null);
    ui.filters.members.delete(m.id);
    deleteRow('members', m.id);
    openSettings('team');
  },
  'set-emoji': (el) => { updateRow('boards', ui.boardId, { emoji: el.dataset.emoji }); openSettings('board'); },
  'set-bg': (el) => { updateRow('boards', ui.boardId, { background: el.dataset.bg }); openSettings('board'); },
  'label-color': (el) => { updateRow('labels', el.dataset.id, { color: el.dataset.color }); openSettings('board'); },
  'add-label': () => {
    const list = labelsOf(ui.boardId);
    insertRow('labels', { board_id: ui.boardId, name: '', color: COLORS[list.length % COLORS.length], position: lastPos(list) });
    openSettings('board');
    const inputs = $$('[data-label-name]');
    if (inputs.length) inputs[inputs.length - 1].focus();
  },
  'remove-label': (el) => {
    const id = el.dataset.id;
    for (const c of Object.values(S.cards)) {
      if (c.label_ids.includes(id)) updateRow('cards', c.id, { label_ids: c.label_ids.filter((x) => x !== id) }, { silent: true });
    }
    ui.filters.labels.delete(id);
    deleteRow('labels', id);
    openSettings('board');
  },
  'delete-board': () => {
    const b = board();
    const n = Object.values(S.cards).filter((c) => c.board_id === b.id).length;
    if (!confirm(`Delete the board "${b.name}" and all ${n} card${n === 1 ? '' : 's'} on it, for everyone? This can't be undone.`)) return;
    closeModal();
    deleteRow('boards', b.id);
    ui.boardId = null;
  },
  'restore-card': (el) => { updateRow('cards', el.dataset.id, { archived: false }); openSettings('archive'); },
  'purge-card': (el) => { if (confirm('Delete this card for good?')) { deleteRow('cards', el.dataset.id); openSettings('archive'); } },

  // new board
  'nb-emoji': (el) => { ui.newBoard.emoji = el.dataset.emoji; $$('#nb-emoji button').forEach((b) => b.classList.toggle('on', b === el)); },
  'nb-bg': (el) => { ui.newBoard.bg = el.dataset.bg; $$('#nb-bg button').forEach((b) => b.classList.toggle('on', b === el)); },
  'nb-create': createBoard,
};

function addChecklistItem() {
  const el = $('#cl-add');
  const text = (el && el.value || '').trim();
  if (!text) return;
  setChecklist(ui.openCardId, (cl) => [...cl, { id: uid().slice(0, 8), text, done: false }]);
  const again = $('#cl-add');
  if (again) { again.value = ''; again.focus(); }
}

function addComment() {
  const el = $('#comment-input');
  const body = (el && el.value || '').trim();
  if (!body) { el && el.focus(); return; }
  if (!ui.me) { toast('Pick your name next to "Posting as" first'); $('#comment-as').focus(); return; }
  insertRow('comments', { card_id: ui.openCardId, member_id: ui.me, body });
  el.value = '';
  el.blur();
  renderCardModal();
}

// ---------------------------------------------------------------- toasts
function toast(msg, type = '', action = null) {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `<span>${esc(msg)}</span>${action ? `<button>${esc(action.label)}</button>` : ''}`;
  if (action) el.querySelector('button').onclick = () => { action.fn(); el.remove(); };
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), action ? 6000 : 3200);
}

// ---------------------------------------------------------------- events
document.addEventListener('click', (e) => {
  // Close an empty composer / add-list form when clicking elsewhere (like Trello).
  if (ui.composer && !e.target.closest('.composer') && !e.target.closest('[data-act="add-card"]') && !ui.composer.text.trim()) {
    ui.composer = null;
    scheduleRender();
  }
  if (ui.addingList != null && !e.target.closest('.add-list-form') && !e.target.closest('[data-act="add-list"]') && !ui.addingList.trim()) {
    ui.addingList = null;
    scheduleRender();
  }
  const pel = e.target.closest('[data-pact]');
  if (pel && ui.popover && ui.popover.el.contains(pel)) { ui.popover.onAct(pel.dataset.pact, pel); return; }
  const el = e.target.closest('[data-act]');
  if (el && ACTIONS[el.dataset.act]) ACTIONS[el.dataset.act](el, e);
});

document.addEventListener('mousedown', (e) => {
  if (ui.popover && !ui.popover.el.contains(e.target) && !ui.popover.anchor.contains(e.target)) closePopover();
  const bd = e.target.classList && e.target.classList.contains('modal-backdrop') ? e.target : null;
  if (bd) { bd.dataset.downOnBackdrop = '1'; }
  if (!e.target.closest('#sidebar') && !e.target.closest('[data-act="toggle-sidebar"]')) document.body.classList.remove('sidebar-open');
});
document.addEventListener('mouseup', (e) => {
  const bd = $('#modal-root .modal-backdrop');
  if (bd && e.target === bd && bd.dataset.downOnBackdrop === '1') closeModal();
  if (bd) delete bd.dataset.downOnBackdrop;
});

document.addEventListener('input', (e) => {
  const t = e.target;
  if (t.id === 'search') { ui.search = t.value; renderView(); return; }
  if (t.id === 'composer-input' && ui.composer) { ui.composer.text = t.value; autosize(t); return; }
  if (t.id === 'list-title-input' && ui.editingList) { ui.editingList.text = t.value; return; }
  if (t.id === 'add-list-input') { ui.addingList = t.value; return; }
  if (t.id === 'board-title-input') { ui.editingBoardTitle = t.value; return; }
  if (t.id === 'card-title') { autosize(t); if (t.value.trim()) debouncedUpdate('cards', ui.openCardId, { title: t.value.replace(/\s*\n\s*/g, ' ').trim() }); return; }
  if (t.id === 'card-desc') {
    autosize(t);
    debouncedUpdate('cards', ui.openCardId, { description: t.value }, 800);
    const h = $('#desc-hint');
    if (h) h.textContent = 'Saving…';
    clearTimeout(t.hintT);
    t.hintT = setTimeout(() => { const hh = $('#desc-hint'); if (hh) hh.textContent = 'Saved ✓'; }, 1100);
    return;
  }
  if (t.dataset.memberName) { debouncedUpdate('members', t.dataset.memberName, { name: t.value.trim() || 'Teammate' }); scheduleRender(); return; }
  if (t.dataset.labelName) { debouncedUpdate('labels', t.dataset.labelName, { name: t.value.trim() }); scheduleRender(); return; }
  if (t.dataset.boardName) { if (t.value.trim()) { debouncedUpdate('boards', t.dataset.boardName, { name: t.value.trim() }); scheduleRender(); } return; }
  if (t.dataset.boardEmoji) { if (t.value.trim()) { debouncedUpdate('boards', t.dataset.boardEmoji, { emoji: t.value.trim() }); scheduleRender(); } }
});

document.addEventListener('change', (e) => {
  if (e.target.id === 'by-select') {
    ui.addedBy = e.target.value;
    if (ui.addedBy) localStorage.setItem('kb_by', ui.addedBy); else localStorage.removeItem('kb_by');
    if (ui.addedBy === 'me' && !ui.me) toast('Pick who you are first (top right)');
    render(); return;
  }
  const t = e.target;
  if (t.id === 'card-list') {
    const c = S.cards[ui.openCardId];
    updateRow('cards', c.id, { list_id: t.value, position: lastPos(cardsOf(t.value)) });
    return;
  }
  if (t.id === 'card-board') { moveCardToBoard(ui.openCardId, t.value); return; }
  if (t.dataset.clCheck) { const id = t.dataset.clCheck; setChecklist(ui.openCardId, (cl) => cl.map((i) => (i.id === id ? { ...i, done: t.checked } : i))); return; }
  if (t.dataset.clText) {
    const id = t.dataset.clText;
    const text = t.value.trim();
    setChecklist(ui.openCardId, (cl) => (text ? cl.map((i) => (i.id === id ? { ...i, text } : i)) : cl.filter((i) => i.id !== id)));
    return;
  }
  if (t.dataset.dateField) { updateRow('cards', ui.openCardId, { [t.dataset.dateField]: t.value || null }); return; }
  if (t.id === 'comment-as') { setMe(t.value); return; }
  if (t.dataset.tableList) {
    updateRow('cards', t.dataset.tableList, { list_id: t.value, position: lastPos(cardsOf(t.value)) });
    return;
  }
  if (t.dataset.memberColor) { updateRow('members', t.dataset.memberColor, { color: t.value }); openSettings('team'); }
});

document.addEventListener('keydown', (e) => {
  const t = e.target;
  const typing = t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT';
  if (e.key === 'Escape') {
    if (ui.popover) { closePopover(); return; }
    if (t.id === 'composer-input') { closeComposer(); return; }
    if (t.id === 'list-title-input') { commitEditList(false); return; }
    if (t.id === 'add-list-input') { ui.addingList = null; render(); return; }
    if (t.id === 'board-title-input') { commitBoardTitle(false); return; }
    if (ui.modal) {
      if (typing && t.closest('#modal-root') && t.tagName !== 'SELECT') { t.blur(); return; }
      closeModal();
      return;
    }
    if (t.id === 'search') { t.blur(); }
    return;
  }
  if (e.key === 'Enter') {
    if (t.id === 'composer-input' && !e.shiftKey) { e.preventDefault(); submitComposer(); return; }
    if (t.id === 'list-title-input') { e.preventDefault(); commitEditList(true); return; }
    if (t.id === 'add-list-input') { e.preventDefault(); submitAddList(); return; }
    if (t.id === 'board-title-input') { e.preventDefault(); commitBoardTitle(true); return; }
    if (t.id === 'card-title') { e.preventDefault(); t.blur(); return; }
    if (t.id === 'cl-add') { e.preventDefault(); addChecklistItem(); return; }
    if (t.dataset && t.dataset.clText) { e.preventDefault(); t.blur(); return; }
    if (t.id === 'comment-input' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); addComment(); return; }
    if (t.id === 'table-add-title') {
      const title = t.value.trim();
      const l = S.lists[$('#table-add-list').value];
      if (!title || !l) return;
      insertRow('cards', {
        board_id: l.board_id, list_id: l.id, title, description: '', position: lastPos(cardsOf(l.id)),
        start_date: null, due_date: null, priority: 'none', cover: null, label_ids: [], member_ids: [], checklist: [], done: false, archived: false, created_by: creatorId(),
      });
      t.value = '';
      setTimeout(() => $('#table-add-title') && $('#table-add-title').focus(), 30);
      return;
    }
    if (t.id === 'cal-add-title') { e.preventDefault(); const btn = $('[data-pact="cal-create"]'); if (btn) btn.click(); return; }
    if (t.id === 'nb-name') { e.preventDefault(); createBoard(); return; }
  }
  if (e.key === '/' && !typing && !ui.modal) {
    const s = $('#search');
    if (s) { e.preventDefault(); s.focus(); s.select(); }
  }
});

document.addEventListener('focusout', (e) => {
  if (ui.rendering) return;
  const t = e.target;
  if (t.id === 'list-title-input') setTimeout(() => { if (ui.editingList && document.activeElement !== $('#list-title-input')) commitEditList(true); }, 0);
  if (t.id === 'board-title-input') setTimeout(() => { if (ui.editingBoardTitle != null && document.activeElement !== $('#board-title-input')) commitBoardTitle(true); }, 0);
  if (t.id === 'card-title') {
    const c = S.cards[ui.openCardId];
    if (c && !t.value.trim()) t.value = c.title;
    flushDebounced();
    renderView();
  }
  if (t.id === 'card-desc') { flushDebounced(); renderView(); }
  if (t.closest && t.closest('#modal-root')) {
    setTimeout(() => { if (ui.modal === 'card' && ui.modalStale && !isTypingInModal()) renderCardModal(); }, 0);
  }
});

window.addEventListener('hashchange', openFromHash);
function openFromHash() {
  const m = location.hash.match(/card=([0-9a-f-]{36})/i);
  if (m && S.cards[m[1]] && ui.openCardId !== m[1]) openCard(m[1]);
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && ui.loaded && pending === 0 && debounced.size === 0 && !ui.dragging) loadAll().catch(() => {});
});
window.addEventListener('pagehide', flushDebounced);
setInterval(() => {
  if (ui.rt !== 'live' && ui.loaded && pending === 0 && debounced.size === 0 && !ui.dragging && !document.hidden) loadAll().catch(() => {});
}, 20000);
setInterval(() => { if (ui.modal === 'card' && !isTypingInModal()) renderCardModal(); }, 60000); // keep "5m ago" fresh

// ---------------------------------------------------------------- boot
$('#new-board-btn').addEventListener('click', openNewBoard);
$('#settings-btn').addEventListener('click', () => openSettings('team'));
$('#theme-btn').addEventListener('click', () => setTheme(isDark() ? 'light' : 'dark'));
syncThemeLink();
$('#view').innerHTML = '<div class="loading">Loading your boards…</div>';
$('#main').classList.add('board-bg');
$('#main').style.setProperty('--board-bg', bgCss('forest'));

(async function boot() {
  try {
    await loadAll();
    render();
    openFromHash();
  } catch (err) {
    console.error(err);
    $('#view').innerHTML = `<div class="empty-state"><div class="big">⚠️</div><h2>Can't reach the database</h2>
      <p>${esc(err.message || String(err))}</p><button class="btn btn-primary" onclick="location.reload()">Try again</button></div>`;
    return;
  }
  subscribe();
}());
})();
