/* Live SSE logs drawer — incremental append, keyboard resize, clean shutdown handling. */
'use strict';

(() => {
  const STORAGE_KEY = 'sigoo-server-logs-v2';
  const ALLOWED_SOURCES = ['all', 'kokoro', 'kaldi', 'translation', 'setup', 'server'];
  let prefs = { open: false, source: 'all', height: 240 };
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    if (saved && typeof saved === 'object') {
      if (typeof saved.open === 'boolean') prefs.open = saved.open;
      if (ALLOWED_SOURCES.includes(saved.source)) prefs.source = saved.source;
      if (typeof saved.height === 'number' && Number.isFinite(saved.height)) prefs.height = saved.height;
    }
  } catch {}
  const savePrefs = () => { try { localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs)); } catch {} };

  const fab = document.getElementById('logs-fab');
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

  filter.value = prefs.source;
  window.SigooSelect?.enhance(filter, { compact: true, placement: 'top', align: 'left', minMenuWidth: 142 });

  function maxDrawerHeight() {
    return Math.max(120, Math.round(window.innerHeight * 0.6));
  }

  function applyHeight(h) {
    const raw = typeof h === 'number' && Number.isFinite(h) ? h : 240;
    const max = maxDrawerHeight();
    const clamped = Math.round(Math.max(120, Math.min(max, raw)));
    body.style.height = `${clamped}px`;
    prefs.height = clamped;
    resize.setAttribute('aria-valuemin', '120');
    resize.setAttribute('aria-valuemax', String(max));
    resize.setAttribute('aria-valuenow', String(clamped));
    if (!dock.classList.contains('collapsed')) {
      const dockH = Math.round(dock.getBoundingClientRect().height || clamped + 56);
      document.documentElement.style.setProperty('--logs-h', `${dockH + 24}px`);
    }
  }

  function setOpen(open, moveFocus = false) {
    dock.classList.toggle('collapsed', !open);
    fab.setAttribute('aria-expanded', String(open));
    fab.classList.toggle('is-active', open);
    document.body.classList.toggle('logs-open', open);
    prefs.open = open;
    savePrefs();
    if (open) {
      applyHeight(prefs.height);
      body.scrollTop = body.scrollHeight;
      if (moveFocus) closeBtn.focus();
    } else {
      document.documentElement.style.removeProperty('--logs-h');
      if (moveFocus) fab.focus();
    }
  }

  applyHeight(prefs.height);
  setOpen(prefs.open, false);

  window.addEventListener('resize', () => applyHeight(prefs.height));

  let drag = null;
  resize.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    drag = { y: e.clientY, h: body.getBoundingClientRect().height };
    document.body.style.userSelect = 'none';
    resize.setPointerCapture(e.pointerId);
  });
  resize.addEventListener('pointermove', e => {
    if (drag) applyHeight(drag.h + drag.y - e.clientY);
  });
  const endDrag = () => {
    if (!drag) return;
    drag = null;
    document.body.style.userSelect = '';
    savePrefs();
  };
  resize.addEventListener('pointerup', endDrag);
  resize.addEventListener('pointercancel', endDrag);
  resize.addEventListener('keydown', e => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      applyHeight(prefs.height + (e.key === 'ArrowUp' ? 28 : -28));
      savePrefs();
    }
  });

  fab.addEventListener('click', () => setOpen(dock.classList.contains('collapsed'), true));
  closeBtn.addEventListener('click', () => setOpen(false, true));

  window.addEventListener('keydown', e => {
    const tag = document.activeElement?.tagName;
    const editable = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || document.activeElement?.isContentEditable;
    const popovers = ['theme-popover', 'model-info-popover', 'remove-confirm-popover'];
    const anyPopoverOpen = popovers.some(id => { const el = document.getElementById(id); return el && !el.hidden; }) || Boolean(document.querySelector('[data-ka-confirming]'));
    if (e.key === 'Escape' && !dock.classList.contains('collapsed') && !editable && !anyPopoverOpen) {
      e.preventDefault();
      setOpen(false, true);
      return;
    }
    if (e.key === '`' && !e.ctrlKey && !e.metaKey && !e.altKey && !editable) {
      e.preventDefault();
      setOpen(dock.classList.contains('collapsed'), true);
    }
  });

  let events = [];
  let renderedEvents = [];
  let paused = false;
  let bufferedWhilePaused = 0;
  let lastId = 0;
  let initialBurstDone = false;
  let initialBurstTimer = null;
  let eventFlushTimer = null;
  let pendingCustomEvents = new Set();

  function setConnState(label, isLive) {
    conn.textContent = label;
    conn.classList.toggle('live', isLive);
  }

  function matchesFilter(ev) {
    const src = filter.value;
    const q = search.value.trim().toLowerCase();
    if (src !== 'all' && ev.source !== src) return false;
    if (q && !ev.message.toLowerCase().includes(q) && !String(ev.source || '').toLowerCase().includes(q)) return false;
    return true;
  }

  function createLogLine(ev) {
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
    return row;
  }

  function filteredEvents() {
    return events.filter(matchesFilter);
  }

  function syncSaveBtn() {
    saveBtn.disabled = body.querySelectorAll('.log-line').length === 0;
  }

  function syncPauseBtn() {
    pauseBtn.textContent = paused ? (bufferedWhilePaused > 0 ? `Resume (${bufferedWhilePaused})` : 'Resume') : 'Pause';
    pauseBtn.classList.toggle('active', paused);
    pauseBtn.setAttribute('aria-pressed', String(paused));
  }

  function fullRender() {
    const follow = body.scrollHeight - body.scrollTop - body.clientHeight < 50;
    const list = filteredEvents();
    renderedEvents = list.slice();
    if (!list.length) {
      const empty = document.createElement('div');
      empty.className = 'logs-empty';
      empty.textContent = events.length ? 'No matching logs.' : 'Waiting for logs…';
      body.replaceChildren(empty);
    } else {
      const frag = document.createDocumentFragment();
      for (const ev of list) frag.append(createLogLine(ev));
      body.replaceChildren(frag);
    }
    syncSaveBtn();
    if (follow) body.scrollTop = body.scrollHeight;
  }

  function appendIncremental(ev) {
    if (paused) {
      if (matchesFilter(ev)) {
        bufferedWhilePaused++;
        syncPauseBtn();
      }
      return;
    }
    if (!matchesFilter(ev)) return;
    const follow = body.scrollHeight - body.scrollTop - body.clientHeight < 50;
    body.querySelector('.logs-empty')?.remove();
    body.append(createLogLine(ev));
    renderedEvents.push(ev);
    while (body.childElementCount > 500) body.firstElementChild.remove();
    if (renderedEvents.length > 500) renderedEvents = renderedEvents.slice(-500);
    syncSaveBtn();
    if (follow) body.scrollTop = body.scrollHeight;
  }

  function emitDebounced(eventName) {
    pendingCustomEvents.add(eventName);
    if (eventFlushTimer) return;
    eventFlushTimer = setTimeout(() => {
      eventFlushTimer = null;
      const names = [...pendingCustomEvents];
      pendingCustomEvents.clear();
      for (const name of names) window.dispatchEvent(new CustomEvent(name));
    }, 180);
  }

  function receive(msg) {
    let ev;
    try { ev = JSON.parse(msg.data); } catch { return; }
    if (!ev || typeof ev.id !== 'number' || ev.id <= lastId) return;
    lastId = ev.id;
    events.push(ev);
    if (events.length > 500) events = events.slice(-500);
    appendIncremental(ev);
    if (!conn.classList.contains('live')) setConnState('Live', true);

    // Avoid flooding /api/overview during initial SSE backlog replay.
    if (!initialBurstDone) {
      clearTimeout(initialBurstTimer);
      initialBurstTimer = setTimeout(() => { initialBurstDone = true; }, 450);
      return;
    }
    if (ev.type === 'job') emitDebounced('sigoo-job');
    if (ev.type === 'setup') emitDebounced('sigoo-setup');
  }

  let stream = null;
  let stoppedByServer = false;

  function connect() {
    if (stream) { stream.close(); stream = null; }
    stoppedByServer = false;
    stream = new EventSource(lastId > 0 ? `/events?after=${lastId}` : '/events');
    stream.onopen = () => {
      setConnState('Live', true);
      initialBurstDone = false;
      clearTimeout(initialBurstTimer);
      initialBurstTimer = setTimeout(() => { initialBurstDone = true; }, 450);
    };
    stream.onerror = () => {
      if (stoppedByServer) return;
      setConnState('Reconnecting…', false);
    };
    stream.addEventListener('log', receive);
    stream.addEventListener('job', receive);
    stream.addEventListener('setup', receive);
    stream.addEventListener('gap', () => setConnState('Live · trimmed', true));
    stream.addEventListener('reset', () => {
      lastId = 0;
      events = [];
      bufferedWhilePaused = 0;
      syncPauseBtn();
      setConnState('Live · reconnected', true);
      fullRender();
    });
    stream.addEventListener('shutdown', () => {
      stoppedByServer = true;
      lastId = 0;
      setConnState('Server stopped', false);
      stream?.close();
      stream = null;
    });
  }

  pauseBtn.addEventListener('click', () => {
    paused = !paused;
    if (!paused) {
      bufferedWhilePaused = 0;
      fullRender();
    }
    syncPauseBtn();
  });
  clearBtn.addEventListener('click', () => {
    events = [];
    bufferedWhilePaused = 0;
    syncPauseBtn();
    fullRender();
  });
  window.addEventListener('sigoo-reconnect', () => { if (!stream) connect(); });
  filter.addEventListener('change', () => {
    prefs.source = filter.value;
    savePrefs();
    bufferedWhilePaused = 0;
    syncPauseBtn();
    fullRender();
  });
  search.addEventListener('input', () => {
    bufferedWhilePaused = 0;
    syncPauseBtn();
    fullRender();
  });
  saveBtn.addEventListener('click', () => {
    const list = renderedEvents;
    if (!list.length) return;
    const content = list
      .map(e => [e.timestamp, e.level, e.source, e.job_id || null, e.message].filter(Boolean).join(' '))
      .join('\n');
    const url = URL.createObjectURL(new Blob([content], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'sigoo-server.log';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  window.addEventListener('pagehide', () => { stream?.close(); stream = null; });
  window.addEventListener('pageshow', e => { if (e.persisted && !stream) connect(); });

  connect();
  syncSaveBtn();
})();
