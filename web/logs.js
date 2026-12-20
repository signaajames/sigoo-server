/* Collapsible live SSE log dock for Sigoo Server. */
'use strict';

(() => {
  const STORAGE_KEY = 'sigoo-server-logs';
  let prefs = { collapsed: true, source: 'all', height: 210 };
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    if (saved && typeof saved === 'object') prefs = { ...prefs, ...saved };
  } catch {}
  const savePrefs = () => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs)); } catch {}
  };

  const dock = document.getElementById('logs-dock');
  if (!dock) return;
  const bar = document.getElementById('logs-bar');
  const resize = document.getElementById('logs-resize');
  const conn = document.getElementById('logs-conn');
  const preview = document.getElementById('logs-preview');
  const filter = document.getElementById('logs-filter');
  const search = document.getElementById('logs-search');
  const pauseBtn = document.getElementById('logs-pause');
  const clearBtn = document.getElementById('logs-clear');
  const saveBtn = document.getElementById('logs-save');
  const toggleBtn = document.getElementById('logs-toggle');
  const body = document.getElementById('logs-body');

  if (['all', 'kokoro', 'kaldi', 'translation', 'setup', 'server'].includes(prefs.source)) {
    filter.value = prefs.source;
  }

  function applyHeight(h) {
    const clamped = Math.round(Math.max(100, Math.min(window.innerHeight * 0.6, h)));
    body.style.height = `${clamped}px`;
    prefs.height = clamped;
    updateDockSpace();
  }

  function updateDockSpace() {
    const open = !dock.classList.contains('collapsed');
    const total = open ? 36 + (prefs.height || 210) : 36;
    document.documentElement.style.setProperty('--dock-height', `${total}px`);
  }

  function setCollapsed(collapsed) {
    dock.classList.toggle('collapsed', collapsed);
    toggleBtn.textContent = collapsed ? 'Expand' : 'Hide';
    toggleBtn.setAttribute('aria-expanded', String(!collapsed));
    prefs.collapsed = collapsed;
    updateDockSpace();
    savePrefs();
    if (!collapsed) body.scrollTop = body.scrollHeight;
  }

  applyHeight(prefs.height || 210);
  setCollapsed(prefs.collapsed !== false);

  let resizeStart = null;
  resize.addEventListener('pointerdown', e => {
    resizeStart = { y: e.clientY, h: body.getBoundingClientRect().height };
    resize.setPointerCapture(e.pointerId);
  });
  resize.addEventListener('pointermove', e => {
    if (resizeStart) applyHeight(resizeStart.h + resizeStart.y - e.clientY);
  });
  resize.addEventListener('pointerup', () => { resizeStart = null; savePrefs(); });
  resize.addEventListener('pointercancel', () => { resizeStart = null; });

  bar.addEventListener('click', e => {
    if (e.target.closest('.logs-controls')) return;
    setCollapsed(!dock.classList.contains('collapsed'));
  });
  toggleBtn.addEventListener('click', () => setCollapsed(!dock.classList.contains('collapsed')));

  window.addEventListener('keydown', e => {
    if (e.key === '`' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      e.preventDefault();
      setCollapsed(!dock.classList.contains('collapsed'));
    }
  });

  let events = [];
  let paused = false;
  let clearedAt = 0;
  let lastId = 0;
  let raf = null;

  function scheduleRender() {
    if (raf === null) {
      raf = requestAnimationFrame(() => {
        raf = null;
        if (!paused) render();
      });
    }
  }

  function filteredEvents() {
    const src = filter.value;
    const q = search.value.trim().toLowerCase();
    return events.filter(ev => {
      if (ev.id <= clearedAt) return false;
      if (src !== 'all' && ev.source !== src) return false;
      if (q && !ev.message.toLowerCase().includes(q) && !ev.source.toLowerCase().includes(q)) return false;
      return true;
    });
  }

  function render() {
    const follow = body.scrollHeight - body.scrollTop - body.clientHeight < 50;
    const list = filteredEvents();
    const frag = document.createDocumentFragment();
    for (const ev of list) {
      const row = document.createElement('div');
      row.className = 'log-line';
      row.dataset.level = ev.level || 'INFO';
      const t = document.createElement('time');
      t.textContent = new Date(ev.timestamp).toLocaleTimeString([], { hour12: false });
      const s = document.createElement('span');
      s.className = 'log-src';
      s.textContent = ev.source || 'server';
      const l = document.createElement('span');
      l.className = 'log-lvl';
      l.textContent = ev.level || 'INFO';
      const m = document.createElement('span');
      m.textContent = (ev.job_id ? `[${ev.job_id.slice(0, 7)}] ` : '') + ev.message;
      row.append(t, s, l, m);
      frag.append(row);
    }
    body.replaceChildren(frag);
    if (follow) body.scrollTop = body.scrollHeight;
  }

  function receive(msg) {
    const ev = JSON.parse(msg.data);
    if (ev.id <= lastId) return;
    lastId = ev.id;
    events.push(ev);
    if (events.length > 500) events = events.slice(-500);
    preview.textContent = `${ev.source}: ${ev.message}`;
    if (!paused) scheduleRender();
    if (ev.type === 'job') window.dispatchEvent(new CustomEvent('sigoo-job', { detail: ev }));
    if (ev.type === 'setup') window.dispatchEvent(new CustomEvent('sigoo-setup', { detail: ev }));
  }

  const stream = new EventSource('/events');
  stream.onopen = () => {
    conn.textContent = 'live';
    conn.classList.add('live');
  };
  stream.onerror = () => {
    conn.textContent = 'reconnecting…';
    conn.classList.remove('live');
  };
  stream.addEventListener('log', receive);
  stream.addEventListener('job', receive);
  stream.addEventListener('setup', receive);
  stream.addEventListener('gap', () => { conn.textContent = 'live · trimmed'; });
  stream.addEventListener('reset', () => {
    lastId = 0;
    clearedAt = 0;
    events = [];
    conn.textContent = 'reconnected';
    render();
  });

  pauseBtn.addEventListener('click', () => {
    paused = !paused;
    pauseBtn.textContent = paused ? 'Resume' : 'Pause';
    if (!paused) render();
  });
  clearBtn.addEventListener('click', () => {
    clearedAt = lastId;
    render();
  });
  filter.addEventListener('change', () => {
    prefs.source = filter.value;
    savePrefs();
    render();
  });
  search.addEventListener('input', () => render());
  saveBtn.addEventListener('click', () => {
    const content = filteredEvents()
      .map(e => `${e.timestamp} ${e.level} ${e.source} ${e.job_id || ''} ${e.message}`)
      .join('\n');
    const url = URL.createObjectURL(new Blob([content], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'sigoo-server.log';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  window.addEventListener('pagehide', () => stream.close());
  window.SigooLogs = {
    open: (source) => {
      if (source) { filter.value = source; prefs.source = source; savePrefs(); render(); }
      setCollapsed(false);
    },
  };
})();
