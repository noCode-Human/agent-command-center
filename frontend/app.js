const S = {
  tasks:  [],
  agents: [],
  sel:    null,   // selected task id
  sse:    null,   // active EventSource
};

// ── Utils ─────────────────────────────────────────────────────────────

const $  = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
const strip = s => s.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '');

function ago(ts) {
  if (!ts) return '';
  const d = Date.now() - ts;
  if (d < 60_000)     return 'just now';
  if (d < 3_600_000)  return `${Math.floor(d / 60_000)}m ago`;
  if (d < 86_400_000) return `${Math.floor(d / 3_600_000)}h ago`;
  return `${Math.floor(d / 86_400_000)}d ago`;
}

const agentById = id => S.agents.find(a => a.id === id);

// ── API ───────────────────────────────────────────────────────────────

async function api(method, path, body) {
  const r = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.status === 204) return null;
  const d = await r.json();
  if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
  return d;
}

// ── Data ──────────────────────────────────────────────────────────────

async function loadAgents() {
  try {
    S.agents = await api('GET', '/api/agents');
    renderAgentBar();
    populateAgentSelects();
  } catch(e) {
    console.error('agents:', e);
  }
}

async function poll() {
  try {
    S.tasks = await api('GET', '/api/tasks');
    renderBoard();
    if (S.sel) {
      const t = S.tasks.find(t => t.id === S.sel);
      if (t) patchDetail(t);
    }
  } catch(e) {
    console.error('poll:', e);
  }
}

// ── Agent bar ─────────────────────────────────────────────────────────

function renderAgentBar() {
  $('agent-bar').innerHTML = S.agents.map(a => `
    <div class="pill${a.available ? ' on' : ''}" style="--c:${a.color || '#888'}">
      <span class="dot"></span>${esc(a.name)}
    </div>
  `).join('');
}

function populateAgentSelects() {
  const opts = '<option value="">— assign later —</option>' +
    S.agents.map(a =>
      `<option value="${a.id}"${a.available ? '' : ' disabled'}>${esc(a.name)}${a.available ? '' : ' (unavailable)'}</option>`
    ).join('');
  const sel = $('f-agent');
  if (sel) sel.innerHTML = opts;
}

// ── Board ─────────────────────────────────────────────────────────────

const COLS = [
  { id: 'backlog', label: 'Backlog' },
  { id: 'running', label: 'Running' },
  { id: 'done',    label: 'Done'    },
  { id: 'failed',  label: 'Failed'  },
];

function renderBoard() {
  const board = $('board');

  if (!board.querySelector('.col')) {
    board.innerHTML = COLS.map(c => `
      <div class="col" data-status="${c.id}">
        <div class="col-head">
          <span class="col-label">${c.label}</span>
          <span class="col-count" id="n-${c.id}">0</span>
        </div>
        <div class="cards" id="cards-${c.id}"></div>
        ${c.id === 'backlog' ? '<button class="add-btn" id="add-btn">+ New Task</button>' : ''}
      </div>
    `).join('');
    $('add-btn').addEventListener('click', openModal);
  }

  const byStatus = {};
  COLS.forEach(c => { byStatus[c.id] = []; });
  S.tasks.forEach(t => {
    const s = byStatus[t.status] ? t.status : 'failed';
    byStatus[s].push(t);
  });

  COLS.forEach(({ id }) => {
    $(`n-${id}`).textContent = byStatus[id].length;
    const container = $(`cards-${id}`);
    container.innerHTML = byStatus[id].map(cardHTML).join('');
    container.querySelectorAll('.card').forEach(el => {
      el.addEventListener('click', () => openDetail(el.dataset.id));
    });
  });
}

function cardHTML(t) {
  const agent = agentById(t.agent_id);
  const ts = t.started_at || t.created_at;
  return `
    <div class="card ${t.status}${t.id === S.sel ? ' sel' : ''}" data-id="${t.id}">
      <div class="card-title">${esc(t.title)}</div>
      <div class="card-meta">
        <span class="badge" style="--c:${agent?.color || '#555'}">${esc(agent?.name || 'unassigned')}</span>
        <span class="card-time">${ago(ts)}</span>
        ${t.status === 'running' ? '<span class="pulse"></span>' : ''}
      </div>
    </div>
  `;
}

// ── Detail panel ──────────────────────────────────────────────────────

function openDetail(id) {
  const t = S.tasks.find(t => t.id === id);
  if (!t) return;

  stopSSE();
  S.sel = id;

  $('detail').classList.remove('hidden');
  renderDetail(t);
  renderBoard(); // update selected state on cards

  if (t.status === 'running') {
    startSSE(id);
  }
}

function closeDetail() {
  stopSSE();
  S.sel = null;
  $('detail').classList.add('hidden');
  renderBoard();
}

function renderDetail(t) {
  const agentOpts = S.agents.map(a =>
    `<option value="${a.id}"${t.agent_id === a.id ? ' selected' : ''}${a.available ? '' : ' disabled'}>${esc(a.name)}${a.available ? '' : ' (unavailable)'}</option>`
  ).join('');

  $('detail').innerHTML = `
    <div class="det-head">
      <span class="status-pill ${t.status}" id="d-status">${t.status}</span>
      <button class="close-btn" id="det-close">✕</button>
    </div>
    <div class="det-body">
      <input id="d-title" class="d-title" type="text" value="${esc(t.title)}" placeholder="Task title" autocomplete="off">
      <div class="field">
        <label>Prompt / Description</label>
        <textarea id="d-desc" rows="5" placeholder="Detailed instructions for the agent...">${esc(t.description || '')}</textarea>
      </div>
      <div class="field">
        <label>Working Directory <span class="hint">(overrides agent default)</span></label>
        <input id="d-dir" type="text" value="${esc(t.working_dir || '')}" placeholder="/path/to/your/project" autocomplete="off">
      </div>
      <div class="field">
        <label>Agent</label>
        <select id="d-agent">
          <option value="">— assign agent —</option>
          ${agentOpts}
        </select>
      </div>
      <div class="det-actions" id="det-actions"></div>
      <div class="field output-field">
        <label>Output</label>
        <div class="output-log" id="output-log"></div>
      </div>
    </div>
  `;

  // Set output without XSS risk
  const log = $('output-log');
  if (t.output) {
    log.textContent = strip(t.output);
  } else {
    log.innerHTML = '<span class="no-output">No output yet.</span>';
  }

  renderDetailActions(t);
  wireDetail(t.id);
}

function renderDetailActions(t) {
  const el = $('det-actions');
  if (!el) return;
  if (t.status === 'running') {
    el.innerHTML = `<button class="btn red" id="d-cancel">⬛ Cancel</button><button class="btn ghost" id="d-delete">Delete</button>`;
    $('d-cancel').onclick = () => doCancel(t.id);
  } else {
    const agentId = $('d-agent')?.value || t.agent_id;
    el.innerHTML = `<button class="btn purple" id="d-run"${agentId ? '' : ' disabled'}>▶ Dispatch</button><button class="btn ghost" id="d-delete">Delete</button>`;
    $('d-run').onclick = () => {
      const aid = $('d-agent').value || t.agent_id;
      const dir = $('d-dir').value.trim() || null;
      if (aid) doDispatch(t.id, aid, dir);
    };
  }
  $('d-delete').onclick = () => { if (confirm('Delete this task?')) doDelete(t.id); };
}

function patchDetail(t) {
  const badge = $('d-status');
  if (badge) { badge.className = `status-pill ${t.status}`; badge.textContent = t.status; }

  const hasCancel = !!$('d-cancel');
  const hasRun    = !!$('d-run');
  if (t.status === 'running' && !hasCancel) renderDetailActions(t);
  if (t.status !== 'running' && !hasRun)    renderDetailActions(t);
}

function wireDetail(taskId) {
  $('det-close').onclick = closeDetail;

  $('d-title').addEventListener('blur', e => {
    const title = e.target.value.trim();
    const t = S.tasks.find(x => x.id === taskId);
    if (title && t && title !== t.title) patchTask(taskId, { title });
  });

  $('d-desc').addEventListener('blur', e => {
    const t = S.tasks.find(x => x.id === taskId);
    if (t && e.target.value !== (t.description || '')) patchTask(taskId, { description: e.target.value });
  });

  $('d-dir').addEventListener('blur', e => {
    const t = S.tasks.find(x => x.id === taskId);
    const dir = e.target.value.trim() || null;
    if (t && dir !== (t.working_dir || null)) patchTask(taskId, { working_dir: dir });
  });

  $('d-agent').addEventListener('change', e => {
    const agent_id = e.target.value || null;
    patchTask(taskId, { agent_id });
    const btn = $('d-run');
    if (btn) btn.disabled = !agent_id;
  });
}

// ── SSE ───────────────────────────────────────────────────────────────

function startSSE(taskId) {
  stopSSE();
  const es = new EventSource(`/api/tasks/${taskId}/stream`);
  S.sse = es;

  es.addEventListener('output', e => appendOutput(JSON.parse(e.data).text));

  es.addEventListener('done', e => {
    const { status } = JSON.parse(e.data);
    const t = S.tasks.find(x => x.id === taskId);
    if (t) t.status = status;
    renderBoard();
    if (t) patchDetail({ ...t, status });
    stopSSE();
  });

  es.onerror = () => stopSSE();
}

function stopSSE() {
  S.sse?.close();
  S.sse = null;
}

function appendOutput(text) {
  const log = $('output-log');
  if (!log) return;
  if (log.querySelector('.no-output')) log.innerHTML = '';

  const atBottom = log.scrollHeight - log.clientHeight - log.scrollTop < 60;
  const last = log.lastChild;
  if (last?.nodeType === Node.TEXT_NODE) {
    last.textContent += strip(text);
  } else {
    log.appendChild(document.createTextNode(strip(text)));
  }
  if (atBottom) log.scrollTop = log.scrollHeight;
}

// ── Task actions ──────────────────────────────────────────────────────

async function doDispatch(taskId, agentId, workingDir) {
  try {
    const t = await api('POST', `/api/tasks/${taskId}/run`, { agent_id: agentId, working_dir: workingDir });
    syncTask(t);
    renderBoard();
    patchDetail(t);
    startSSE(taskId);
  } catch(e) { alert(`Dispatch failed: ${e.message}`); }
}

async function doCancel(taskId) {
  try {
    const t = await api('POST', `/api/tasks/${taskId}/cancel`);
    syncTask(t);
    stopSSE();
    renderBoard();
    patchDetail(t);
  } catch(e) { alert(`Cancel failed: ${e.message}`); }
}

async function doDelete(taskId) {
  try {
    await api('DELETE', `/api/tasks/${taskId}`);
    S.tasks = S.tasks.filter(t => t.id !== taskId);
    closeDetail();
  } catch(e) { alert(`Delete failed: ${e.message}`); }
}

async function patchTask(taskId, fields) {
  try {
    const t = await api('PATCH', `/api/tasks/${taskId}`, fields);
    syncTask(t);
    renderBoard();
  } catch(e) { console.error('patch failed:', e); }
}

function syncTask(t) {
  const i = S.tasks.findIndex(x => x.id === t.id);
  if (i >= 0) S.tasks[i] = t; else S.tasks.unshift(t);
}

// ── Modal ─────────────────────────────────────────────────────────────

function openModal() {
  $('modal-bg').classList.remove('hidden');
  setTimeout(() => $('f-title').focus(), 50);
}

function closeModal() {
  $('modal-bg').classList.add('hidden');
  $('create-form').reset();
}

// ── Init ─────────────────────────────────────────────────────────────

async function init() {
  await loadAgents();
  await poll();
  setInterval(poll, 3000);

  $('modal-close-btn').onclick  = closeModal;
  $('modal-cancel-btn').onclick = closeModal;
  $('modal-bg').onclick = e => { if (e.target === $('modal-bg')) closeModal(); };

  $('create-form').onsubmit = async e => {
    e.preventDefault();
    const title       = $('f-title').value.trim();
    const description = $('f-desc').value;
    const working_dir = $('f-dir').value.trim() || null;
    const agent_id    = $('f-agent').value || null;
    try {
      const task = await api('POST', '/api/tasks', { title, description, working_dir, agent_id });
      S.tasks.unshift(task);
      closeModal();
      renderBoard();
      openDetail(task.id);
    } catch(e) { alert(`Create failed: ${e.message}`); }
  };

  document.addEventListener('keydown', e => {
    const tag = document.activeElement?.tagName;
    if (e.key === 'Escape') {
      if (!$('modal-bg').classList.contains('hidden')) closeModal();
      else if (S.sel) closeDetail();
    }
    if (e.key === 'n' && !e.metaKey && !e.ctrlKey && !e.altKey && (tag === 'BODY' || !tag)) {
      openModal();
    }
  });
}

document.addEventListener('DOMContentLoaded', init);
