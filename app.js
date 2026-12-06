/* ═══════════════════════════════════════════════════════════════
   BATTLE ROYAL — Squad Control  ·  frontend
   ═══════════════════════════════════════════════════════════════ */
'use strict';

const $  = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const TEAM_SIZE = 4;

const S = {
  tab: localStorage.getItem('br.tab') || 'accounts',
  regions: {
    add:   localStorage.getItem('br.addRegion')   || 'BD',
    clan:  localStorage.getItem('br.clanRegion')  || 'BD',
    glory: localStorage.getItem('br.gloryRegion') || 'BD',
    match: localStorage.getItem('br.matchRegion') || 'BD',
  },
  accounts: [],
  live: [],
  sessions: [],
  stats: {},
  clanJob: null,
  matchJob: null,
  lastT: 0,
  logs: [],
  selected: new Set(),
  selectionInit: false,
  previewGuild: null,
  busy: false,
  autoScroll: true,
  glorySrc: localStorage.getItem('br.glorySrc') || 'session',
  glorySrcPicked: false,
  glory: {
    members: [],
    summary: null,
    raw: null,
    clan_id: '',
    region: '',
    filter: 'all',
    search: '',
    sort: 'glory',
    fetched: false,
    loading: false,
  },
};

const STATUS_CLASS = {
  ONLINE: 'ok', READY: 'ok', JOINED: 'ok',
  IN_MATCH: 'work', IN_QUEUE: 'work', CONNECTING: 'work',
  RECONNECTING: 'work', PAUSED: 'mute', IDLE: 'mute',
  OFFLINE: 'bad', ERROR: 'bad', BANNED: 'bad',
};

/* ── utils ── */
function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

function fmtTime(ts) {
  if (!ts) return '—';
  const d = new Date(ts * 1000);
  return d.toLocaleTimeString('en-GB', { hour12: false });
}

function fmtDuration(seconds) {
  if (!seconds || seconds < 0) return '0s';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  if (m >= 60) return `${Math.floor(m / 60)}h ${m % 60}m`;
  return m ? `${m}m ${s}s` : `${s}s`;
}

async function api(path, body = {}) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  let data = null;
  try { data = await res.json(); } catch { /* ignore */ }
  if (!res.ok || (data && data.ok === false)) {
    const err = new Error((data && data.error) || `Request failed (${res.status})`);
    err.data = data;
    err.status = res.status;
    throw err;
  }
  return data || { ok: true };
}

function toast(message, type = 'info', ttl = 4200) {
  const host = $('#toasts');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  host.appendChild(el);
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 220);
  }, ttl);
}

function askConfirm(title, text, okLabel = 'CONFIRM') {
  return new Promise(resolve => {
    $('#modalTitle').textContent = title;
    $('#modalText').textContent = text;
    $('#modalOk').textContent = okLabel;
    $('#modal').classList.remove('hidden');
    const done = value => {
      $('#modal').classList.add('hidden');
      $('#modalOk').onclick = null;
      $('#modalCancel').onclick = null;
      resolve(value);
    };
    $('#modalOk').onclick = () => done(true);
    $('#modalCancel').onclick = () => done(false);
  });
}

/* ── tabs ── */
function setTab(tab) {
  S.tab = tab;
  localStorage.setItem('br.tab', tab);
  $$('.tab').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  $$('.panel').forEach(p => p.classList.toggle('active', p.id === `panel-${tab}`));
}

/* ── segmented controls ── */
function bindStaticSegments() {
  $$('[data-seg]').forEach(root => {
    const key = root.dataset.seg;
    root.querySelectorAll('button').forEach(btn => {
      btn.classList.toggle('on', btn.dataset.value === S.regions[key]);
      btn.addEventListener('click', () => {
        S.regions[key] = btn.dataset.value;
        localStorage.setItem(`br.${key}Region`, S.regions[key]);
        root.querySelectorAll('button').forEach(b =>
          b.classList.toggle('on', b.dataset.value === S.regions[key]));
        updateEndpoints();
      });
    });
  });
  updateEndpoints();
}

function updateEndpoints() {
  const hosts = {
    BD: 'https://clientbp.ppmainecoonghj.com',
    IND: 'https://client.ind.freefiremobile.com',
  };
  const clan = $('#clanEndpoint');
  const match = $('#matchEndpoint');
  if (clan) clan.textContent = hosts[S.regions.clan];
  if (match) match.textContent = hosts[S.regions.match];
  const foot = $('#footEndpoint');
  if (foot) foot.textContent = `CLAN · ${S.regions.clan} → ${hosts[S.regions.clan].replace('https://', '')}`;
}

/* ── state polling ── */
async function refresh() {
  try {
    const res = await fetch(`/api/state?after=${encodeURIComponent(S.lastT)}`);
    if (!res.ok) throw new Error('state fetch failed');
    const data = await res.json();
    if (!data.ok) return;

    S.accounts = data.accounts || [];
    S.live = data.live || [];
    S.sessions = data.sessions || [];
    S.stats = data.stats || {};
    S.clanJob = data.clan || null;
    S.matchJob = data.match || null;

    // selection bookkeeping — new accounts start selected
    const keys = new Set(S.accounts.map(a => a.key));
    const known = S.knownKeys || new Set();
    S.accounts.forEach(a => { if (!known.has(a.key)) S.selected.add(a.key); });
    [...S.selected].forEach(k => { if (!keys.has(k)) S.selected.delete(k); });
    S.knownKeys = keys;

    if (data.logs && data.logs.length) {
      for (const line of data.logs) {
        S.logs.push(line);
        if (line.t > S.lastT) S.lastT = line.t;
      }
      if (S.logs.length > 400) S.logs = S.logs.slice(-400);
      renderLogs();
    }

    renderStats();
    renderAccounts();
    renderMatchAccounts();
    renderGuild();
    renderClanJob();
    renderMatchJob();
    renderLive();
    renderGlorySessions();
    renderTopbar();
  } catch (err) {
    // server restarting / transient — keep the UI alive
    console.warn(err);
  }
}

/* ── render: stats ── */
function renderStats() {
  $('#statTotal').textContent = S.stats.total ?? S.accounts.length;
  $('#statBd').textContent = S.stats.bd ?? 0;
  $('#statInd').textContent = S.stats.ind ?? 0;
  $('#statOnline').textContent = `${S.stats.online ?? 0} online`;
  $('#accCount').textContent = S.accounts.length;
}

/* ── render: accounts ── */
function renderAccounts() {
  const host = $('#accList');
  if (!S.accounts.length) {
    host.innerHTML = '<div class="empty">No accounts yet — add one on the left.</div>';
    return;
  }
  host.innerHTML = S.accounts.map(a => `
    <div class="acc-row" data-key="${esc(a.key)}">
      <div class="acc-main">
        <span class="acc-uid">${esc(a.uid)}</span>
        <span class="auth ${a.has_token ? 'tok' : ''}">${a.has_token ? 'TOKEN' : 'PASS'}</span>
      </div>
      <div class="segmented mini" data-acc-region="${esc(a.key)}">
        <button type="button" data-value="BD" class="${a.region === 'BD' ? 'on' : ''}">BD</button>
        <button type="button" data-value="IND" class="${a.region === 'IND' ? 'on' : ''}">IND</button>
      </div>
      <button type="button" class="icon-btn" data-del="${esc(a.key)}" title="Remove account">✕</button>
    </div>
  `).join('');
}

function renderMatchAccounts() {
  const host = $('#matchAccList');
  if (!S.accounts.length) {
    host.innerHTML = '<div class="empty">Add accounts first.</div>';
  } else {
    host.innerHTML = S.accounts.map(a => {
      const on = S.selected.has(a.key);
      return `
        <label class="check-item ${on ? 'on' : ''}">
          <input type="checkbox" data-key="${esc(a.key)}" ${on ? 'checked' : ''}>
          <span class="check-box"></span>
          <span class="check-uid">${esc(a.uid)}</span>
          <span class="mini-region ${a.region}">${a.region}</span>
        </label>`;
    }).join('');
  }
  const squads = Math.ceil(S.selected.size / TEAM_SIZE);
  $('#squadCount').textContent = S.selected.size ? squads : 0;
}

/* ── render: guild ── */
function renderGuild() {
  const card = $('#guildCard');
  const g = S.previewGuild;
  if (!g) { card.classList.add('hidden'); card.innerHTML = ''; return; }
  card.classList.remove('hidden');
  const cur = Number(g.CurrentMembers || 0);
  const max = Number(g.MaxMembers || 0) || 1;
  const pct = Math.min(100, Math.round(cur / max * 100));
  card.innerHTML = `
    <div class="guild-top">
      <div>
        <div class="guild-name">${esc(g.GuildName || 'Unknown Guild')}</div>
        <div class="guild-id">ID ${esc(g.GuildId || '—')} · ${esc(g.GuildRegion || S.regions.clan)}</div>
      </div>
      <span class="pill done">LVL ${esc(g.GuildLevel || '—')}</span>
    </div>
    <div class="guild-stats">
      <div class="guild-stat"><b>${cur}/${max}</b><span>MEMBERS</span></div>
      <div class="guild-stat"><b>${esc(g.WeeklyActivityPoints ?? 0)}</b><span>WEEKLY PTS</span></div>
      <div class="guild-stat"><b>${esc(g.TotalActivityPoints ?? 0)}</b><span>TOTAL PTS</span></div>
    </div>
    <div class="members-bar"><i style="width:${pct}%"></i></div>
    ${g.GuildSlogan ? `<p class="hint" style="text-align:left">“${esc(g.GuildSlogan)}”</p>` : ''}
  `;
}

/* ── render: clan job ── */
function renderClanJob() {
  const job = S.clanJob;
  const pill = $('#clanJobPill');
  const meta = $('#clanJobMeta');
  const list = $('#clanJobList');
  const bar = $('#clanProgress');
  const stop = $('#stopClanBtn');

  if (!job) {
    pill.textContent = 'IDLE';
    pill.className = 'pill idle';
    meta.textContent = 'No join job running.';
    list.innerHTML = '';
    bar.style.width = '0%';
    stop.classList.add('hidden');
    return;
  }

  pill.textContent = job.status.toUpperCase();
  pill.className = `pill ${job.status}`;
  const p = job.progress || { total: 0, done: 0, ok: 0, failed: 0 };
  bar.style.width = p.total ? `${Math.round(p.done / p.total * 100)}%` : '0%';

  const running = job.status === 'running';
  stop.classList.toggle('hidden', !running);

  const bits = [
    `${p.done}/${p.total} processed`,
    `${p.ok} joined`,
    p.failed ? `${p.failed} failed` : null,
    `region ${job.region}`,
    `clan ${job.clan_id}`,
    job.started_at ? `started ${fmtTime(job.started_at)}` : null,
  ].filter(Boolean);
  meta.textContent = bits.join('  ·  ');

  list.innerHTML = (job.items || []).map(item => `
    <div class="job-row">
      <span class="job-uid">${esc(item.uid)}</span>
      <span class="job-msg">${esc(item.message || '')}</span>
      <span class="job-state ${esc(item.status)}">${esc(item.status.toUpperCase())}</span>
    </div>
  `).join('');
}

/* ── render: match job ── */
function renderMatchJob() {
  const job = S.matchJob;
  const pill = $('#matchPill');
  const start = $('#startBtn');
  const stop = $('#stopBtn');
  const running = !!job && job.status === 'running';

  if (!job) {
    pill.textContent = 'OFFLINE';
    pill.className = 'pill idle';
  } else {
    pill.textContent = job.status.toUpperCase();
    pill.className = `pill ${job.status}`;
  }
  start.classList.toggle('hidden', running);
  stop.classList.toggle('hidden', !running);
  start.disabled = !S.accounts.length || S.busy;
  start.textContent = running ? '▶ RUNNING' : '▶ START MATCHES';
  $('#joinBtn').disabled = running || S.busy;
}

/* ── render: live accounts ── */
function renderLive() {
  const host = $('#liveGrid');
  if (!S.live.length) {
    host.innerHTML = '<div class="empty">Start a session to see live accounts.</div>';
    return;
  }
  host.innerHTML = S.live.map(a => {
    const cls = STATUS_CLASS[a.status] || 'mute';
    return `
      <div class="live-card">
        <div class="live-top">
          <span class="nick">${esc(a.nickname)}</span>
          <span class="badge ${cls}">${esc(a.status)}</span>
        </div>
        <div class="live-meta">UID ${esc(a.uid)} · LVL ${esc(a.level)} · ${esc(a.region)}</div>
        <div class="live-stats">
          <div><b>${esc(a.matches)}</b><span>MATCHES</span></div>
          <div><b>${esc(a.exp)}</b><span>EXP</span></div>
          <div><b>+${esc(a.gained_exp)}</b><span>GAINED</span></div>
        </div>
      </div>`;
  }).join('');
}

/* ── render: topbar chip ── */
function renderTopbar() {
  const chip = $('#liveChip');
  const label = $('#liveLabel');
  const matchRunning = S.matchJob && S.matchJob.status === 'running';
  const clanRunning = S.clanJob && S.clanJob.status === 'running';
  chip.classList.toggle('live', !!matchRunning);
  chip.classList.toggle('work', !matchRunning && !!clanRunning);
  label.textContent = matchRunning ? 'LIVE' : clanRunning ? 'JOINING' : 'IDLE';
}

/* ── render: glory ── */
function fmtNum(value) {
  if (value === null || value === undefined || value === '') return '—';
  const n = Number(value);
  return Number.isFinite(n) ? n.toLocaleString('en-US') : String(value);
}

function hashHue(text) {
  let h = 0;
  for (const ch of String(text || '?')) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return h;
}

function setGlorySrc(src, persist = true) {
  S.glorySrc = src === 'paste' ? 'paste' : 'session';
  if (persist) {
    S.glorySrcPicked = true;
    localStorage.setItem('br.glorySrc', S.glorySrc);
  }
  $('#glorySessionWrap').classList.toggle('hidden', S.glorySrc !== 'session');
  $('#gloryPasteWrap').classList.toggle('hidden', S.glorySrc !== 'paste');
  $$('#glorySrcSeg button').forEach(b =>
    b.classList.toggle('on', b.dataset.value === S.glorySrc));
}

function renderGlorySessions() {
  const sel = $('#gloryAccount');
  if (!sel) return;
  const sig = S.sessions.map(s => `${s.key}:${s.nickname}:${s.region}`).join('|');
  if (sig !== S._sessionSig) {
    S._sessionSig = sig;
    const prev = sel.value;
    if (S.sessions.length) {
      sel.innerHTML = S.sessions.map(s => `
        <option value="${esc(s.key)}">${esc(s.nickname)} · ${esc(s.uid)} · ${esc(s.region)}</option>
      `).join('');
      if (prev && S.sessions.some(s => s.key === prev)) sel.value = prev;
    } else {
      sel.innerHTML = '<option value="">No logged-in accounts — paste a token</option>';
    }
  }
  sel.disabled = !S.sessions.length;
  if (!S.sessions.length && S.glorySrc === 'session' && !S.glorySrcPicked) {
    setGlorySrc('paste', false);
  }
}

function filteredGlory() {
  let rows = [...S.glory.members];
  if (S.glory.filter === 'mine') rows = rows.filter(m => m.mine);
  if (S.glory.filter === 'zero') rows = rows.filter(m => m.glory === 0);
  const q = S.glory.search.trim().toLowerCase();
  if (q) {
    rows = rows.filter(m =>
      String(m.nickname || '').toLowerCase().includes(q) ||
      String(m.uid || '').includes(q));
  }
  const sort = S.glory.sort;
  rows.sort((a, b) => {
    if (sort === 'name') return String(a.nickname).localeCompare(String(b.nickname));
    if (sort === 'uid') return String(a.uid).localeCompare(String(b.uid), undefined, { numeric: true });
    const av = a.glory === null ? -1 : a.glory;
    const bv = b.glory === null ? -1 : b.glory;
    return sort === 'glory-asc' ? av - bv : bv - av;
  });
  return rows;
}

function renderGlory() {
  const body = $('#gloryBody');
  const empty = $('#gloryEmpty');
  const rawWrap = $('#gloryRawWrap');
  const rawPre = $('#gloryRaw');
  const statsRow = $('#gloryStats');
  if (!body) return;

  const summary = S.glory.summary;
  if (summary) {
    statsRow.classList.remove('hidden');
    $('#gloryMembers').textContent = summary.count ?? 0;
    $('#gloryTotal').textContent = fmtNum(summary.total_glory);
    $('#gloryAvg').textContent = fmtNum(summary.avg_glory);
    $('#gloryMine').textContent = summary.mine ?? 0;
    $('#gloryZero').textContent = `${summary.zero_glory ?? 0} zero glory`;
    $('#gloryClanLabel').textContent = S.glory.clan_id
      ? `clan ${S.glory.clan_id} · ${S.glory.region}` : '—';
  } else {
    statsRow.classList.add('hidden');
  }

  if (!S.glory.fetched) {
    body.innerHTML = '';
    empty.textContent = 'No glory data yet — fetch a clan above.';
    empty.classList.remove('hidden');
    $('#gloryCount').textContent = '0';
    rawWrap.classList.add('hidden');
    return;
  }

  const rows = filteredGlory();
  const maxGlory = Math.max(1, ...S.glory.members.map(m => Number(m.glory) || 0));
  body.innerHTML = rows.map(m => {
    const rankCls = m.rank === 1 ? 'r1' : m.rank === 2 ? 'r2' : m.rank === 3 ? 'r3' : '';
    const initials = String(m.nickname || '?').replace(/[^A-Za-z0-9]/g, '').slice(0, 2).toUpperCase() || '?';
    const hue = hashHue(m.nickname);
    const roleCls = /leader|owner|master|head|commander/i.test(m.role || '') ? 'leader' : '';
    const glory = m.glory;
    const pct = glory === null || glory === undefined ? 0
      : Math.max(2, Math.min(100, (Number(glory) / maxGlory) * 100));
    return `
      <tr class="glory-row ${m.mine ? 'mine' : ''}">
        <td><div class="rank-badge ${rankCls}">${m.rank ?? '—'}</div></td>
        <td>
          <div class="member-cell">
            <div class="avatar" style="--h:${hue}">${esc(initials)}</div>
            <div class="member-text">
              <div class="member-name">${esc(m.nickname)}</div>
              <div class="member-uid">${m.uid ? 'UID ' + esc(m.uid) : 'UID —'}</div>
            </div>
          </div>
        </td>
        <td><span class="role-chip ${roleCls}">${esc(m.role || 'member')}</span></td>
        <td>
          <div class="glory-cell">
            <span class="glory-val ${glory === 0 ? 'zero' : ''}">${fmtNum(glory)}</span>
            <div class="glory-bar"><i style="width:${pct}%"></i></div>
          </div>
        </td>
        <td>${m.mine ? '<span class="mine-badge">YOU</span>' : ''}</td>
      </tr>`;
  }).join('');

  if (rows.length) {
    empty.classList.add('hidden');
  } else {
    empty.classList.remove('hidden');
    empty.textContent = S.glory.members.length
      ? 'No members match this filter.'
      : 'API returned no members — check the raw response below.';
  }
  $('#gloryCount').textContent = `${rows.length}/${S.glory.members.length}`;

  if (S.glory.raw !== null && S.glory.raw !== undefined) {
    rawWrap.classList.remove('hidden');
    let text;
    try { text = JSON.stringify(S.glory.raw, null, 2); }
    catch { text = String(S.glory.raw); }
    rawPre.textContent = text.length > 60000 ? text.slice(0, 60000) + '\n…' : text;
  } else {
    rawWrap.classList.add('hidden');
  }
}

async function fetchGlory() {
  if (S.glory.loading) return;
  const clanId = $('#gloryClanId').value.trim();
  if (!/^\d+$/.test(clanId)) return toast('Clan UID numeric daalo.', 'warn');

  const body = { clan_id: clanId, region: S.regions.glory };
  if (S.glorySrc === 'session') {
    const key = $('#gloryAccount').value;
    if (!key) return toast('Session account select karo, ya PASTE token use karo.', 'warn');
    body.account_key = key;
  } else {
    const token = $('#gloryToken').value.trim();
    if (!token) return toast('Garena JWT paste karo.', 'warn');
    body.token = token;
  }

  S.glory.loading = true;
  const btn = $('#gloryFetchBtn');
  btn.disabled = true;
  btn.textContent = 'FETCHING…';
  try {
    const out = await api('/api/glory/members', body);
    S.glory = {
      ...S.glory,
      members: out.members || [],
      summary: out.summary || null,
      raw: out.raw ?? null,
      clan_id: clanId,
      region: S.regions.glory,
      fetched: true,
    };
    renderGlory();
    toast(`${(out.members || []).length} member(s) loaded`, 'success');
  } catch (err) {
    S.glory.fetched = true;
    S.glory.members = [];
    S.glory.summary = null;
    S.glory.raw = (err.data && err.data.raw) || { error: err.message };
    S.glory.clan_id = clanId;
    S.glory.region = S.regions.glory;
    renderGlory();
    toast(err.message, 'error', 6000);
  } finally {
    S.glory.loading = false;
    btn.disabled = false;
    btn.textContent = '⚡ DETECT GLORY';
  }
}

async function copyGloryUids() {
  const rows = filteredGlory();
  const text = rows.map(r => r.uid).filter(Boolean).join('\n');
  if (!text) return toast('No UIDs to copy.', 'warn');
  try {
    await navigator.clipboard.writeText(text);
    toast(`${rows.length} UID(s) copied`, 'success', 2500);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); toast(`${rows.length} UID(s) copied`, 'success', 2500); }
    catch { toast('Copy failed — select the table manually.', 'error'); }
    ta.remove();
  }
}

/* ── render: logs ── */
function renderLogs() {
  const host = $('#console');
  const prevScroll = host.scrollTop;
  const levels = { info: 'INFO', success: 'OK', warning: 'WARN', error: 'ERR' };
  host.innerHTML = S.logs.map(line => `
    <div class="log-line ${esc(line.level || 'info')}">
      <span class="log-time">${esc(line.time || fmtTime(line.t))}</span>
      <span class="log-level">${levels[line.level] || 'LOG'}</span>
      <span class="log-msg">${esc(line.message || '')}</span>
    </div>
  `).join('');
  if (S.autoScroll) host.scrollTop = host.scrollHeight;
  else host.scrollTop = prevScroll;
}

/* ═══════════════════════════ ACTIONS ═══════════════════════════ */
async function addAccount(ev) {
  ev.preventDefault();
  if (S.busy) return;
  const uid = $('#addUid').value.trim();
  const password = $('#addPass').value;
  const region = S.regions.add;
  if (!uid) return toast('UID daalo.', 'warn');
  if (!password) return toast('Password daalo.', 'warn');

  S.busy = true;
  $('#addBtn').disabled = true;
  try {
    const out = await api('/api/accounts/add', { uid, password, region });
    toast(out.message || 'Account saved', 'success');
    $('#addUid').value = '';
    $('#addPass').value = '';
    S.selected.add(uid);
    await refresh();
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    S.busy = false;
    $('#addBtn').disabled = false;
  }
}

async function deleteAccount(key) {
  const ok = await askConfirm(
    'Remove account?',
    `Account ${key} accounts.json se hata diya jayega. Ye wapas nahi aayega.`,
    'REMOVE');
  if (!ok) return;
  try {
    await api('/api/accounts/delete', { key });
    S.selected.delete(key);
    if (S.knownKeys) S.knownKeys.delete(key);
    toast(`Account ${key} removed`, 'warn');
    await refresh();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function changeAccountRegion(key, region) {
  try {
    await api('/api/accounts/update', { key, region });
    toast(`${key} → ${region}`, 'success', 2200);
    await refresh();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function previewGuild() {
  const clan_id = $('#clanId').value.trim();
  if (!clan_id) return toast('Clan UID daalo.', 'warn');
  if (!/^\d+$/.test(clan_id)) return toast('Clan UID numeric hona chahiye.', 'warn');
  S.busy = true;
  $('#previewBtn').disabled = true;
  try {
    const out = await api('/api/clan/preview', { clan_id, region: S.regions.clan });
    S.previewGuild = out.guild;
    renderGuild();
    toast('Guild info loaded', 'success', 2500);
  } catch (err) {
    S.previewGuild = null;
    renderGuild();
    toast(err.message, 'error');
  } finally {
    S.busy = false;
    $('#previewBtn').disabled = false;
  }
}

async function joinClan() {
  const clan_id = $('#clanId').value.trim();
  if (!clan_id) return toast('Clan UID daalo.', 'warn');
  if (!/^\d+$/.test(clan_id)) return toast('Clan UID numeric hona chahiye.', 'warn');
  if (!S.accounts.length) return toast('Pehle accounts add karo.', 'warn');
  if (S.clanJob && S.clanJob.status === 'running') return toast('Join already running.', 'warn');

  S.busy = true;
  $('#joinBtn').disabled = true;
  try {
    const out = await api('/api/clan/join', { clan_id, region: S.regions.clan });
    S.clanJob = out.job;
    toast(`Joining clan ${clan_id} on ${S.regions.clan}…`, 'info');
    await refresh();
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    S.busy = false;
    $('#joinBtn').disabled = false;
    renderMatchJob();
  }
}

async function stopClan() {
  try {
    await api('/api/clan/stop');
    toast('Clan join stopping…', 'warn');
    await refresh();
  } catch (err) { toast(err.message, 'error'); }
}

async function startMatch() {
  if (S.busy) return;
  const keys = [...S.selected];
  if (!keys.length) return toast('Kam se kam ek account select karo.', 'warn');
  const clan_id = $('#matchClanId').value.trim();
  if (clan_id && !/^\d+$/.test(clan_id)) return toast('Clan UID numeric hona chahiye.', 'warn');

  S.busy = true;
  try {
    await api('/api/match/start', {
      region: S.regions.match,
      clan_id,
      keys,
    });
    toast(`Starting ${keys.length} account(s) on ${S.regions.match}…`, 'success');
    await refresh();
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    S.busy = false;
    renderMatchJob();
  }
}

async function stopMatch() {
  const ok = await askConfirm(
    'Stop match session?',
    'Saare workers stop ho jayenge aur accounts disconnect honge.',
    'STOP');
  if (!ok) return;
  try {
    await api('/api/match/stop');
    toast('Stopping session…', 'warn');
    await refresh();
  } catch (err) { toast(err.message, 'error'); }
}

async function clearLogs() {
  try {
    await api('/api/logs/clear');
    S.logs = [];
    renderLogs();
  } catch (err) { toast(err.message, 'error'); }
}

/* ═══════════════════════════ EVENTS ═══════════════════════════ */
function bindEvents() {
  $('#tabs').addEventListener('click', ev => {
    const btn = ev.target.closest('.tab');
    if (btn) setTab(btn.dataset.tab);
  });

  $('#addForm').addEventListener('submit', addAccount);

  $('#accList').addEventListener('click', ev => {
    const del = ev.target.closest('[data-del]');
    if (del) { deleteAccount(del.dataset.del); return; }
    const reg = ev.target.closest('[data-acc-region] [data-value]');
    if (reg) {
      const key = reg.closest('[data-acc-region]').dataset.accRegion;
      changeAccountRegion(key, reg.dataset.value);
    }
  });

  $('#matchAccList').addEventListener('change', ev => {
    const box = ev.target.closest('input[data-key]');
    if (!box) return;
    if (box.checked) S.selected.add(box.dataset.key);
    else S.selected.delete(box.dataset.key);
    renderMatchAccounts();
  });

  $('#selectAllBtn').addEventListener('click', () => {
    if (S.selected.size === S.accounts.length) S.selected.clear();
    else S.accounts.forEach(a => S.selected.add(a.key));
    renderMatchAccounts();
  });

  $('#previewBtn').addEventListener('click', previewGuild);
  $('#joinBtn').addEventListener('click', joinClan);
  $('#stopClanBtn').addEventListener('click', stopClan);
  $('#startBtn').addEventListener('click', startMatch);
  $('#stopBtn').addEventListener('click', stopMatch);
  $('#clearLogsBtn').addEventListener('click', clearLogs);

  // glory
  $('#glorySrcSeg').addEventListener('click', ev => {
    const btn = ev.target.closest('button[data-value]');
    if (btn) setGlorySrc(btn.dataset.value);
  });
  $('#gloryFilter').addEventListener('click', ev => {
    const btn = ev.target.closest('button[data-value]');
    if (!btn) return;
    S.glory.filter = btn.dataset.value;
    $$('#gloryFilter button').forEach(b =>
      b.classList.toggle('on', b.dataset.value === S.glory.filter));
    renderGlory();
  });
  $('#glorySearch').addEventListener('input', ev => {
    S.glory.search = ev.target.value;
    renderGlory();
  });
  $('#glorySort').addEventListener('change', ev => {
    S.glory.sort = ev.target.value;
    renderGlory();
  });
  $('#gloryFetchBtn').addEventListener('click', fetchGlory);
  $('#gloryCopyBtn').addEventListener('click', copyGloryUids);
  $('#gloryClanId').addEventListener('keydown', ev => {
    if (ev.key === 'Enter') { ev.preventDefault(); fetchGlory(); }
  });

  $('#autoScroll').addEventListener('change', ev => {
    S.autoScroll = ev.target.checked;
    if (S.autoScroll) $('#console').scrollTop = $('#console').scrollHeight;
  });

  $$('.eye').forEach(btn => {
    btn.addEventListener('click', () => {
      const input = document.getElementById(btn.dataset.eye);
      if (!input) return;
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.textContent = show ? 'HIDE' : 'SHOW';
    });
  });

  // enter key on clan inputs
  ['clanId', 'matchClanId'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('keydown', ev => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        if (id === 'clanId') previewGuild();
      }
    });
  });
}

/* ═══════════════════════════ BOOT ═══════════════════════════ */
function clock() {
  const el = $('#clock');
  if (el) el.textContent = new Date().toLocaleTimeString('en-GB', { hour12: false });
}

function boot() {
  setTab(S.tab);
  bindStaticSegments();
  bindEvents();
  setGlorySrc(S.glorySrc, false);
  renderGlory();
  clock();
  setInterval(clock, 1000);
  refresh();
  setInterval(refresh, 1500);
}

document.addEventListener('DOMContentLoaded', boot);
