/* Floating pill + pitch-black live SSE logs drawer for Sigoo Server. */
'use strict';

(() => {
  const STORAGE_KEY = 'sigoo-server-logs-v2';
  let prefs = { open: false, source: 'all', height: 240 };
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    if (saved && typeof saved === 'object') prefs = { ...prefs, ...saved };
  } catch {}
  const savePrefs = () => { try { localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs)); } catch {} };

  const fab = document.getElementById('logs-fab');
  const fabDot = document.getElementById('logs-fab-dot');
  const dock = document.getElementById('logs-dock');
  if (!dock || !fab) return;
  const resize = document.getElementById('logs-resize');
  const conn = document.getElementById('logs-conn');
  const filter = document.getElementById('logs-filter');
  const search = document.getElementById('logs-search');
  const pauseBtn = document.getElementById('logs-pause');
  const clearBtn = document.getElementById('logs-clear');
  const saveBtn = document.getElementById('logs-save');
  const closeBtn = document.getElementById('logs-toggle');
  const body = document.getElementById('logs-body');

  if (['all', 'kokoro', 'kaldi', 'translation', 'setup', 'server'].includes(prefs.source)) {
    filter.value = prefs.source;
  }

  function applyHeight(h) {
    const clamped = Math.round(Math.max(120, Math.min(window.innerHeight * 0.6, h)));
    body.style.height = `${clamped}px`;
    prefs.height = clamped;
  }

  function setOpen(open) {
    dock.classList.toggle('collapsed', !open);
    fab.hidden = open;
    fab.setAttribute('aria-expanded', String(open));
    prefs.open = open;
    savePrefs();
    if (open) body.scrollTop = body.scrollHeight;
  }

  applyHeight(prefs.height || 240);
  setOpen(Boolean(prefs.open));

  let drag = null;
  resize.addEventListener('pointerdown', e => {
    drag = { y: e.clientY, h: body.getBoundingClientRect().height };
    resize.setPointerCapture(e.pointerId);
  });
  resize.addEventListener('pointermove', e => {
    if (drag) applyHeight(drag.h + drag.y - e.clientY);
  });
  resize.addEventListener('pointerup', () => { drag = null; savePrefs(); });
  resize.addEventListener('pointercancel', () => { drag = null; });

  fab.addEventListener('click', () => setOpen(true));
  closeBtn.addEventListener('click', () => setOpen(false));

  window.addEventListener('keydown', e => {
    if (e.key === '`' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      e.preventDefault();
      setOpen(dock.classList.contains('collapsed'));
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
    const frag = document.createDocumentFragment();
    for (const ev of filteredEvents()) {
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
    if (!paused) scheduleRender();
    if (ev.type === 'job') window.dispatchEvent(new CustomEvent('sigoo-job', { detail: ev }));
    if (ev.type === 'setup') window.dispatchEvent(new CustomEvent('sigoo-setup', { detail: ev }));
  }

  const stream = new EventSource('/events');
  stream.onopen = () => {
    conn.textContent = 'live';
    conn.classList.add('live');
    fabDot.classList.add('live');
  };
  stream.onerror = () => {
    conn.textContent = 'reconnecting…';
    conn.classList.remove('live');
    fabDot.classList.remove('live');
  };
  stream.addEventListener('log', receive);
  stream.addEventListener('job', receive);
  stream.addEventListener('setup', receive);
  stream.addEventListener('gap', () => { conn.textContent = 'live · trimmed'; });
  stream.addEventListener('reset', () => {
    lastId = 0; clearedAt = 0; events = [];
    conn.textContent = 'reconnected';
    render();
  });

  pauseBtn.addEventListener('click', () => {
    paused = !paused;
    pauseBtn.textContent = paused ? 'Resume' : 'Pause';
    if (!paused) render();
  });
  clearBtn.addEventListener('click', () => { clearedAt = lastId; render(); });
  filter.addEventListener('change', () => { prefs.source = filter.value; savePrefs(); render(); });
  search.addEventListener('input', () => render());
  saveBtn.addEventListener('click', () => {
    const content = filteredEvents()
      .map(e => `${e.timestamp} ${e.level} ${e.source} ${e.job_id || ''} ${e.message}`)
      .join('\n');
    const url = URL.createObjectURL(new Blob([content], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url; a.download = 'sigoo-server.log'; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  window.addEventListener('pagehide', () => stream.close());
  window.SigooLogs = {
    open: (source) => {
      if (source) { filter.value = source; prefs.source = source; savePrefs(); render(); }
      setOpen(true);
    },
  };
})();
