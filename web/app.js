/* Sigoo Server SPA — rectilinear studio, flat rows, smooth transitions, zero bloat. */
'use strict';

(() => {
  const $ = id => document.getElementById(id);
  const el = (tag, text = '', className = '') => {
    const node = document.createElement(tag);
    if (text !== '') node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  const isMac = /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent || '');
  const modKeyLabel = isMac ? '⌘+Enter' : 'Ctrl+Enter';
  const prefersReducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const scrollTopSafe = () => window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'instant' : 'smooth' });

  const fmtBytes = bytes => {
    if (!bytes || bytes <= 0) return '0 MB';
    if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
    if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`;
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  };
  const fmtDuration = sec => {
    const s = Math.max(0, Math.floor(sec || 0));
    if (s >= 86400) return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
    if (s >= 3600) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
    if (s >= 60) return `${Math.floor(s / 60)}m ${s % 60}s`;
    return `${s}s`;
  };
  const fmtClock = sec => {
    const s = Math.max(0, Math.ceil(sec || 0));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };
  const fmtMediaTime = sec => {
    const s = Math.max(0, Math.floor(sec || 0));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };
  const fmtLocalTime = iso => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  function toneNumber(syllable) {
    if (/[āēīōūǖĀĒĪŌŪǕ]/.test(syllable)) return 1;
    if (/[áéíóúǘÁÉÍÓÚǗ]/.test(syllable)) return 2;
    if (/[ǎěǐǒǔǚǍĚǏǑǓǙ]/.test(syllable)) return 3;
    if (/[àèìòùǜÀÈÌÒÙǛ]/.test(syllable)) return 4;
    return 0;
  }
  function renderTonePinyin(container, pinyin) {
    container.replaceChildren();
    const parts = String(pinyin || '').split(/\s+/).filter(Boolean);
    parts.forEach((part, idx) => {
      if (idx > 0) container.append(document.createTextNode(' '));
      const span = el('span', part, `tone-${toneNumber(part)}`);
      span.lang = 'zh-Latn-pinyin';
      container.append(span);
    });
  }

  function animateSwap(node) {
    if (!node || prefersReducedMotion()) return;
    node.classList.remove('swap-in');
    void node.offsetWidth;
    node.classList.add('swap-in');
  }

  function setStateText(node, text, kind = '') {
    if (!node) return;
    node.className = `state-text ${kind}`.trim();
    node.textContent = text;
  }

  const makeLoader = () => {
    const s = el('span', '', 'spinner');
    s.setAttribute('aria-hidden', 'true');
    s.append(document.createElement('i'));
    return s;
  };

  function setBtnLoading(btn, loading, loadingLabel = '') {
    if (!btn) return;
    if (loading) {
      if (!btn.dataset.origLabel) btn.dataset.origLabel = btn.textContent;
      btn.classList.add('is-loading');
      btn.setAttribute('aria-busy', 'true');
      btn.disabled = true;
      btn.replaceChildren(makeLoader(), el('span', loadingLabel || btn.dataset.origLabel));
    } else {
      btn.classList.remove('is-loading');
      btn.removeAttribute('aria-busy');
      if (btn.dataset.origLabel) {
        btn.textContent = btn.dataset.origLabel;
        delete btn.dataset.origLabel;
      }
    }
  }

  function updateWorkerStrip(container, key, { installed, loaded, busyLabel, memText, idleNodeId, fallbackText }) {
    if (!container) return;
    const modeKey = !installed ? 'missing' : busyLabel ? `busy:${busyLabel}` : loaded ? `loaded:${memText}` : `idle:${fallbackText}`;
    if (container.dataset.modeKey === modeKey) return;
    container.dataset.modeKey = modeKey;
    container.replaceChildren();
    if (!installed) {
      container.append(el('span', 'Not downloaded yet', 'state-text warn'));
    } else if (busyLabel) {
      container.append(makeLoader(), el('span', busyLabel, 'state-text'));
    } else if (loaded) {
      const idleSpan = el('strong', '—');
      idleSpan.id = idleNodeId;
      container.append(el('strong', memText), el('span', '·'), el('span', 'Auto-unload '), idleSpan);
    } else {
      container.append(el('span', fallbackText));
    }
  }

  async function apiError(res) {
    try {
      const data = await res.json();
      if (typeof data.detail === 'string') return data.detail;
      if (data.detail?.error) return data.detail.error;
      if (Array.isArray(data.detail) && data.detail[0]?.msg) return data.detail[0].msg;
      return data.error || `Request failed (${res.status})`;
    } catch {
      return `Request failed (${res.status})`;
    }
  }

  function toast(message, kind = '') {
    const stack = $('toast-stack');
    while (stack.childElementCount >= 3) stack.firstElementChild.remove();
    const item = el('div', message, `toast ${kind}`.trim());
    if (kind === 'danger') item.setAttribute('role', 'alert');
    let timer = null;
    const dismiss = () => {
      clearTimeout(timer);
      if (!item.isConnected || item.classList.contains('is-leaving')) return;
      item.classList.add('is-leaving');
      setTimeout(() => item.remove(), 170);
    };
    const startTimer = () => { timer = setTimeout(dismiss, kind === 'danger' ? 4200 : 2600); };
    item.addEventListener('click', dismiss);
    item.addEventListener('pointerenter', () => clearTimeout(timer));
    item.addEventListener('pointerleave', startTimer);
    stack.append(item);
    startTimer();
  }

  async function copyText(text, btn) {
    try {
      await navigator.clipboard.writeText(text);
      toast('Copied', 'ok');
      if (btn) {
        const orig = btn.dataset.origCopyLabel || btn.textContent;
        btn.dataset.origCopyLabel = orig;
        btn.textContent = 'Copied';
        animateSwap(btn);
        clearTimeout(Number(btn.dataset.copyTimer || 0));
        btn.dataset.copyTimer = String(setTimeout(() => {
          btn.textContent = orig;
          delete btn.dataset.origCopyLabel;
        }, 1400));
      }
    } catch {
      toast('Copy failed', 'danger');
    }
  }

  function syncRovingTabindex(group, selector) {
    const items = [...group.querySelectorAll(selector)].filter(b => !b.disabled);
    if (!items.length) return;
    const active = items.find(b => b.classList.contains('active') || b.getAttribute('aria-checked') === 'true' || b.getAttribute('aria-selected') === 'true') || items[0];
    for (const item of items) item.tabIndex = item === active ? 0 : -1;
  }

  function wireRadioGroupKeys(group, selector, onSelect, moveOnly = false) {
    group.addEventListener('keydown', e => {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
      const items = [...group.querySelectorAll(selector)].filter(b => !b.disabled);
      const idx = items.indexOf(document.activeElement);
      if (idx === -1 || !items.length) return;
      e.preventDefault();
      let next = idx;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (idx + 1) % items.length;
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (idx - 1 + items.length) % items.length;
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = items.length - 1;
      items.forEach((it, i) => { it.tabIndex = i === next ? 0 : -1; });
      items[next].focus();
      if (!moveOnly) onSelect(items[next]);
    });
  }

  const infoIconSvg = () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    rect.setAttribute('x', '4'); rect.setAttribute('y', '4'); rect.setAttribute('width', '16'); rect.setAttribute('height', '16'); rect.setAttribute('rx', '3');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M12 16v-4m0-4h.01');
    svg.append(rect, path);
    return svg;
  };

  $('sp-kbd-hint').textContent = modKeyLabel;
  $('tr-kbd-hint').textContent = modKeyLabel;

  /* ------------------------------------------------------------------ *
   * Global State (declared before navigate/applyAppearance run!)
   * ------------------------------------------------------------------ */
  let state = null;
  let receivedAt = 0;
  let online = false;
  let fetchSeq = 0;
  const pendingActions = new Set(); // independent per-worker flags
  const savingIdleKeys = new Set();
  let removingId = null;
  let verifyingIds = new Set();
  let verifyResults = new Map();
  let kaConfirmDeleteId = null;
  let kaConfirmInspectorDelete = false;
  let addrMode = 'lan';
  let lastDisplayedUrl = '';
  let modelRowMap = new Map(); // id -> { row, sig, els }
  let openInfoId = null;
  let openConfirmId = null;
  let activeHoverSeg = null;
  let spHistorySig = '';
  let spErrorsSig = '';
  let kaJobsSig = '';
  let trHistorySig = '';
  let trErrorsSig = '';
  let trSpeakAbort = null;
  let trSpeakSeq = 0;
  const modelInfoPopover = $('model-info-popover');
  const removeConfirmPopover = $('remove-confirm-popover');
  const enhanceSelects = () => {
    window.SigooSelect?.enhance($('sp-voice'), { searchable: true, minMenuWidth: 248, searchPlaceholder: 'Search voices…' });
    window.SigooSelect?.enhance($('tr-source'), { searchable: true, minMenuWidth: 260, searchPlaceholder: 'Search languages…' });
    window.SigooSelect?.enhance($('tr-target'), { searchable: true, minMenuWidth: 260, searchPlaceholder: 'Search languages…' });
  };
  enhanceSelects();
  document.addEventListener('sigoo-select-open', () => {
    setThemePopoverOpen(false, false);
    closeModelInfoPopover(false);
    closeRemoveConfirmPopover(false);
  });

  /* ------------------------------------------------------------------ *
   * Appearance & Theme Popover
   * ------------------------------------------------------------------ */
  const UI_PREFS_KEY = 'sigoo-server-ui-v2';
  let uiPrefs = { theme: 'dark', accent: 'neutral', grid: 'static', addrMode: 'lan', trSource: 'zho_Hans', trTarget: 'eng_Latn', trBeams: 4 };
  try {
    const saved = JSON.parse(localStorage.getItem(UI_PREFS_KEY) || '{}');
    if (saved && typeof saved === 'object') uiPrefs = { ...uiPrefs, ...saved };
    if (!['dark', 'charcoal', 'light'].includes(uiPrefs.theme)) uiPrefs.theme = 'dark';
    if (!['neutral', 'ocean', 'forest', 'sand'].includes(uiPrefs.accent)) uiPrefs.accent = 'neutral';
    if (!['static', 'drift', 'off'].includes(uiPrefs.grid)) uiPrefs.grid = 'static';
  } catch {}
  addrMode = uiPrefs.addrMode === 'local' ? 'local' : 'lan';
  const saveUiPrefs = () => { try { localStorage.setItem(UI_PREFS_KEY, JSON.stringify(uiPrefs)); } catch {} };

  function syncThemeColorMeta() {
    const meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) return;
    const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
    if (bg) meta.content = bg;
  }

  function applyAppearance() {
    document.documentElement.dataset.theme = uiPrefs.theme;
    document.documentElement.dataset.accent = uiPrefs.accent;
    document.documentElement.dataset.grid = uiPrefs.grid;
    syncThemeColorMeta();
    document.querySelectorAll('[data-set-theme]').forEach(b => {
      const on = b.dataset.setTheme === uiPrefs.theme;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    document.querySelectorAll('[data-set-accent]').forEach(b => {
      const on = b.dataset.setAccent === uiPrefs.accent;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    document.querySelectorAll('[data-set-grid]').forEach(b => {
      const on = b.dataset.setGrid === uiPrefs.grid;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    dotBackdrop?.rebuild();
    dotBackdrop?.setMode(uiPrefs.grid);
    spWave?.render();
    kaWave?.render();
  }

  const themePopover = $('theme-popover');
  const themeTrigger = $('theme-trigger');
  function setThemePopoverOpen(open, restoreFocus = false) {
    themePopover.hidden = !open;
    themeTrigger.setAttribute('aria-expanded', String(open));
    if (open) {
      window.SigooSelect?.closeAll();
      clearStorageHover();
      closeModelInfoPopover(false);
      closeRemoveConfirmPopover(false);
      themePopover.querySelector('button')?.focus();
    } else if (restoreFocus) {
      themeTrigger.focus();
    }
  }
  themeTrigger.addEventListener('click', e => {
    e.stopPropagation();
    setThemePopoverOpen(themePopover.hidden, false);
  });
  document.addEventListener('click', e => {
    if (!themePopover.hidden && !themePopover.contains(e.target) && !themeTrigger.contains(e.target)) {
      setThemePopoverOpen(false, false);
    }
  });
  themePopover.addEventListener('focusout', () => {
    requestAnimationFrame(() => {
      if (!themePopover.hidden && !themePopover.contains(document.activeElement) && document.activeElement !== themeTrigger) {
        setThemePopoverOpen(false, false);
      }
    });
  });
  document.querySelectorAll('[data-set-theme]').forEach(b => b.addEventListener('click', () => { uiPrefs.theme = b.dataset.setTheme; saveUiPrefs(); applyAppearance(); }));
  document.querySelectorAll('[data-set-accent]').forEach(b => b.addEventListener('click', () => { uiPrefs.accent = b.dataset.setAccent; saveUiPrefs(); applyAppearance(); }));
  document.querySelectorAll('[data-set-grid]').forEach(b => b.addEventListener('click', () => { uiPrefs.grid = b.dataset.setGrid; saveUiPrefs(); applyAppearance(); }));

  /* ------------------------------------------------------------------ *
   * Routing + Sliding Underline Nav Indicator
   * ------------------------------------------------------------------ */
  const ROUTE_TO_PATH = { overview: '/', models: '/models', speech: '/kokoro', kaldi: '/kaldi', translation: '/translation' };
  const ROUTE_TITLES = {
    overview: 'Sigoo Server',
    models: 'Models · Sigoo Server',
    speech: 'Speech · Sigoo Server',
    kaldi: 'Pronunciation · Sigoo Server',
    translation: 'Translate · Sigoo Server',
  };
  function pathToRoute(pathname) {
    const p = pathname.replace(/\/+$/, '') || '/';
    if (p === '/models' || p === '/setup') return 'models';
    if (p === '/kokoro' || p === '/speech') return 'speech';
    if (p === '/kaldi' || p === '/kaldi/dashboard') return 'kaldi';
    if (p === '/translation') return 'translation';
    return 'overview';
  }
  let activeRoute = pathToRoute(location.pathname);

  function updateNavIndicator(instant = false) {
    const nav = $('primary-nav');
    const indicator = $('nav-indicator');
    const active = nav.querySelector('.nav-tab.active');
    if (!active) { indicator.style.opacity = '0'; return; }
    if (instant) {
      indicator.classList.remove('is-animated');
    } else {
      indicator.classList.add('is-animated');
    }
    indicator.style.width = `${active.offsetWidth}px`;
    indicator.style.transform = `translateX(${active.offsetLeft}px)`;
    indicator.style.opacity = '1';
    if (instant) {
      void indicator.offsetWidth;
      indicator.classList.add('is-animated');
    }
  }

  function navigate(route, push = true) {
    if (!ROUTE_TO_PATH[route]) route = 'overview';
    if (activeRoute === 'translation' && route !== 'translation') stopTrSpeech();
    activeRoute = route;
    document.title = ROUTE_TITLES[route] || 'Sigoo Server';
    clearStorageHover();
    window.SigooSelect?.closeAll();
    closeModelInfoPopover(false);
    closeRemoveConfirmPopover(false);
    document.querySelectorAll('.view').forEach(v => {
      const on = v.id === `view-${route}`;
      v.classList.toggle('active', on);
      v.classList.toggle('animate-in', on && push);
    });
    document.querySelectorAll('.nav-tab').forEach(t => {
      const on = t.dataset.route === route;
      t.classList.toggle('active', on);
      if (on) t.setAttribute('aria-current', 'page');
      else t.removeAttribute('aria-current');
    });
    updateNavIndicator(!push);
    if (push && location.pathname !== ROUTE_TO_PATH[route]) history.pushState({ route }, '', ROUTE_TO_PATH[route]);
    if (push) {
      window.scrollTo({ top: 0, behavior: 'instant' });
      const activeView = $(`view-${route}`);
      activeView?.querySelector('h1')?.focus({ preventScroll: true });
    }
    if (route === 'speech') spWave?.render();
    if (route === 'kaldi') kaWave?.render();
    if (route === 'translation' && state) renderTranslation();
  }

  window.addEventListener('resize', () => { updateNavIndicator(true); clearStorageHover(); });
  document.fonts?.ready?.then(() => updateNavIndicator(true));

  document.addEventListener('click', e => {
    const target = e.target.closest('[data-route]');
    if (!target || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    if (target.tagName === 'A') e.preventDefault();
    navigate(target.dataset.route);
  });
  window.addEventListener('popstate', () => navigate(pathToRoute(location.pathname), false));
  window.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      if (!themePopover.hidden) { setThemePopoverOpen(false, true); return; }
      if (!modelInfoPopover.hidden) { closeModelInfoPopover(true); return; }
      if (!removeConfirmPopover.hidden) { closeRemoveConfirmPopover(true); return; }
      if (kaConfirmDeleteId !== null) {
        const prevId = kaConfirmDeleteId;
        kaConfirmDeleteId = null;
        renderKaldi();
        $('ka-jobs-list').querySelector(`[data-ka-delete="${prevId}"]`)?.focus();
        return;
      }
      if (kaConfirmInspectorDelete) {
        kaConfirmInspectorDelete = false;
        $('ka-delete-job').textContent = 'Delete';
        $('ka-delete-job').focus();
        return;
      }
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (!themePopover.hidden || !modelInfoPopover.hidden || !removeConfirmPopover.hidden) return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || document.activeElement?.isContentEditable) return;
    const map = { '1': 'overview', '2': 'models', '3': 'speech', '4': 'kaldi', '5': 'translation' };
    if (map[e.key]) { e.preventDefault(); navigate(map[e.key]); }
  });

  /* ------------------------------------------------------------------ *
   * Visual Effects (backdrop + waveforms; zero dot-ripple overlays)
   * ------------------------------------------------------------------ */
  const { DotBackdrop, WaveformView } = window.SigooEffects;
  const dotBackdrop = new DotBackdrop($('dot-canvas'));

  const spAudio = $('sp-audio');
  const spWave = new WaveformView($('sp-waveform'), sec => {
    if (spAudio.src && Number.isFinite(spAudio.duration)) spAudio.currentTime = Math.min(spAudio.duration, Math.max(0, sec));
  });
  const kaPlayback = $('ka-playback');
  const kaWave = new WaveformView($('ka-waveform'), sec => {
    if (kaPlayback.src && Number.isFinite(kaPlayback.duration)) kaPlayback.currentTime = Math.min(kaPlayback.duration, Math.max(0, sec));
  });

  applyAppearance();
  navigate(activeRoute, false);

  /* ------------------------------------------------------------------ *
   * Overview
   * ------------------------------------------------------------------ */
  function setEngineRowState(node, text, cls = '') {
    node.className = `ov-row-state ${cls}`.trim();
    node.textContent = text;
  }

  function updateAddressBar(forceAnimate = false) {
    $('ov-addr-toggle').querySelectorAll('.segment-btn').forEach(b => {
      const on = b.dataset.addr === addrMode;
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', String(on));
    });
    syncRovingTabindex($('ov-addr-toggle'), '[data-addr]');
    if (!state) return;
    const net = state.setup?.system?.network;
    const localUrl = net?.local_url || `http://localhost:${location.port || 1111}`;
    const lanUrl = state.setup?.client_server_url || net?.primary_lan_url;
    const usingFallback = addrMode === 'lan' && !lanUrl;
    const nextUrl = addrMode === 'local' ? localUrl : (lanUrl || localUrl);
    const urlNode = $('ov-active-url');
    if (nextUrl !== lastDisplayedUrl || forceAnimate) {
      urlNode.textContent = nextUrl;
      if (lastDisplayedUrl || forceAnimate) animateSwap(urlNode);
      lastDisplayedUrl = nextUrl;
    }
    const addrNote = $('ov-addr-note');
    addrNote.hidden = !usingFallback;
    if (usingFallback) addrNote.textContent = 'No LAN address detected (showing localhost)';
    $('ov-copy-btn').disabled = !online;
    if (healthOpen) {
      const serverDetail = $('ov-health-list').querySelector('[data-check-id="server"] > span:last-child');
      if (serverDetail) serverDetail.textContent = nextUrl;
    }
  }

  function selectAddrMode(btn) {
    if (!btn || btn.dataset.addr === addrMode) return;
    addrMode = btn.dataset.addr;
    uiPrefs.addrMode = addrMode;
    saveUiPrefs();
    updateAddressBar(true);
  }
  $('ov-addr-toggle').addEventListener('click', e => selectAddrMode(e.target.closest('[data-addr]')));
  wireRadioGroupKeys($('ov-addr-toggle'), '[data-addr]', selectAddrMode);
  $('ov-copy-btn').addEventListener('click', () => copyText($('ov-active-url').textContent.trim(), $('ov-copy-btn')));

  let healthOpen = false;
  $('ov-check-btn').addEventListener('click', async () => {
    const btn = $('ov-check-btn');
    const summary = $('ov-check-summary');
    const list = $('ov-health-list');
    if (healthOpen && !btn.disabled) {
      healthOpen = false;
      list.hidden = true;
      summary.hidden = true;
      btn.setAttribute('aria-expanded', 'false');
      btn.textContent = 'Check health';
      return;
    }
    btn.disabled = true;
    btn.replaceChildren(makeLoader(), el('span', 'Checking…'));
    try {
      const res = await fetch('/setup/self-test', { method: 'POST' });
      if (!res.ok) throw new Error(await apiError(res));
      const data = await res.json();
      const activeUrl = $('ov-active-url').textContent.trim();
      const checks = data.checks.map(c => c.id === 'server' && activeUrl && activeUrl !== 'Unavailable' ? { ...c, detail: activeUrl } : c);
      const passed = checks.filter(c => c.ok).length;
      summary.hidden = false;
      setStateText(summary, data.all_ready ? `All ${passed} passed` : `${passed} of ${checks.length} ready`, data.all_ready ? 'ok' : 'warn');
      animateSwap(summary);
      list.hidden = false;
      healthOpen = true;
      btn.setAttribute('aria-expanded', 'true');
      list.replaceChildren(...checks.map((check, i) => {
        const item = el('div', '', 'health-item');
        item.dataset.checkId = check.id;
        item.style.setProperty('--i', String(i));
        const left = el('div', '', 'health-item-left');
        left.append(el('span', check.ok ? '✓' : '!', `health-mark ${check.ok ? '' : 'warn'}`.trim()), el('strong', check.label));
        item.append(left, el('span', check.detail));
        return item;
      }));
      btn.textContent = 'Hide health';
    } catch (err) {
      healthOpen = false;
      summary.hidden = false;
      setStateText(summary, err.message || 'Check failed', 'danger');
      list.hidden = true;
      btn.setAttribute('aria-expanded', 'false');
      btn.textContent = 'Check health';
    } finally {
      btn.disabled = !online;
    }
  });

  function renderOverview() {
    if (!state) return;
    const { kokoro, kaldi, translation: tr, setup } = state;
    const byId = Object.fromEntries(setup.components.map(c => [c.id, c]));
    const ffmpegOk = Boolean(setup.system.tools?.ffmpeg);

    const kReady = Boolean(byId.kokoro?.installed);
    const kaldiReady = Boolean(kaldi.ready && ffmpegOk);
    const tReady = Boolean(byId.nllb?.installed);
    const readyCount = [kReady, kaldiReady, tReady].filter(Boolean).length;

    $('ov-copy').textContent = readyCount === 3 && ffmpegOk
      ? 'Local speech, pronunciation, and translation for Sigoo.'
      : !ffmpegOk
        ? 'FFmpeg is missing — MP3 output and pronunciation need FFmpeg.'
        : `${readyCount} of 3 engines ready. Open Models to finish setup.`;

    updateAddressBar(false);

    if (!byId.kokoro?.installed) {
      setEngineRowState($('ov-kokoro-state'), 'Missing', 'warn');
      $('ov-kokoro-sub').textContent = 'Chinese & English speech';
    } else if (!ffmpegOk) {
      $('ov-kokoro-sub').textContent = 'Chinese & English speech · FLAC/WAV (needs FFmpeg for MP3)';
      setEngineRowState(
        $('ov-kokoro-state'),
        kokoro.model_loaded ? (kokoro.gpu_allocated_bytes > 0 ? `${fmtBytes(kokoro.gpu_allocated_bytes)} GPU` : 'Loaded') : 'Idle',
        kokoro.model_loaded ? 'ok' : '',
      );
    } else {
      $('ov-kokoro-sub').textContent = byId.kokoro.details ? `Chinese & English speech · ${byId.kokoro.details}` : 'Chinese & English speech';
      setEngineRowState(
        $('ov-kokoro-state'),
        kokoro.model_loaded ? (kokoro.gpu_allocated_bytes > 0 ? `${fmtBytes(kokoro.gpu_allocated_bytes)} GPU` : 'Loaded') : 'Idle',
        kokoro.model_loaded ? 'ok' : '',
      );
    }

    if (!kaldi.ready) {
      setEngineRowState($('ov-kaldi-state'), 'Missing', 'warn');
      $('ov-kaldi-sub').textContent = 'Pronunciation scoring & voice search';
    } else if (!ffmpegOk) {
      setEngineRowState($('ov-kaldi-state'), 'Needs ffmpeg', 'warn');
    } else {
      const pCount = ka.phrases.length;
      $('ov-kaldi-sub').textContent = pCount ? `Pronunciation & voice search · ${pCount} phrases` : 'Pronunciation scoring & voice search';
      setEngineRowState($('ov-kaldi-state'), kaldi.worker_loaded ? `${fmtBytes(kaldi.worker_resident_bytes)} RAM` : 'Idle', kaldi.worker_loaded ? 'ok' : '');
    }

    if (!byId.nllb?.installed) {
      setEngineRowState($('ov-trans-state'), 'Missing', 'warn');
      $('ov-trans-sub').textContent = 'Offline translation';
    } else {
      $('ov-trans-sub').textContent = byId.nllb.details ? `Offline translation · ${byId.nllb.details}` : 'Offline translation';
      setEngineRowState(
        $('ov-trans-state'),
        tr.model_loaded ? (tr.gpu_allocated_bytes > 0 ? `${fmtBytes(tr.gpu_allocated_bytes)} GPU` : 'Loaded') : 'Idle',
        tr.model_loaded ? 'ok' : '',
      );
    }

    const hw = setup.system.hardware;
    const plat = setup.system.platform;
    const svc = setup.system.service;
    $('ov-host-line').textContent = [hw.gpu.name, plat.os, `${fmtBytes(hw.disk_free_bytes)} free`, svc.active ? 'Background service' : null].filter(Boolean).join(' · ');
    $('ov-check-btn').disabled = !online;
  }

  /* ------------------------------------------------------------------ *
   * Models — Rock-solid Tooltip + Flat Single-Column Rows + Info Popover
   * ------------------------------------------------------------------ */
  const componentById = id => (state?.setup?.components || []).find(c => c.id === id);
  const componentName = id => componentById(id)?.name || id;

  const MODEL_ORDER = ['kokoro', 'kaldi', 'nllb'];
  const SEG_INFO = {
    kokoro: { label: 'Kokoro-82M', cls: 'seg-speech', ids: ['kokoro'] },
    kaldi: { label: 'Kaldi', cls: 'seg-kaldi', ids: ['kaldi_model', 'kaldi_engine'] },
    nllb: { label: 'NLLB-200', cls: 'seg-trans', ids: ['nllb'] },
  };
  let storageMetrics = { kokoro: 0, kaldi: 0, nllb: 0, total: 0 };

  function showStorageHover(segKey) {
    const info = SEG_INFO[segKey];
    if (!info || !storageMetrics.total) return;
    const bytes = storageMetrics[segKey] || 0;
    if (!bytes) return;
    const pct = Math.round((bytes / Math.max(storageMetrics.total, 1)) * 100);
    const track = $('storage-bar-track');
    const segBtn = $(`storage-bar-${segKey}`);
    const tooltip = $('storage-tooltip');
    const inner = $('storage-tooltip-inner');
    const wasVisible = tooltip.classList.contains('is-visible');

    activeHoverSeg = segKey;
    track.classList.add('has-hover');
    track.querySelectorAll('.storage-seg').forEach(s => {
      const on = s.dataset.seg === segKey;
      s.classList.toggle('is-hovered', on);
      if (on) s.setAttribute('aria-describedby', 'storage-tooltip');
      else s.removeAttribute('aria-describedby');
    });
    $('storage-legend').querySelectorAll('.legend-item').forEach(l => l.classList.toggle('is-hovered', l.dataset.seg === segKey));
    $('models-list').querySelectorAll('.model-row').forEach(r => r.classList.toggle('is-highlighted', info.ids.includes(r.dataset.componentId)));

    inner.replaceChildren(
      el('span', '', `legend-swatch ${info.cls}`),
      el('strong', info.label),
      el('span', `${fmtBytes(bytes)} · ${pct}%`, 'storage-tooltip-meta'),
    );

    const wrapRect = $('storage-bar-wrap').getBoundingClientRect();
    const segRect = segBtn.getBoundingClientRect();
    const tipWidth = inner.offsetWidth || 140;
    const center = (segRect.left + segRect.width / 2) - wrapRect.left;
    const clamped = Math.max(tipWidth / 2, Math.min(wrapRect.width - tipWidth / 2, center));

    // Prevent initial jump from left:0 when first appearing!
    if (!wasVisible) {
      tooltip.classList.add('no-slide');
      tooltip.style.left = `${clamped}px`;
      void tooltip.offsetWidth;
      tooltip.classList.remove('no-slide');
    } else {
      tooltip.style.left = `${clamped}px`;
    }
    tooltip.setAttribute('aria-hidden', 'false');
    tooltip.classList.add('is-visible');
  }

  function clearStorageHover() {
    activeHoverSeg = null;
    $('storage-bar-track').classList.remove('has-hover');
    $('storage-bar-track').querySelectorAll('.storage-seg').forEach(s => {
      s.classList.remove('is-hovered');
      s.removeAttribute('aria-describedby');
    });
    $('storage-legend').querySelectorAll('.legend-item').forEach(l => l.classList.remove('is-hovered'));
    $('models-list').querySelectorAll('.model-row').forEach(r => r.classList.remove('is-highlighted'));
    const tooltip = $('storage-tooltip');
    tooltip.classList.remove('is-visible');
    tooltip.setAttribute('aria-hidden', 'true');
  }

  function focusSegmentTarget(segKey) {
    const info = SEG_INFO[segKey];
    const row = info ? $('models-list').querySelector(`[data-component-id="${info.ids[0]}"]`) : null;
    if (!row) return;
    row.scrollIntoView({ behavior: prefersReducedMotion() ? 'instant' : 'smooth', block: 'nearest' });
    showStorageHover(segKey);
    const segBtn = $(`storage-bar-${segKey}`);
    setTimeout(() => { if (activeHoverSeg === segKey && !segBtn?.matches(':hover')) clearStorageHover(); }, 1800);
  }

  for (const key of Object.keys(SEG_INFO)) {
    const seg = $(`storage-bar-${key}`);
    seg.addEventListener('pointerenter', () => showStorageHover(key));
    seg.addEventListener('focus', () => showStorageHover(key));
    seg.addEventListener('pointerleave', clearStorageHover);
    seg.addEventListener('blur', clearStorageHover);
    seg.addEventListener('click', () => focusSegmentTarget(key));
  }

  /* Floating Info & Remove-Confirm Popovers (re-query anchors so polls never detach them!) */
  const getInfoAnchor = id => id ? $('models-list').querySelector(`[data-info-trigger="${id}"]`) : null;
  const getRemoveAnchor = id => id ? $('models-list').querySelector(`[data-remove-trigger="${id}"]`) : null;

  function positionPopoverNear(popover, anchor, alignRight = true) {
    if (!anchor) return;
    const r = anchor.getBoundingClientRect();
    const row = anchor.closest('.model-row');
    const pw = popover.offsetWidth || 320;
    const ph = popover.offsetHeight || 170;
    let left = alignRight && row ? row.getBoundingClientRect().right - pw : r.right - pw;
    left = Math.max(12, Math.min(window.innerWidth - pw - 12, left));
    let top = r.bottom + 8;
    if (top + ph > window.innerHeight - 12) top = Math.max(12, r.top - ph - 8);
    popover.style.left = `${left}px`;
    popover.style.top = `${top}px`;
  }

  function openModelInfoPopover(comp, anchorBtn) {
    if (openInfoId === comp.id) { closeModelInfoPopover(true); return; }
    window.SigooSelect?.closeAll();
    clearStorageHover();
    setThemePopoverOpen(false, false);
    closeRemoveConfirmPopover(false);
    const prev = getInfoAnchor(openInfoId);
    if (prev) { prev.classList.remove('is-active'); prev.setAttribute('aria-expanded', 'false'); }
    openInfoId = comp.id;
    anchorBtn.classList.add('is-active');
    anchorBtn.setAttribute('aria-expanded', 'true');

    const head = el('div', '', 'info-popover-head');
    head.append(el('strong', comp.name));
    const closeBtn = el('button', '×', 'row-action icon-only');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Close details');
    closeBtn.addEventListener('click', () => closeModelInfoPopover(true));
    head.append(closeBtn);

    const dl = el('dl', '', 'info-dl');
    const addRow = (term, valNode) => {
      const row = el('div', '', 'info-dl-row');
      const dd = document.createElement('dd');
      dd.append(valNode);
      row.append(el('dt', term), dd);
      dl.append(row);
    };
    const sourceUrl = source => {
      if (!source) return null;
      if (/^(hexgrad|facebook)\/[\w.-]+$/.test(source)) return `https://huggingface.co/${source}`;
      if (/^(github\.com|kaldi-asr\.org)\/[\w./-]+$/.test(source)) return `https://${source}`;
      return null;
    };
    const href = sourceUrl(comp.source);
    if (href) {
      const a = el('a', comp.source, 'mono text-link');
      a.href = href;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      addRow('Source', a);
    } else {
      addRow('Source', el('span', comp.source || '—', 'mono'));
    }
    addRow('License', el('span', comp.license || '—'));
    addRow('Storage', el('span', comp.storage_label || (comp.external ? 'Shared' : 'Local')));

    const pathWrap = el('div', '', 'info-path-box');
    pathWrap.append(el('span', comp.path || '—', 'info-path'));
    if (comp.path) {
      const cp = el('button', 'Copy path', 'text-link');
      cp.type = 'button';
      cp.style.justifySelf = 'start';
      cp.addEventListener('click', () => copyText(comp.path, cp));
      pathWrap.append(cp);
    }
    addRow('Path', pathWrap);

    modelInfoPopover.replaceChildren(head, dl);
    if (comp.removable_note) modelInfoPopover.append(el('p', comp.removable_note, 'info-note'));
    if (comp.requirements?.length) modelInfoPopover.append(el('p', `Missing build tools: ${comp.requirements.join(', ')}`, 'info-note'));

    modelInfoPopover.hidden = false;
    positionPopoverNear(modelInfoPopover, anchorBtn, true);
    closeBtn.focus();
  }

  function closeModelInfoPopover(restoreFocus = false) {
    if (!openInfoId) return;
    const prevId = openInfoId;
    const prevAnchor = getInfoAnchor(prevId);
    openInfoId = null;
    modelInfoPopover.hidden = true;
    if (prevAnchor) {
      prevAnchor.classList.remove('is-active');
      prevAnchor.setAttribute('aria-expanded', 'false');
      if (restoreFocus) prevAnchor.focus();
    }
  }

  function openRemoveConfirmPopover(comp, anchorBtn) {
    if (openConfirmId === comp.id) { closeRemoveConfirmPopover(true); return; }
    window.SigooSelect?.closeAll();
    clearStorageHover();
    setThemePopoverOpen(false, false);
    closeModelInfoPopover(false);
    const prev = getRemoveAnchor(openConfirmId);
    if (prev) { prev.classList.remove('is-active'); prev.setAttribute('aria-expanded', 'false'); }
    openConfirmId = comp.id;
    anchorBtn.classList.add('is-active');
    anchorBtn.setAttribute('aria-expanded', 'true');

    const title = el('strong', `Remove ${comp.name}?`);
    const noteText = comp.id === 'kaldi_engine'
      ? (comp.external
        ? 'Deletes the server binary only. Shared Kaldi files stay untouched.'
        : `Deletes the local worker and build files (${fmtBytes(comp.disk_bytes)}).`)
      : `Frees ${fmtBytes(comp.disk_bytes)} on disk. You can re-download it anytime.`;
    const note = el('p', noteText);
    const act = el('div', '', 'confirm-popover-actions');
    const cancel = el('button', 'Cancel', 'btn btn-sm btn-ghost');
    cancel.type = 'button';
    cancel.addEventListener('click', () => closeRemoveConfirmPopover(true));
    const confirmBtn = el('button', 'Remove', 'btn btn-sm btn-danger');
    confirmBtn.type = 'button';
    confirmBtn.addEventListener('click', () => {
      closeRemoveConfirmPopover(false);
      executeRemove(comp.id);
    });
    act.append(cancel, confirmBtn);
    removeConfirmPopover.replaceChildren(title, note, act);
    removeConfirmPopover.hidden = false;
    positionPopoverNear(removeConfirmPopover, anchorBtn, true);
    cancel.focus();
  }

  function closeRemoveConfirmPopover(restoreFocus = false) {
    if (!openConfirmId) return;
    const prevAnchor = getRemoveAnchor(openConfirmId);
    openConfirmId = null;
    removeConfirmPopover.hidden = true;
    if (prevAnchor) {
      prevAnchor.classList.remove('is-active');
      prevAnchor.setAttribute('aria-expanded', 'false');
      if (restoreFocus) prevAnchor.focus();
    }
  }

  document.addEventListener('click', e => {
    if (!modelInfoPopover.hidden && !modelInfoPopover.contains(e.target) && !e.target.closest('[data-info-trigger]')) {
      closeModelInfoPopover(false);
    }
    if (!removeConfirmPopover.hidden && !removeConfirmPopover.contains(e.target) && !e.target.closest('[data-remove-trigger]')) {
      closeRemoveConfirmPopover(false);
    }
  });
  modelInfoPopover.addEventListener('focusout', () => {
    requestAnimationFrame(() => {
      const anchor = getInfoAnchor(openInfoId);
      if (!modelInfoPopover.hidden && !modelInfoPopover.contains(document.activeElement) && document.activeElement !== anchor) {
        closeModelInfoPopover(false);
      }
    });
  });
  removeConfirmPopover.addEventListener('focusout', () => {
    requestAnimationFrame(() => {
      const anchor = getRemoveAnchor(openConfirmId);
      if (!removeConfirmPopover.hidden && !removeConfirmPopover.contains(document.activeElement) && document.activeElement !== anchor) {
        closeRemoveConfirmPopover(false);
      }
    });
  });
  window.addEventListener('scroll', () => {
    if (openInfoId && !modelInfoPopover.hidden) positionPopoverNear(modelInfoPopover, getInfoAnchor(openInfoId), true);
    if (openConfirmId && !removeConfirmPopover.hidden) positionPopoverNear(removeConfirmPopover, getRemoveAnchor(openConfirmId), true);
  }, { passive: true });
  window.addEventListener('resize', () => {
    if (openInfoId && !modelInfoPopover.hidden) positionPopoverNear(modelInfoPopover, getInfoAnchor(openInfoId), true);
    if (openConfirmId && !removeConfirmPopover.hidden) positionPopoverNear(removeConfirmPopover, getRemoveAnchor(openConfirmId), true);
  });

  async function triggerInstall(componentId) {
    const comp = componentById(componentId);
    const verb = comp?.kind === 'build' ? 'Building' : 'Downloading';
    verifyResults.delete(componentId);
    try {
      const res = await fetch(`/setup/components/${componentId}/install`, { method: 'POST' });
      if (!res.ok) throw new Error(await apiError(res));
      toast(`${verb} ${componentName(componentId)}…`, 'ok');
      refreshAll();
    } catch (err) { toast(err.message, 'danger'); }
  }

  async function triggerCancel(componentId) {
    try {
      const res = await fetch(`/setup/components/${componentId}/cancel`, { method: 'POST' });
      if (!res.ok) throw new Error(await apiError(res));
      toast(`Cancelling ${componentName(componentId)}…`);
      refreshAll();
    } catch (err) {
      toast(err.message || 'Could not cancel', 'danger');
    }
  }

  async function triggerVerify(componentId, silent = false) {
    verifyingIds.add(componentId);
    renderModels();
    try {
      const res = await fetch(`/setup/components/${componentId}/verify`, { method: 'POST' });
      if (!res.ok) throw new Error(await apiError(res));
      const data = await res.json();
      verifyResults.set(componentId, data);
      if (!silent) toast(data.summary, data.ok ? 'ok' : 'danger');
      return data;
    } catch (err) {
      verifyResults.set(componentId, { ok: false, summary: err.message, checked_files: 0, missing_files: ['error'] });
      if (!silent) toast(err.message, 'danger');
      return null;
    } finally {
      verifyingIds.delete(componentId);
      renderModels();
    }
  }

  async function executeRemove(componentId) {
    removingId = componentId;
    let removedOk = false;
    renderModels();
    try {
      const res = await fetch(`/setup/components/${componentId}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(await apiError(res));
      removedOk = true;
      verifyResults.delete(componentId);
      toast(`Removed ${componentName(componentId)}`);
      await refreshAll();
      await Promise.all([loadVoices(true), loadLanguages(true)]);
    } catch (err) {
      toast(err.message, 'danger');
    } finally {
      removingId = null;
      renderModels();
      if (activeRoute === 'models' && document.activeElement === document.body) {
        if (!removedOk) {
          getRemoveAnchor(componentId)?.focus();
        } else {
          const nextFocus = !$('verify-all-btn').disabled ? $('verify-all-btn') : (!$('install-core-btn').hidden && !$('install-core-btn').disabled ? $('install-core-btn') : null);
          nextFocus?.focus();
        }
      }
    }
  }

  $('verify-all-btn').addEventListener('click', async () => {
    const installed = (state?.setup?.components || []).filter(c => c.installed);
    if (!installed.length) return;
    const btn = $('verify-all-btn');
    setBtnLoading(btn, true, 'Verifying…');
    try {
      const results = await Promise.all(installed.map(c => triggerVerify(c.id, true)));
      const okCount = results.filter(r => r?.ok).length;
      toast(okCount === installed.length ? `All ${okCount} intact` : `${okCount} of ${installed.length} passed`, okCount === installed.length ? 'ok' : 'danger');
    } finally {
      setBtnLoading(btn, false);
      btn.disabled = !online || !installed.length;
    }
  });

  $('install-core-btn').addEventListener('click', async () => {
    const btn = $('install-core-btn');
    const missing = (state?.setup?.components || []).filter(c => !c.installed && c.kind === 'model');
    if (!missing.length) return;
    setBtnLoading(btn, true, 'Starting…');
    try {
      for (const c of missing) await triggerInstall(c.id);
    } finally {
      setBtnLoading(btn, false);
      renderModels();
    }
  });
  document.querySelectorAll('[data-quick-install]').forEach(b => b.addEventListener('click', () => { navigate('models'); triggerInstall(b.dataset.quickInstall); }));

  const ROW_META = {
    kokoro: { cat: 'Speech', route: 'speech', openTitle: 'Open Speech' },
    kaldi_model: { cat: 'Pronunciation model', route: 'kaldi', openTitle: 'Open Pronunciation' },
    kaldi_engine: { cat: 'Pronunciation engine', route: 'kaldi', openTitle: 'Open Pronunciation' },
    nllb: { cat: 'Translation', route: 'translation', openTitle: 'Open Translate' },
  };

  function ensureModelRow(compId) {
    if (modelRowMap.has(compId)) return modelRowMap.get(compId);
    const row = el('div', '', 'model-row');
    row.dataset.componentId = compId;
    row.dataset.accentBar = compId;

    const info = el('div', '', 'model-row-info');
    const head = el('div', '', 'model-row-head');
    const nameEl = el('strong', '', 'model-row-name');
    const catEl = el('span', '', 'model-row-cat');
    const tagEl = el('span', '', 'tag');
    tagEl.hidden = true;
    head.append(nameEl, catEl, tagEl);
    const descEl = el('span', '', 'model-row-desc');
    info.append(head, descEl);

    const meta = el('div', '', 'model-row-meta');
    const sizeEl = el('span', '');
    const detailEl = el('small', '');
    meta.append(sizeEl, detailEl);

    const actions = el('div', '', 'model-row-actions');
    const progressWrap = el('div', '', 'model-row-progress');
    progressWrap.hidden = true;
    const track = el('div', '', 'progress-track');
    const bar = el('div', '', 'progress-bar');
    track.append(bar);
    const cap = el('div', '', 'progress-caption');
    const stageEl = el('span', '');
    const bytesEl = el('span', '');
    cap.append(stageEl, bytesEl);
    progressWrap.append(track, cap);

    const errorEl = el('div', '', 'model-row-error');
    errorEl.hidden = true;

    row.append(info, meta, actions, progressWrap, errorEl);
    const entry = { row, nameEl, catEl, tagEl, descEl, sizeEl, detailEl, actions, progressWrap, bar, stageEl, bytesEl, errorEl, actionSig: '' };
    modelRowMap.set(compId, entry);
    return entry;
  }

  function updateModelRow(entry, comp) {
    const rm = ROW_META[comp.id] || { cat: comp.category, route: null, openTitle: '' };
    const task = comp.task || {};
    const busy = ['downloading', 'building', 'extracting'].includes(task.state);
    const isVerifying = verifyingIds.has(comp.id);
    const isRemoving = removingId === comp.id;
    const verifyRes = verifyResults.get(comp.id);
    const isExternalOnly = comp.installed && comp.external && !comp.removable;

    entry.nameEl.textContent = comp.name;
    entry.catEl.textContent = rm.cat;
    entry.descEl.textContent = comp.description;
    entry.sizeEl.textContent = comp.installed ? fmtBytes(comp.disk_bytes) : `~${fmtBytes(comp.estimated_bytes)}`;
    entry.detailEl.textContent = comp.details || '';

    if (busy) {
      entry.tagEl.hidden = false;
      entry.tagEl.className = 'tag accent';
      entry.tagEl.textContent = task.state === 'building' ? 'Building…' : task.state === 'extracting' ? 'Extracting…' : `${Math.round(task.progress || 0)}%`;
    } else if (!comp.installed) {
      entry.tagEl.hidden = false;
      entry.tagEl.className = `tag ${task.state === 'failed' ? 'danger' : 'warn'}`;
      entry.tagEl.textContent = task.state === 'failed' ? 'Failed' : 'Missing';
    } else {
      entry.tagEl.hidden = true;
    }

    // Update progress bar IN PLACE so CSS transition animates smoothly!
    entry.progressWrap.hidden = !busy;
    if (busy) {
      const indeterminate = task.progress == null || task.progress <= 1;
      entry.bar.classList.toggle('indeterminate', indeterminate);
      if (!indeterminate) entry.bar.style.width = `${Math.min(100, Math.max(2, task.progress))}%`;
      entry.stageEl.textContent = task.stage || 'Working…';
      entry.bytesEl.textContent = task.total_bytes > 0 && task.downloaded_bytes > 0 ? `${fmtBytes(task.downloaded_bytes)} / ${fmtBytes(task.total_bytes)}` : '';
    }
    entry.errorEl.hidden = !task.error;
    if (task.error) entry.errorEl.textContent = task.error;

    // Strict fixed-width grid slots -> ZERO horizontal shift on Verify or Remove!
    const actionSig = JSON.stringify({
      installed: comp.installed,
      busy,
      removable: comp.removable,
      isExternalOnly,
      isVerifying,
      isRemoving,
      verify: verifyRes ? `${verifyRes.ok}:${verifyRes.checked_files}:${verifyRes.missing_files?.length || 0}` : '',
      reqs: comp.requirements || [],
      online,
    });
    if (entry.actionSig === actionSig) {
      const infoBtn = entry.actions.querySelector('[data-info-trigger]');
      if (infoBtn) {
        const infoOn = openInfoId === comp.id;
        infoBtn.classList.toggle('is-active', infoOn);
        infoBtn.setAttribute('aria-expanded', String(infoOn));
      }
      const delBtn = entry.actions.querySelector('[data-remove-trigger]');
      if (delBtn) {
        const confirmOn = openConfirmId === comp.id;
        delBtn.classList.toggle('is-active', confirmOn);
        delBtn.setAttribute('aria-expanded', String(confirmOn));
      }
      return;
    }
    entry.actionSig = actionSig;

    const nodes = [];
    if (busy) {
      const cancelBtn = el('button', 'Cancel', 'row-action danger action-slot-full');
      cancelBtn.type = 'button';
      cancelBtn.setAttribute('aria-label', `Cancel ${comp.name}`);
      cancelBtn.addEventListener('click', () => triggerCancel(comp.id));
      nodes.push(cancelBtn);
    } else if (!comp.installed) {
      const dlBtn = el('button', comp.kind === 'build' ? 'Build' : 'Download', 'btn btn-primary btn-sm action-slot-full');
      dlBtn.type = 'button';
      if (comp.requirements?.length) {
        dlBtn.disabled = true;
        dlBtn.title = `Install first: ${comp.requirements.join(', ')}`;
      } else {
        dlBtn.disabled = !online;
        dlBtn.addEventListener('click', () => triggerInstall(comp.id));
      }
      nodes.push(dlBtn);
    } else {
      const verifyBtn = el('button', '', 'row-action action-slot-verify');
      verifyBtn.type = 'button';
      if (isVerifying) {
        verifyBtn.disabled = true;
        verifyBtn.replaceChildren(makeLoader(), el('span', 'Checking'));
      } else if (verifyRes) {
        const missCount = verifyRes.missing_files?.length || 0;
        verifyBtn.classList.add(verifyRes.ok ? 'ok' : 'warn');
        verifyBtn.textContent = verifyRes.ok ? `✓ ${verifyRes.checked_files} files` : `! ${missCount || 1} missing`;
        verifyBtn.setAttribute('aria-label', `Re-verify ${comp.name}: ${verifyRes.summary}`);
        verifyBtn.disabled = !online;
        verifyBtn.addEventListener('click', () => triggerVerify(comp.id));
      } else {
        verifyBtn.textContent = 'Verify';
        verifyBtn.setAttribute('aria-label', `Verify ${comp.name}`);
        verifyBtn.disabled = !online;
        verifyBtn.addEventListener('click', () => triggerVerify(comp.id));
      }
      nodes.push(verifyBtn);

      if (comp.removable) {
        const delBtn = el('button', isRemoving ? 'Removing…' : 'Remove', `row-action action-slot-remove${openConfirmId === comp.id ? ' is-active' : ''}`);
        delBtn.type = 'button';
        delBtn.dataset.removeTrigger = comp.id;
        delBtn.setAttribute('aria-label', `Remove ${comp.name}`);
        delBtn.setAttribute('aria-haspopup', 'dialog');
        delBtn.setAttribute('aria-expanded', String(openConfirmId === comp.id));
        delBtn.disabled = isRemoving || !online;
        delBtn.addEventListener('click', e => {
          e.stopPropagation();
          openRemoveConfirmPopover(comp, delBtn);
        });
        nodes.push(delBtn);
      } else if (isExternalOnly) {
        const ext = el('span', 'Shared', 'row-external-note action-slot-remove');
        ext.dataset.tip = comp.removable_note || 'Stored outside this server directory.';
        ext.tabIndex = 0;
        ext.setAttribute('aria-label', `Shared: ${ext.dataset.tip}`);
        nodes.push(ext);
      } else {
        nodes.push(el('span', '', 'action-slot-remove'));
      }
    }

    const infoBtn = el('button', '', `row-action icon-only${openInfoId === comp.id ? ' is-active' : ''}`);
    infoBtn.type = 'button';
    infoBtn.dataset.infoTrigger = comp.id;
    infoBtn.setAttribute('aria-label', `${comp.name} details`);
    infoBtn.setAttribute('aria-haspopup', 'dialog');
    infoBtn.setAttribute('aria-expanded', String(openInfoId === comp.id));
    infoBtn.title = 'Source, license & path';
    infoBtn.append(infoIconSvg());
    infoBtn.addEventListener('click', e => {
      e.stopPropagation();
      openModelInfoPopover(comp, infoBtn);
    });
    nodes.push(infoBtn);

    if (comp.installed && rm.route) {
      const openBtn = el('a', '→', 'row-action icon-only');
      openBtn.href = ROUTE_TO_PATH[rm.route];
      openBtn.dataset.route = rm.route;
      openBtn.title = rm.openTitle;
      openBtn.setAttribute('aria-label', rm.openTitle);
      nodes.push(openBtn);
    } else {
      nodes.push(el('span', ''));
    }

    entry.actions.replaceChildren(...nodes);
  }

  let legendBuilt = false;
  function renderModels() {
    if (!state) return;
    const { components, system } = state.setup;
    const byId = Object.fromEntries(components.map(c => [c.id, c]));

    const nllbBytes = byId.nllb?.disk_bytes || 0;
    const kaldiBytes = (byId.kaldi_model?.disk_bytes || 0) + (byId.kaldi_engine?.disk_bytes || 0);
    const kokoroBytes = byId.kokoro?.disk_bytes || 0;
    const totalUsed = nllbBytes + kaldiBytes + kokoroBytes;
    const freeBytes = system.hardware.disk_free_bytes || 0;
    const installedCount = components.filter(c => c.installed).length;
    const missingModels = components.filter(c => !c.installed && c.kind === 'model');
    const missingBuilds = components.filter(c => !c.installed && c.kind === 'build');

    storageMetrics = { nllb: nllbBytes, kaldi: kaldiBytes, kokoro: kokoroBytes, total: totalUsed };

    const hasSharedBytes = components.some(c => c.installed && c.external && !c.removable && c.disk_bytes > 0);
    $('models-used-label').textContent = hasSharedBytes ? 'Model disk (incl. shared)' : 'Model disk';
    $('models-used-bytes').textContent = fmtBytes(totalUsed);
    $('models-free-bytes').textContent = fmtBytes(freeBytes);

    const missingParts = [];
    if (missingModels.length) missingParts.push(`${missingModels.length} model${missingModels.length > 1 ? 's' : ''} missing`);
    if (missingBuilds.length) missingParts.push(`${missingBuilds.length} worker missing`);
    const missingNote = $('models-missing-note');
    missingNote.hidden = !missingParts.length;
    missingNote.textContent = missingParts.join(' · ');

    const denom = Math.max(totalUsed, 1);
    $('storage-bar-track').classList.remove('is-loading');
    for (const key of MODEL_ORDER) {
      const seg = $(`storage-bar-${key}`);
      const bytes = storageMetrics[key];
      const pct = Math.round((bytes / denom) * 100);
      seg.style.width = bytes ? `${(bytes / denom) * 100}%` : '0%';
      seg.hidden = !bytes;
      seg.setAttribute('aria-label', `${SEG_INFO[key].label}: ${fmtBytes(bytes)}, ${pct}%`);
    }

    const legend = $('storage-legend');
    const presentKeys = MODEL_ORDER.filter(k => storageMetrics[k] > 0);
    if (!legendBuilt || legend.dataset.keys !== presentKeys.join(',')) {
      legendBuilt = true;
      legend.dataset.keys = presentKeys.join(',');
      legend.replaceChildren(...presentKeys.map(key => {
        const info = SEG_INFO[key];
        const btn = el('button', '', 'legend-item');
        btn.type = 'button';
        btn.dataset.seg = key;
        btn.append(el('span', '', `legend-swatch ${info.cls}`), el('span', ''));
        btn.addEventListener('pointerenter', () => showStorageHover(key));
        btn.addEventListener('focus', () => showStorageHover(key));
        btn.addEventListener('pointerleave', clearStorageHover);
        btn.addEventListener('blur', clearStorageHover);
        btn.addEventListener('click', () => focusSegmentTarget(key));
        return btn;
      }));
    }
    for (const key of presentKeys) {
      const btn = legend.querySelector(`[data-seg="${key}"]`);
      if (!btn) continue;
      const bytes = storageMetrics[key];
      const pct = totalUsed ? Math.round((bytes / denom) * 100) : 0;
      btn.lastElementChild.textContent = `${SEG_INFO[key].label} ${fmtBytes(bytes)} (${pct}%)`;
    }

    const verifyAllBtn = $('verify-all-btn');
    if (!verifyAllBtn.classList.contains('is-loading')) {
      verifyAllBtn.disabled = !online || installedCount === 0;
    }

    const dlBtn = $('install-core-btn');
    if (!dlBtn.classList.contains('is-loading')) {
      dlBtn.hidden = missingModels.length === 0;
      dlBtn.textContent = `Download missing (${missingModels.length})`;
      dlBtn.disabled = !online;
    }

    const list = $('models-list');
    const ordered = [byId.kokoro, byId.kaldi_model, byId.kaldi_engine, byId.nllb].filter(Boolean);
    const hasSkeleton = list.querySelector('.skeleton-row') !== null;
    if (hasSkeleton || list.childElementCount !== ordered.length) {
      list.replaceChildren(...ordered.map(c => ensureModelRow(c.id).row));
    }
    for (const comp of ordered) {
      updateModelRow(ensureModelRow(comp.id), comp);
    }
    if (activeHoverSeg) showStorageHover(activeHoverSeg);
  }

  /* Auto-unload (flat hairline rows + joined rectangular segment matching whole app!) */
  let idleInit = false;
  const IDLE_MODELS = [
    { key: 'kokoro_idle_seconds', label: 'Kokoro-82M', hint: 'Speech' },
    { key: 'kaldi_idle_seconds', label: 'Kaldi', hint: 'Pronunciation & voice search' },
    { key: 'translation_idle_seconds', label: 'NLLB-200', hint: 'Translation' },
  ];
  const IDLE_PRESETS = [
    { label: '5m', sec: 300 }, { label: '15m', sec: 900 }, { label: '30m', sec: 1800 },
    { label: '1h', sec: 3600 }, { label: 'Never', sec: null },
  ];

  async function saveIdleSetting(item, seconds) {
    savingIdleKeys.add(item.key);
    renderIdleSettings();
    try {
      const res = await fetch('/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ [item.key]: seconds }) });
      if (!res.ok) throw new Error(await apiError(res));
      toast(seconds === null ? `${item.label} stays loaded` : `${item.label} unloads after ${fmtDuration(seconds)}`, 'ok');
      await refreshAll();
    } catch (err) {
      toast(err.message, 'danger');
    } finally {
      savingIdleKeys.delete(item.key);
      renderIdleSettings();
    }
  }

  function renderIdleSettings() {
    if (!state?.settings) return;
    const host = $('idle-list');
    if (!idleInit) {
      idleInit = true;
      host.replaceChildren(...IDLE_MODELS.map(item => {
        const row = el('div', '', 'idle-row');
        row.dataset.idleRow = item.key;
        const info = el('div', '', 'idle-row-info');
        info.append(el('strong', item.label), el('span', item.hint));
        const right = document.createElement('div');
        right.style.display = 'flex';
        right.style.alignItems = 'center';
        right.style.gap = '10px';
        const customTag = el('span', '', 'state-text');
        customTag.dataset.customIdle = item.key;
        customTag.hidden = true;
        const seg = el('div', '', 'segment');
        seg.setAttribute('role', 'radiogroup');
        seg.setAttribute('aria-label', `${item.label} auto-unload`);
        for (const p of IDLE_PRESETS) {
          const b = el('button', p.label, 'segment-btn');
          b.type = 'button';
          b.setAttribute('role', 'radio');
          b.setAttribute('aria-checked', 'false');
          b.dataset.idlePreset = p.sec === null ? 'never' : String(p.sec);
          b.addEventListener('click', () => saveIdleSetting(item, p.sec));
          seg.append(b);
        }
        wireRadioGroupKeys(seg, '[data-idle-preset]', btn => btn.click(), true);
        right.append(customTag, seg);
        row.append(info, right);
        return row;
      }));
    }
    for (const item of IDLE_MODELS) {
      const row = host.querySelector(`[data-idle-row="${item.key}"]`);
      if (!row) continue;
      const val = state.settings[item.key];
      const match = val === null ? 'never' : String(val);
      const isPreset = IDLE_PRESETS.some(p => (p.sec === null ? 'never' : String(p.sec)) === match);
      const isSaving = savingIdleKeys.has(item.key);
      const customTag = row.querySelector(`[data-custom-idle="${item.key}"]`);
      customTag.hidden = isPreset || val === null;
      if (!isPreset && val !== null) customTag.textContent = `Custom: ${fmtDuration(val)}`;
      row.querySelectorAll('[data-idle-preset]').forEach(b => {
        const on = b.dataset.idlePreset === match;
        b.classList.toggle('active', on);
        b.setAttribute('aria-checked', String(on));
        b.disabled = isSaving || !online;
      });
      syncRovingTabindex(row, '[data-idle-preset]');
    }
  }

  /* ------------------------------------------------------------------ *
   * Speech
   * ------------------------------------------------------------------ */
  let allVoices = [], voicesLoading = false, speechFormat = 'mp3', spAudioUrl = null, spGenerating = false, spPlayheadRaf = 0;

  async function loadVoices(force = false) {
    if (voicesLoading && !force) return;
    voicesLoading = true;
    try {
      const res = await fetch('/voices', { cache: 'no-store' });
      if (!res.ok) return;
      allVoices = (await res.json()).voices || [];
      renderVoiceSelect();
      renderSpeech();
    } catch {} finally { voicesLoading = false; }
  }

  function renderVoiceSelect() {
    const sel = $('sp-voice'), prev = sel.value;
    sel.replaceChildren();
    if (!allVoices.length) {
      const opt = el('option', state?.setup?.components?.find(c => c.id === 'kokoro')?.installed ? 'No voices found' : 'Install Kokoro-82M first');
      opt.value = '';
      sel.append(opt);
      sel.disabled = true;
      return;
    }
    const groups = new Map();
    for (const v of allVoices) {
      const key = v.description || 'Voices';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(v);
    }
    const VOICE_PREFIX = { zf: 'Chinese F', zm: 'Chinese M', af: 'English US F', am: 'English US M', bf: 'English UK F', bm: 'English UK M' };
    for (const [label, list] of groups) {
      const grp = document.createElement('optgroup'); grp.label = label;
      for (const v of list) {
        const m = /^([a-z]{2})_(.+)$/.exec(v.id);
        const pretty = m && VOICE_PREFIX[m[1]] ? `${VOICE_PREFIX[m[1]]} ${m[2]}` : v.id;
        const opt = el('option', pretty);
        opt.value = v.id; grp.append(opt);
      }
      sel.append(grp);
    }
    if (prev && allVoices.some(v => v.id === prev)) sel.value = prev;
    else if (allVoices.some(v => v.id === 'zf_001')) sel.value = 'zf_001';
    sel.disabled = !online;
    window.SigooSelect?.sync(sel);
  }

  function syncSpChars() {
    const len = $('sp-text').value.length;
    $('sp-chars').textContent = `${len} / 500`;
    $('sp-chars').className = `section-meta${len >= 460 ? ' warn' : ''}`;
    $('sp-clear').hidden = len === 0;
  }
  $('sp-text').addEventListener('input', syncSpChars);
  $('sp-clear').addEventListener('click', () => { $('sp-text').value = ''; syncSpChars(); $('sp-text').focus(); });
  $('sp-text').addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $('sp-form').requestSubmit(); } });

  function syncSpSpeed() {
    const num = Number($('sp-speed').value);
    const val = `${num.toFixed(2)}×`;
    $('sp-speed-val').textContent = val;
    $('sp-speed').setAttribute('aria-valuetext', val);
    $('sp-speed').style.setProperty('--pct', `${((num - 0.5) / 1.5) * 100}%`);
  }
  syncSpSpeed();
  $('sp-speed').addEventListener('input', syncSpSpeed);
  $('sp-speed-val').addEventListener('click', () => { $('sp-speed').value = '1'; syncSpSpeed(); });

  function selectSpFormat(btn) {
    if (!btn || spGenerating) return;
    speechFormat = btn.dataset.format;
    $('sp-format-seg').querySelectorAll('.segment-btn').forEach(b => {
      const on = b === btn;
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', String(on));
    });
    syncRovingTabindex($('sp-format-seg'), '[data-format]');
    renderSpeech();
  }
  syncRovingTabindex($('sp-format-seg'), '[data-format]');
  $('sp-format-seg').addEventListener('click', e => selectSpFormat(e.target.closest('[data-format]')));
  wireRadioGroupKeys($('sp-format-seg'), '[data-format]', selectSpFormat);

  function startSpPlayheadLoop() {
    cancelAnimationFrame(spPlayheadRaf);
    const step = () => {
      if (spAudio.paused || spAudio.ended) return;
      spWave.seek(spAudio.currentTime);
      $('sp-time').textContent = `${fmtMediaTime(spAudio.currentTime)} / ${fmtMediaTime(spAudio.duration || 0)}`;
      spPlayheadRaf = requestAnimationFrame(step);
    };
    spPlayheadRaf = requestAnimationFrame(step);
  }

  $('sp-play').addEventListener('click', () => { if (spAudio.src) spAudio.paused ? spAudio.play().catch(() => {}) : spAudio.pause(); });
  spAudio.addEventListener('play', () => { $('sp-play').textContent = 'Pause'; startSpPlayheadLoop(); });
  spAudio.addEventListener('pause', () => { $('sp-play').textContent = 'Play'; cancelAnimationFrame(spPlayheadRaf); });
  spAudio.addEventListener('ended', () => { $('sp-play').textContent = 'Play'; cancelAnimationFrame(spPlayheadRaf); spWave.seek(0); });
  spAudio.addEventListener('timeupdate', () => {
    if (spAudio.paused) {
      spWave.seek(spAudio.currentTime);
      $('sp-time').textContent = `${fmtMediaTime(spAudio.currentTime)} / ${fmtMediaTime(spAudio.duration || 0)}`;
    }
  });

  async function kokoroModelAction(action) {
    const key = `kokoro-${action}`;
    pendingActions.add(key);
    const btn = $(action === 'load' ? 'sp-load' : 'sp-unload');
    setBtnLoading(btn, true, action === 'load' ? 'Loading…' : 'Unloading…');
    try {
      const res = await fetch(`/model/${action}`, { method: 'POST' });
      if (!res.ok) throw new Error(await apiError(res));
      toast(action === 'load' ? 'Kokoro loaded' : 'Kokoro unloaded', 'ok');
    } catch (err) { toast(err.message, 'danger'); }
    finally {
      setBtnLoading(btn, false);
      pendingActions.delete(key);
      renderSpeech();
      refreshAll();
    }
  }
  $('sp-load').addEventListener('click', () => kokoroModelAction('load'));
  $('sp-unload').addEventListener('click', () => kokoroModelAction('unload'));

  $('sp-form').addEventListener('submit', async e => {
    e.preventDefault(); if (spGenerating) return;
    const text = $('sp-text').value.trim();
    if (!text) { $('sp-error').textContent = 'Enter text to speak.'; $('sp-error').hidden = false; $('sp-text').focus(); return; }
    if (!/[\p{L}\p{N}]/u.test(text)) { $('sp-error').textContent = 'Include letters, numbers, or Chinese characters.'; $('sp-error').hidden = false; return; }
    spGenerating = true;
    const voice = $('sp-voice').value;
    $('sp-error').hidden = true;
    $('sp-stage').hidden = false;
    $('sp-progress').classList.add('active');
    $('sp-wave-skeleton').hidden = false;
    $('sp-waveform').hidden = true;
    spAudio.pause();
    $('sp-play').disabled = true;
    $('sp-play').textContent = 'Play';
    $('sp-download').hidden = true;
    $('sp-time').textContent = '0:00 / 0:00';
    $('sp-format-seg').querySelectorAll('.segment-btn').forEach(b => { b.disabled = true; });
    setBtnLoading($('sp-generate'), true, state?.kokoro?.model_loaded ? 'Generating…' : 'Loading…');
    $('sp-meta').textContent = state?.kokoro?.model_loaded ? 'Generating audio…' : 'Loading Kokoro…';
    try {
      const res = await fetch('/tts', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ voice, text, speed: Number($('sp-speed').value), format: speechFormat }),
      });
      if (!res.ok) throw new Error(await apiError(res));
      const blob = await res.blob();
      if (spAudioUrl) URL.revokeObjectURL(spAudioUrl);
      spAudioUrl = URL.createObjectURL(blob);
      spAudio.src = spAudioUrl;
      $('sp-wave-skeleton').hidden = true;
      $('sp-waveform').hidden = false;
      await spWave.load(blob);
      const sec = Number(res.headers.get('X-Audio-Duration')) || spWave.duration || 0;
      $('sp-play').disabled = false;
      $('sp-time').textContent = `0:00 / ${fmtMediaTime(sec)}`;
      $('sp-meta').textContent = `${sec.toFixed(1)}s · ${fmtBytes(blob.size)}`;
      $('sp-download').href = spAudioUrl;
      $('sp-download').download = `kokoro-${voice}.${speechFormat}`;
      $('sp-download').hidden = false;
      spAudio.play().catch(() => {});
    } catch (err) {
      spWave.clear();
      $('sp-wave-skeleton').hidden = true;
      $('sp-waveform').hidden = false;
      $('sp-error').textContent = err.message; $('sp-error').hidden = false;
      $('sp-meta').textContent = 'Generation failed';
    } finally {
      spGenerating = false;
      $('sp-progress').classList.remove('active');
      $('sp-format-seg').querySelectorAll('.segment-btn').forEach(b => { b.disabled = false; });
      setBtnLoading($('sp-generate'), false);
      renderSpeech();
      refreshAll();
    }
  });

  function renderSpeech() {
    if (!state) return;
    const k = state.kokoro;
    const comp = state.setup.components.find(c => c.id === 'kokoro');
    const inst = !!comp?.installed;
    $('sp-missing-banner').hidden = inst;
    if (!inst && comp?.estimated_bytes) $('sp-missing-text').textContent = `Kokoro-82M isn’t downloaded yet (~${fmtBytes(comp.estimated_bytes)}).`;
    if (!inst) renderVoiceSelect();

    const busyLabel = k.model_state === 'loading' ? 'Loading Kokoro…' : k.model_state === 'generating' ? 'Generating…' : k.model_state === 'unloading' ? 'Unloading…' : '';
    updateWorkerStrip($('sp-mem-info'), 'sp', {
      installed: inst,
      loaded: k.model_loaded,
      busyLabel,
      memText: k.gpu_allocated_bytes > 0 ? `${fmtBytes(k.gpu_allocated_bytes)} GPU` : 'Loaded',
      idleNodeId: 'sp-idle',
      fallbackText: 'Loads automatically when you generate',
    });

    const loadBtn = $('sp-load');
    const unloadBtn = $('sp-unload');
    const busy = pendingActions.has('kokoro-load') || pendingActions.has('kokoro-unload') || k.busy;
    loadBtn.hidden = !inst || k.model_loaded;
    unloadBtn.hidden = !inst || !k.model_loaded;
    if (!loadBtn.classList.contains('is-loading')) loadBtn.disabled = !online || busy;
    if (!unloadBtn.classList.contains('is-loading')) unloadBtn.disabled = !online || busy;
    const ffmpegOk = Boolean(state.setup.system.tools?.ffmpeg);
    const mp3Blocked = speechFormat === 'mp3' && !ffmpegOk;
    $('sp-voice').disabled = !online || !inst || !allVoices.length || spGenerating;
    if (!spGenerating) {
      $('sp-generate').disabled = !online || !inst || !allVoices.length || mp3Blocked;
      $('sp-generate').title = mp3Blocked ? 'Install FFmpeg for MP3, or choose FLAC/WAV' : '';
    }
    if (mp3Blocked && inst) {
      $('sp-error').textContent = 'FFmpeg is missing — switch Format to FLAC/WAV, or install FFmpeg for MP3.';
      $('sp-error').hidden = false;
    } else if ($('sp-error').textContent.startsWith('FFmpeg is missing')) {
      $('sp-error').hidden = true;
    }

    const speechItems = (k.recent_requests || []).filter(r => r.kind === 'speech');
    $('sp-history-count').textContent = String(speechItems.length);
    const nextSpSig = JSON.stringify({
      busy: spGenerating,
      items: speechItems.map(r => [r.id, r.status, r.voice, r.text, r.audio_seconds, r.finished_at]),
    });
    if (nextSpSig !== spHistorySig) {
      spHistorySig = nextSpSig;
      if (!speechItems.length) {
        $('sp-history-list').replaceChildren(el('li', 'No speech generated yet.', 'ledger-row section-meta'));
      } else {
        $('sp-history-list').replaceChildren(...speechItems.map(r => {
          const li = el('li', '', 'ledger-row');
          const left = el('div', '', 'ledger-row-tx');
          left.append(el('strong', r.voice), el('span', r.text || '—', 'ledger-preview'));
          if (r.status === 'failed') left.append(el('span', 'Failed', 'tag danger'));
          const right = el('div', '', 'ledger-row-actions');
          if (r.audio_seconds != null) right.append(el('small', `${r.audio_seconds.toFixed(1)}s`));
          right.append(el('time', fmtLocalTime(r.finished_at)));
          if (r.text) {
            const reuse = el('button', 'Reuse', 'row-action'); reuse.type = 'button';
            reuse.disabled = spGenerating;
            reuse.setAttribute('aria-label', `Reuse ${r.voice} speech`);
            reuse.addEventListener('click', () => {
              $('sp-text').value = r.text;
              if (r.voice && allVoices.some(v => v.id === r.voice)) {
                $('sp-voice').value = r.voice;
                window.SigooSelect?.sync($('sp-voice'));
              }
              syncSpChars();
              scrollTopSafe();
              $('sp-text').focus();
            });
            right.append(reuse);
          }
          li.append(left, right);
          return li;
        }));
      }
    }

    const errs = k.errors || [];
    $('sp-errors-box').hidden = errs.length === 0;
    $('sp-errors-count').textContent = String(errs.length);
    const nextSpErrSig = JSON.stringify(errs.map(e => [e.id, e.voice, e.message, e.timestamp]));
    if (nextSpErrSig !== spErrorsSig) {
      spErrorsSig = nextSpErrSig;
      $('sp-errors-list').replaceChildren(...errs.map(e => {
        const li = el('li', '', 'ledger-row');
        li.append(el('strong', `${e.voice} · ${e.message}`, 'ledger-row-err'), el('time', fmtLocalTime(e.timestamp)));
        return li;
      }));
    }
  }

  /* ------------------------------------------------------------------ *
   * Pronunciation & Centered Voice Search
   * ------------------------------------------------------------------ */
  const MAX_REC_SECONDS = 17;
  const ka = {
    mode: 'practice', phrases: [], selected: null, busy: false, recording: false, starting: false,
    recorder: null, stream: null, ctx: null, analyser: null, chunks: [], start: 0, timer: null, raf: null,
    blob: null, audioUrl: null, currentData: null, matrixName: null, matrixOffset: 0, matrixLimit: 5, matrixSeq: 0,
    dragDepth: 0,
  };

  function resetKaldiTakeUI() {
    $('ka-inspector').hidden = true;
    kaConfirmInspectorDelete = false;
    $('ka-inline-tx').hidden = true;
    $('ka-play-take').hidden = true;
    $('ka-rescore').hidden = true;
    $('ka-timer').textContent = '0:00';
    $('ka-max-hint').hidden = true;
    kaPlayback.pause();
    kaPlayback.removeAttribute('src');
    if (ka.audioUrl) { URL.revokeObjectURL(ka.audioUrl); ka.audioUrl = null; }
    ka.blob = null;
    ka.currentData = null;
    kaWave.clear();
    $('ka-msg').textContent = matchMedia('(pointer: fine)').matches
      ? 'Drop audio here, record, or press Space'
      : 'Drop audio here or record';
  }

  function setTxStage(stage) {
    $('ka-tx-idle').hidden = stage !== 'idle';
    $('ka-tx-loading').hidden = stage !== 'loading';
    $('ka-tx-result').hidden = stage !== 'result';
    if (stage === 'result') animateSwap($('ka-tx-result'));
  }

  function setKaldiMode(mode) {
    if (ka.busy || ka.recording || ka.starting) return;
    ka.mode = mode;
    $('ka-mode-seg').querySelectorAll('[data-kamode]').forEach(b => {
      const on = b.dataset.kamode === mode;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
    });
    $('ka-practice-bar').hidden = mode !== 'practice';
    $('ka-transcribe-bar').hidden = mode !== 'transcribe';
    $('ka-custom-bar').hidden = mode !== 'custom';
    $('ka-practice-head').hidden = mode !== 'practice';
    $('ka-transcribe-head').hidden = mode !== 'transcribe';
    $('ka-custom-head').hidden = mode !== 'custom';
    $('ka-transcribe-opt').hidden = mode === 'transcribe';
    $('ka-feedback-section').hidden = mode === 'transcribe';
    resetKaldiTakeUI();
    if (mode === 'practice' && ka.selected) renderKaldiPlaceholders(false);
    else if (mode === 'transcribe') setTxStage('idle');
    else if (mode === 'custom') {
      $('ka-results').replaceChildren();
      $('ka-feedback-summary').textContent = 'Record or upload audio to align phonemes';
    }
  }
  $('ka-mode-seg').addEventListener('click', e => {
    const btn = e.target.closest('[data-kamode]');
    if (btn) setKaldiMode(btn.dataset.kamode);
  });
  wireRadioGroupKeys($('ka-mode-seg'), '[data-kamode]', btn => setKaldiMode(btn.dataset.kamode));

  $('ka-tx-clear').addEventListener('click', () => {
    setTxStage('idle');
    resetKaldiTakeUI();
  });

  let phrasesLoaded = false;
  let phrasesLoading = false;
  async function loadKaldiPhrases() {
    if (phrasesLoading) return;
    phrasesLoading = true;
    try {
      const res = await fetch('/kaldi/phrases');
      if (!res.ok) throw new Error();
      ka.phrases = await res.json();
      phrasesLoaded = ka.phrases.length > 0;
      if (ka.phrases.length && !ka.selected) selectPhrase(ka.phrases[0], false, !ka.blob && ka.mode === 'practice');
      else renderPhraseBar();
      renderOverview();
    } catch {
      if (!phrasesLoaded) {
        $('ka-phrase-bar').replaceChildren(el('span', 'Phrases unavailable', 'state-text'));
        $('ka-hanzi').textContent = '—';
        $('ka-pinyin').textContent = '';
        $('ka-english').textContent = 'Reconnect to load practice phrases.';
        $('ka-results').replaceChildren();
      }
    } finally { phrasesLoading = false; }
  }

  function renderPhraseBar() {
    $('ka-phrase-bar').replaceChildren(...ka.phrases.map(p => {
      const on = p.id === ka.selected?.id;
      const b = el('button', p.chinese, `segment-btn${on ? ' active' : ''}`);
      b.type = 'button';
      b.lang = 'zh-CN';
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(on));
      b.title = p.english;
      b.addEventListener('click', () => { if (!ka.busy && !ka.recording && !ka.starting) selectPhrase(p, true); });
      return b;
    }));
    syncRovingTabindex($('ka-phrase-bar'), '[role="radio"]');
    $('ka-listen').disabled = !ka.selected;
  }
  wireRadioGroupKeys($('ka-phrase-bar'), '[role="radio"]', btn => btn.click());

  function selectPhrase(p, animate = true, resetTake = true) {
    ka.selected = p;
    if (resetTake) resetKaldiTakeUI();
    $('ka-hanzi').textContent = p.chinese;
    renderTonePinyin($('ka-pinyin'), p.pinyin);
    $('ka-english').textContent = p.english;
    $('ka-note').textContent = p.note || '';
    if (animate) animateSwap($('ka-practice-head'));
    const ref = $('ka-ref-audio');
    ref.pause();
    ref.src = `/kaldi/assets/audio/${encodeURIComponent(p.id)}.wav`;
    $('ka-listen').textContent = 'Listen';
    renderPhraseBar();
    if (resetTake || (ka.mode === 'practice' && !ka.currentData && !ka.busy)) renderKaldiPlaceholders(false);
  }

  function renderKaldiPlaceholders(analyzing = false) {
    if (!ka.selected) return;
    $('ka-results').replaceChildren(...ka.selected.syllables.map(s => {
      const card = el('article', '', `syllable-card${analyzing ? ' analyzing' : ''}`);
      const top = el('div', '', 'syllable-top');
      const hz = el('span', s.hanzi, 'syllable-hanzi'); hz.lang = 'zh-CN';
      top.append(hz, el('span', analyzing ? '…' : '—', 'syllable-mark'));
      const py = el('div', '', 'syllable-py');
      renderTonePinyin(py, s.pinyin);
      const metrics = el('div', '', 'syllable-metrics');
      const m1 = el('div', '', 'syllable-metric'); m1.append(el('span', 'Sound'), el('strong', analyzing ? '…' : '—'));
      const m2 = el('div', '', 'syllable-metric'); m2.append(el('span', 'Tone'), el('strong', analyzing ? '…' : '—'));
      metrics.append(m1, m2);
      card.append(top, py, metrics);
      return card;
    }));
    $('ka-feedback-summary').textContent = analyzing ? 'Analyzing…' : 'Record or upload audio to score';
  }

  const BAND_LABELS = { good: 'Strong', close: 'Close', retry: 'Focus', uncertain: 'Uncertain' };
  const BAND_MARKS = { good: '✓', close: '~', retry: '!', uncertain: '?' };

  function renderKaldiResult(data) {
    ka.currentData = data;
    const tx = data.transcription;
    const txText = tx?.text?.trim() || '';
    const txPinyin = tx?.pinyin?.trim() || '';

    if (ka.mode === 'transcribe') {
      const big = $('ka-transcript-big');
      if (txText) {
        big.textContent = txText;
        big.className = 'phrase-hanzi';
        big.lang = 'zh-CN';
      } else {
        big.textContent = 'Nothing recognized';
        big.className = 'phrase-mode-title';
        big.lang = 'en';
      }
      const pyNode = $('ka-transcript-pinyin');
      if (txPinyin) {
        renderTonePinyin(pyNode, txPinyin);
        pyNode.hidden = false;
      } else {
        pyNode.replaceChildren();
        pyNode.hidden = true;
      }
      for (const id of ['ka-copy-tx', 'ka-send-tts', 'ka-send-trans']) $(id).hidden = !txText;
      setTxStage('result');
    } else if (txText) {
      const inline = $('ka-inline-tx');
      const hz = el('strong', txText); hz.lang = 'zh-CN';
      inline.replaceChildren(el('span', 'Heard'), hz);
      if (txPinyin) {
        const py = el('span', '', 'phrase-pinyin');
        renderTonePinyin(py, txPinyin);
        inline.append(py);
      }
      inline.hidden = false;
      animateSwap(inline);
    } else {
      $('ka-inline-tx').hidden = true;
    }

    if (Array.isArray(data.syllables) && data.syllables.length) {
      $('ka-results').replaceChildren(...data.syllables.map(s => {
        const card = el('article', '', `syllable-card ${s.overall_band}`);
        const top = el('div', '', 'syllable-top');
        const hz = el('span', s.hanzi, 'syllable-hanzi'); hz.lang = 'zh-CN';
        const mark = el('span', BAND_MARKS[s.overall_band] || '?', 'syllable-mark');
        mark.setAttribute('aria-label', BAND_LABELS[s.overall_band] || s.overall_band);
        top.append(hz, mark);
        const py = el('div', '', 'syllable-py'); renderTonePinyin(py, s.pinyin);
        const metrics = el('div', '', 'syllable-metrics');
        const m1 = el('div', '', 'syllable-metric'); m1.append(el('span', 'Sound'), el('strong', BAND_LABELS[s.sound_band] || s.sound_band, s.sound_band));
        const m2 = el('div', '', 'syllable-metric'); m2.append(el('span', 'Tone'), el('strong', BAND_LABELS[s.tone_band] || s.tone_band, s.tone_band));
        metrics.append(m1, m2);
        card.append(top, py, metrics);
        return card;
      }));
      const sounds = data.syllables.filter(s => s.sound_band === 'good').length;
      const tones = data.syllables.filter(s => s.tone_band === 'good').length;
      $('ka-feedback-summary').textContent = `${sounds}/${data.syllables.length} sounds · ${tones}/${data.syllables.length} tones`;
    }

    $('ka-inspector').hidden = false;
    $('ka-zip').href = data.archive_url; $('ka-zip').download = `kaldi-${data.job_id}.zip`;
    $('ka-json-link').href = `/kaldi/jobs/${data.job_id}/result`;
    $('ka-delete-job').disabled = false;
    $('ka-delete-job').textContent = 'Delete';
    kaConfirmInspectorDelete = false;
    document.querySelectorAll('[data-matrix]').forEach(b => b.classList.remove('active'));
    $('ka-matrix-out').textContent = 'Select a matrix to inspect frames.';
    $('ka-matrix-prev').disabled = true;
    $('ka-matrix-next').disabled = true;
  }

  const refAudio = $('ka-ref-audio');
  $('ka-listen').addEventListener('click', () => {
    if (!refAudio.paused) { refAudio.pause(); refAudio.currentTime = 0; $('ka-listen').textContent = 'Listen'; return; }
    kaPlayback.pause();
    refAudio.currentTime = 0;
    refAudio.play().then(() => { $('ka-listen').textContent = 'Stop'; }).catch(() => toast('Reference unavailable', 'danger'));
  });
  refAudio.addEventListener('ended', () => { $('ka-listen').textContent = 'Listen'; });
  refAudio.addEventListener('pause', () => { $('ka-listen').textContent = 'Listen'; });

  $('ka-copy-tx').addEventListener('click', () => copyText($('ka-transcript-big').textContent, $('ka-copy-tx')));
  $('ka-send-tts').addEventListener('click', () => {
    const t = $('ka-transcript-big').textContent.trim();
    if (!t || t === 'Nothing recognized') return;
    $('sp-text').value = t.slice(0, 500);
    const curVoice = $('sp-voice').value || '';
    if (!curVoice.startsWith('zf_') && !curVoice.startsWith('zm_')) {
      const zh = allVoices.find(v => v.id === 'zf_001')?.id || allVoices.find(v => v.id.startsWith('zf_') || v.id.startsWith('zm_'))?.id;
      if (zh) {
        $('sp-voice').value = zh;
        window.SigooSelect?.sync($('sp-voice'));
      }
    }
    syncSpChars();
    if (t.length > 500) toast('Trimmed to 500 characters for Speech');
    navigate('speech');
  });
  $('ka-send-trans').addEventListener('click', () => {
    const t = $('ka-transcript-big').textContent.trim();
    if (!t || t === 'Nothing recognized') return;
    stopTrSpeech();
    const hasOption = (sel, val) => [...sel.options].some(o => o.value === val);
    if (hasOption($('tr-source'), 'zho_Hans')) {
      $('tr-source').value = 'zho_Hans';
      uiPrefs.trSource = 'zho_Hans';
      if ($('tr-target').value === 'zho_Hans' && hasOption($('tr-target'), 'eng_Latn')) {
        $('tr-target').value = 'eng_Latn';
        uiPrefs.trTarget = 'eng_Latn';
      }
      saveUiPrefs();
      syncTrLangAttrs();
      window.SigooSelect?.sync($('tr-source'));
      window.SigooSelect?.sync($('tr-target'));
    }
    $('tr-input').value = t.slice(0, 2000);
    $('tr-output').value = '';
    $('tr-copy').disabled = true;
    $('tr-speak').disabled = true;
    $('tr-segments-box').hidden = true;
    $('tr-form-status').textContent = '';
    syncTrChars();
    renderTranslation();
    navigate('translation');
  });

  function updateKaldiControls() {
    const ffmpegOk = Boolean(state?.setup?.system?.tools?.ffmpeg);
    const ready = Boolean(online && state?.kaldi?.ready && ffmpegOk);
    const locked = ka.busy || ka.recording || ka.starting;
    const recBtn = $('ka-record');
    recBtn.disabled = !ready || ka.busy || ka.starting;
    recBtn.classList.toggle('recording', ka.recording);
    recBtn.setAttribute('aria-pressed', String(ka.recording));
    if (ka.busy) {
      recBtn.replaceChildren(makeLoader(), el('span', 'Analyzing…'));
    } else if (ka.recording) {
      recBtn.replaceChildren(el('span', '', 'rec-stop'), el('span', 'Stop'));
    } else {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'rec-mic');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('fill', 'none');
      svg.setAttribute('stroke', 'currentColor');
      svg.setAttribute('stroke-width', '2');
      svg.setAttribute('stroke-linecap', 'round');
      svg.setAttribute('stroke-linejoin', 'round');
      svg.setAttribute('aria-hidden', 'true');
      const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      rect.setAttribute('x', '9'); rect.setAttribute('y', '3'); rect.setAttribute('width', '6'); rect.setAttribute('height', '11'); rect.setAttribute('rx', '3');
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', 'M5 10v1a7 7 0 0 0 14 0v-1');
      const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      line.setAttribute('x1', '12'); line.setAttribute('y1', '18'); line.setAttribute('x2', '12'); line.setAttribute('y2', '21');
      svg.append(rect, path, line);
      recBtn.replaceChildren(svg, el('span', ka.starting ? 'Opening…' : 'Record'));
    }
    $('ka-upload-btn').disabled = !ready || locked;
    $('ka-rescore').disabled = !ready || locked || !ka.blob;
    $('ka-listen').disabled = !ka.selected || ka.recording;
    $('ka-max-hint').hidden = !ka.recording;
  }

  function setKaldiBlob(blob) {
    if (ka.audioUrl) URL.revokeObjectURL(ka.audioUrl);
    ka.blob = blob;
    ka.audioUrl = URL.createObjectURL(blob);
    kaPlayback.src = ka.audioUrl;
    $('ka-play-take').hidden = false;
    $('ka-rescore').hidden = false;
  }
  let kaPlayheadRaf = 0;
  function startKaPlayheadLoop() {
    cancelAnimationFrame(kaPlayheadRaf);
    const step = () => {
      if (kaPlayback.paused || kaPlayback.ended) return;
      kaWave.seek(kaPlayback.currentTime);
      $('ka-timer').textContent = fmtMediaTime(kaPlayback.currentTime);
      kaPlayheadRaf = requestAnimationFrame(step);
    };
    kaPlayheadRaf = requestAnimationFrame(step);
  }
  $('ka-play-take').addEventListener('click', () => { if (kaPlayback.src) kaPlayback.paused ? kaPlayback.play().catch(() => {}) : kaPlayback.pause(); });
  kaPlayback.addEventListener('play', () => { $('ka-play-take').textContent = 'Pause'; startKaPlayheadLoop(); });
  kaPlayback.addEventListener('pause', () => { $('ka-play-take').textContent = 'Play'; cancelAnimationFrame(kaPlayheadRaf); });
  kaPlayback.addEventListener('ended', () => { $('ka-play-take').textContent = 'Play'; cancelAnimationFrame(kaPlayheadRaf); kaWave.seek(0); $('ka-timer').textContent = fmtMediaTime(kaPlayback.duration || 0); });
  kaPlayback.addEventListener('timeupdate', () => {
    if (kaPlayback.paused) {
      kaWave.seek(kaPlayback.currentTime);
      $('ka-timer').textContent = fmtMediaTime(kaPlayback.currentTime);
    }
  });

  async function runKaldiAnalysis(blob) {
    ka.busy = true;
    updateKaldiControls();
    $('ka-progress').classList.add('active');
    $('ka-wave-skeleton').hidden = false;
    $('ka-waveform').hidden = true;
    $('ka-msg').textContent = 'Analyzing…';
    if (ka.mode === 'practice' && ka.selected) renderKaldiPlaceholders(true);
    else if (ka.mode === 'transcribe') setTxStage('loading');
    else if (ka.mode === 'custom') {
      const sk = el('article', '', 'syllable-card analyzing');
      sk.append(el('span', '', 'skeleton skeleton-line'), el('span', '', 'skeleton skeleton-line'));
      sk.firstChild.style.cssText = 'width:48px;height:34px';
      sk.lastChild.style.cssText = 'width:90px;height:14px';
      $('ka-results').replaceChildren(sk);
      $('ka-feedback-summary').textContent = 'Aligning…';
    }
    try {
      const params = new URLSearchParams();
      if (ka.mode === 'transcribe') params.set('mode', 'transcribe');
      else if (ka.mode === 'custom') {
        const text = $('ka-custom-text').value.trim(), phones = $('ka-custom-phones').value.trim();
        if (!text || !phones) throw new Error('Enter both phrase and Kaldi phonemes.');
        params.set('mode', $('ka-include-transcript').checked ? 'both' : 'score');
        params.set('text', text); params.set('phones', phones);
      } else {
        params.set('phrase', ka.selected?.id || 'dont-know');
        params.set('mode', $('ka-include-transcript').checked ? 'both' : 'score');
      }
      const res = await fetch(`/kaldi/jobs?${params.toString()}`, { method: 'POST', headers: { 'Content-Type': blob.type || 'application/octet-stream' }, body: blob });
      if (!res.ok) throw new Error(await apiError(res));
      let job = await res.json();
      while (!['completed', 'failed', 'cancelled'].includes(job.status)) {
        await new Promise(r => setTimeout(r, 420));
        const st = await fetch(`/kaldi/jobs/${job.id}`);
        if (!st.ok) throw new Error(await apiError(st));
        job = await st.json();
      }
      if (job.status !== 'completed') throw new Error(job.error || 'Analysis failed');
      const rres = await fetch(job.result_url);
      if (!rres.ok) throw new Error(await apiError(rres));
      const data = await rres.json();
      renderKaldiResult(data);
      const dur = await kaWave.load(blob);
      if (dur) $('ka-timer').textContent = fmtMediaTime(dur);
      $('ka-msg').textContent = data.audio_note || `Done in ${data.timings.analysis_seconds.toFixed(2)}s`;
    } catch (err) {
      if (ka.mode === 'practice' && ka.selected) renderKaldiPlaceholders(false);
      else if (ka.mode === 'transcribe') setTxStage('idle');
      else if (ka.mode === 'custom') { $('ka-results').replaceChildren(); $('ka-feedback-summary').textContent = err.message; }
      $('ka-msg').textContent = err.message;
      toast(err.message, 'danger');
    } finally {
      ka.busy = false;
      $('ka-progress').classList.remove('active');
      $('ka-wave-skeleton').hidden = true;
      $('ka-waveform').hidden = false;
      updateKaldiControls();
      refreshAll();
    }
  }

  function stopMicCleanup() {
    clearInterval(ka.timer); cancelAnimationFrame(ka.raf);
    ka.stream?.getTracks().forEach(t => t.stop()); ka.stream = null;
    if (ka.ctx) ka.ctx.close().catch(() => {}); ka.ctx = null; ka.analyser = null;
    ka.recording = false; ka.starting = false;
    kaWave.render(null);
    updateKaldiControls();
  }
  function drawMicLive() {
    if (!ka.recording || !ka.analyser) return;
    const buf = new Uint8Array(ka.analyser.frequencyBinCount);
    ka.analyser.getByteTimeDomainData(buf);
    kaWave.render(buf);
    ka.raf = requestAnimationFrame(drawMicLive);
  }
  async function startRecording() {
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return toast('Mic requires localhost or HTTPS — use Upload.', 'danger');
    ka.starting = true; kaWave.clear(); updateKaldiControls(); refAudio.pause(); kaPlayback.pause();
    try {
      ka.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      const mime = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'].find(t => MediaRecorder.isTypeSupported(t));
      ka.recorder = new MediaRecorder(ka.stream, mime ? { mimeType: mime } : {});
      ka.chunks = [];
      ka.recorder.ondataavailable = e => { if (e.data.size) ka.chunks.push(e.data); };
      ka.recorder.onstop = () => {
        const blob = new Blob(ka.chunks, { type: ka.recorder.mimeType });
        stopMicCleanup();
        if (!blob.size) { toast('Empty recording — try again', 'danger'); $('ka-msg').textContent = 'No audio captured.'; return; }
        setKaldiBlob(blob);
        runKaldiAnalysis(blob);
      };
      try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        ka.ctx = new AudioCtx(); ka.analyser = ka.ctx.createAnalyser(); ka.analyser.fftSize = 256;
        ka.ctx.createMediaStreamSource(ka.stream).connect(ka.analyser); await ka.ctx.resume();
      } catch { ka.analyser = null; }
      ka.starting = false; ka.recording = true; ka.start = performance.now();
      ka.recorder.start(250); updateKaldiControls(); drawMicLive();
      $('ka-msg').textContent = 'Recording…';
      ka.timer = setInterval(() => {
        const sec = Math.floor((performance.now() - ka.start) / 1000);
        $('ka-timer').textContent = fmtMediaTime(sec);
        if (sec >= MAX_REC_SECONDS) stopRecording();
      }, 200);
    } catch { stopMicCleanup(); toast('Could not access microphone', 'danger'); }
  }
  function stopRecording() { if (ka.recorder?.state === 'recording') { clearInterval(ka.timer); $('ka-record').disabled = true; ka.recorder.stop(); } }

  $('ka-record').addEventListener('click', () => (ka.recording ? stopRecording() : startRecording()));
  $('ka-upload-btn').addEventListener('click', () => $('ka-upload').click());
  $('ka-upload').addEventListener('change', () => {
    const f = $('ka-upload').files[0]; $('ka-upload').value = '';
    if (f && !ka.busy && !ka.recording && !ka.starting) { setKaldiBlob(f); runKaldiAnalysis(f); }
  });
  $('ka-rescore').addEventListener('click', () => { if (ka.blob && !ka.busy && !ka.recording && !ka.starting) runKaldiAnalysis(ka.blob); });

  const studioCard = $('ka-studio-card');
  const canUseKaldi = () => Boolean(online && state?.kaldi?.ready && state?.setup?.system?.tools?.ffmpeg);
  studioCard.addEventListener('dragenter', e => {
    e.preventDefault();
    if (!canUseKaldi() || ka.busy || ka.recording || ka.starting) return;
    ka.dragDepth++;
    studioCard.classList.add('dropzone-active');
  });
  studioCard.addEventListener('dragover', e => { e.preventDefault(); });
  studioCard.addEventListener('dragleave', () => {
    ka.dragDepth = Math.max(0, ka.dragDepth - 1);
    if (!ka.dragDepth) studioCard.classList.remove('dropzone-active');
  });
  studioCard.addEventListener('drop', e => {
    e.preventDefault();
    ka.dragDepth = 0;
    studioCard.classList.remove('dropzone-active');
    const f = e.dataTransfer?.files?.[0];
    if (f && canUseKaldi() && !ka.busy && !ka.recording && !ka.starting) { setKaldiBlob(f); runKaldiAnalysis(f); }
  });

  window.addEventListener('keydown', e => {
    if (activeRoute !== 'kaldi' || e.code !== 'Space' || e.repeat) return;
    if (!themePopover.hidden || !modelInfoPopover.hidden || !removeConfirmPopover.hidden) return;
    const active = document.activeElement;
    if (active && (['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'A', 'SUMMARY'].includes(active.tagName) || active.getAttribute('role') === 'button' || active.isContentEditable)) return;
    if (!canUseKaldi() || ka.busy || ka.starting) return;
    e.preventDefault(); ka.recording ? stopRecording() : startRecording();
  });

  async function loadMatrix(name, offset = 0) {
    if (!ka.currentData) return;
    const seq = ++ka.matrixSeq;
    document.querySelectorAll('[data-matrix]').forEach(b => b.classList.toggle('active', b.dataset.matrix === name));
    $('ka-matrix-out').textContent = `Loading ${name}…`;
    try {
      const res = await fetch(`/kaldi/jobs/${ka.currentData.job_id}/matrix?name=${encodeURIComponent(name)}&offset=${offset}&limit=${ka.matrixLimit}`);
      if (!res.ok) throw new Error(await apiError(res));
      const data = await res.json();
      if (seq !== ka.matrixSeq) return;
      ka.matrixName = name;
      ka.matrixOffset = offset;
      const shownCols = Math.min(12, data.columns);
      const colNote = data.columns > shownCols ? ` (showing first ${shownCols})` : '';
      $('ka-matrix-out').textContent = `${data.name}: ${data.rows}×${data.columns}${colNote}\nframes ${offset}–${offset + data.values.length - 1}\n\n` + data.values.map((r, i) => `${offset + i}: ${r.slice(0, shownCols).map(n => n.toFixed(3)).join(' ')}`).join('\n');
      $('ka-matrix-prev').disabled = offset <= 0;
      $('ka-matrix-next').disabled = data.next_offset === null;
    } catch (err) {
      if (seq === ka.matrixSeq) $('ka-matrix-out').textContent = err.message;
    }
  }
  document.querySelectorAll('[data-matrix]').forEach(b => b.addEventListener('click', () => loadMatrix(b.dataset.matrix, 0)));
  $('ka-matrix-prev').addEventListener('click', () => ka.matrixName && loadMatrix(ka.matrixName, Math.max(0, ka.matrixOffset - ka.matrixLimit)));
  $('ka-matrix-next').addEventListener('click', () => ka.matrixName && loadMatrix(ka.matrixName, ka.matrixOffset + ka.matrixLimit));

  $('ka-delete-job').addEventListener('click', async () => {
    if (!ka.currentData) return;
    if (!kaConfirmInspectorDelete) {
      kaConfirmInspectorDelete = true;
      $('ka-delete-job').textContent = 'Confirm delete';
      return;
    }
    const jobId = ka.currentData.job_id;
    try {
      const res = await fetch(`/kaldi/jobs/${jobId}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(await apiError(res));
      toast('Recording deleted');
      resetKaldiTakeUI();
      if (ka.mode === 'transcribe') setTxStage('idle');
      else if (ka.mode === 'practice') renderKaldiPlaceholders(false);
      refreshAll();
    } catch (err) {
      toast(err.message || 'Delete failed', 'danger');
    } finally {
      kaConfirmInspectorDelete = false;
    }
  });

  $('ka-unload').addEventListener('click', async () => {
    const btn = $('ka-unload');
    pendingActions.add('ka-unload');
    setBtnLoading(btn, true, 'Unloading…');
    try {
      const res = await fetch('/kaldi/worker/unload', { method: 'POST' });
      if (!res.ok) throw new Error(await apiError(res));
      toast('Kaldi unloaded', 'ok');
    } catch (err) { toast(err.message, 'danger'); }
    finally {
      setBtnLoading(btn, false);
      pendingActions.delete('ka-unload');
      renderKaldi();
      refreshAll();
    }
  });

  function renderKaldi() {
    if (!state) return;
    const k = state.kaldi;
    const ffmpegOk = Boolean(state.setup.system.tools?.ffmpeg);
    $('ka-missing-banner').hidden = Boolean(k.ready && ffmpegOk);
    if (!k.ready) {
      $('ka-missing-text').textContent = 'Kaldi model or CPU worker isn’t installed yet.';
      $('ka-missing-btn').hidden = false;
    } else if (!ffmpegOk) {
      $('ka-missing-text').textContent = 'FFmpeg is missing — install FFmpeg to record or upload audio.';
      $('ka-missing-btn').hidden = true;
    }

    updateWorkerStrip($('ka-mem-info'), 'ka', {
      installed: !!k.ready,
      loaded: k.worker_loaded,
      busyLabel: k.busy ? 'Working…' : '',
      memText: `${fmtBytes(k.worker_resident_bytes)} RAM`,
      idleNodeId: 'ka-idle',
      fallbackText: 'Loads automatically on use',
    });

    const unloadBtn = $('ka-unload');
    unloadBtn.hidden = !k.ready || !k.worker_loaded;
    if (!unloadBtn.classList.contains('is-loading')) unloadBtn.disabled = !online || !k.worker_loaded || k.busy || ka.busy || k.queued > 0;

    const jobs = k.requests || [];
    $('ka-jobs-meta').textContent = String(jobs.length);
    const nextKaSig = JSON.stringify({
      online,
      confirm: kaConfirmDeleteId,
      jobs: jobs.map(j => [j.id, j.status, j.transcript_text, j.transcript_pinyin, j.expected_text, j.mode, j.created_at]),
    });
    if (nextKaSig !== kaJobsSig) {
      kaJobsSig = nextKaSig;
      if (!jobs.length) {
        $('ka-jobs-list').replaceChildren(el('div', 'No recordings yet.', 'ledger-row section-meta'));
      } else {
        $('ka-jobs-list').replaceChildren(...jobs.map(j => {
          const row = el('div', '', 'ledger-row');
          const left = el('div', '', 'ledger-row-tx');
          const display = j.transcript_text || j.expected_text || (j.mode === 'transcribe' ? 'Voice search' : j.mode);
          const strong = el('strong', display);
          if (/[\u4e00-\u9fff]/.test(display)) strong.lang = 'zh-CN';
          left.append(strong);
          if (j.transcript_pinyin) {
            const py = el('span', '', 'phrase-pinyin');
            renderTonePinyin(py, j.transcript_pinyin);
            left.append(py);
          }
          if (j.status !== 'completed') {
            const cap = j.status ? j.status[0].toUpperCase() + j.status.slice(1) : 'Unknown';
            left.append(el('span', cap, `tag ${j.status === 'failed' ? 'danger' : ''}`.trim()));
          }

          const right = el('div', '', 'ledger-row-actions');
          if (j.created_at) right.append(el('time', fmtLocalTime(j.created_at)));
          if (j.transcript_text) {
            const cp = el('button', 'Copy', 'row-action');
            cp.type = 'button';
            cp.setAttribute('aria-label', `Copy ${j.transcript_text}`);
            cp.addEventListener('click', () => copyText(j.transcript_text, cp));
            right.append(cp);
          }
          const activeJob = j.status === 'running' || j.status === 'queued';
          if (kaConfirmDeleteId === j.id && !activeJob) {
            const cf = el('button', 'Confirm', 'row-action danger'); cf.type = 'button';
            cf.dataset.kaConfirming = '1';
            cf.setAttribute('aria-label', `Confirm delete ${display}`);
            cf.addEventListener('click', async () => {
              kaConfirmDeleteId = null;
              try {
                const res = await fetch(`/kaldi/jobs/${j.id}`, { method: 'DELETE' });
                if (!res.ok) throw new Error(await apiError(res));
                if (ka.currentData?.job_id === j.id) resetKaldiTakeUI();
                refreshAll();
              } catch (err) { toast(err.message || 'Delete failed', 'danger'); }
            });
            const keep = el('button', 'Cancel', 'row-action'); keep.type = 'button';
            keep.setAttribute('aria-label', `Cancel delete ${display}`);
            keep.addEventListener('click', () => {
              const prevId = kaConfirmDeleteId;
              kaConfirmDeleteId = null;
              renderKaldi();
              $('ka-jobs-list').querySelector(`[data-ka-delete="${prevId}"]`)?.focus();
            });
            right.append(cf, keep);
          } else {
            const del = el('button', activeJob ? 'Cancel' : 'Delete', 'row-action');
            del.type = 'button';
            del.dataset.kaDelete = j.id;
            del.setAttribute('aria-label', `${activeJob ? 'Cancel' : 'Delete'} ${display}`);
            del.disabled = !online;
            del.addEventListener('click', async () => {
              if (!activeJob) {
                kaConfirmDeleteId = j.id;
                renderKaldi();
                $('ka-jobs-list').querySelector('[data-ka-confirming]')?.focus();
                return;
              }
              try {
                const res = await fetch(`/kaldi/jobs/${j.id}`, { method: 'DELETE' });
                if (!res.ok) throw new Error(await apiError(res));
                refreshAll();
              } catch (err) { toast(err.message || 'Cancel failed', 'danger'); }
            });
            right.append(del);
          }
          row.append(left, right);
          return row;
        }));
      }
    }
    updateKaldiControls();
  }

  /* ------------------------------------------------------------------ *
   * Translate
   * ------------------------------------------------------------------ */
  let trBusy = false, langsLoading = false, trBeams = uiPrefs.trBeams || 4, trSpeakUrl = null;
  const LANG_HTML_MAP = { zho_Hans: 'zh-CN', zho_Hant: 'zh-TW', eng_Latn: 'en', jpn_Jpan: 'ja', kor_Hang: 'ko', fra_Latn: 'fr', deu_Latn: 'de', spa_Latn: 'es' };
  const syncTrLangAttrs = () => {
    $('tr-input').lang = LANG_HTML_MAP[$('tr-source').value] || '';
    $('tr-output').lang = LANG_HTML_MAP[$('tr-target').value] || '';
  };

  async function loadLanguages(force = false) {
    if (langsLoading && !force) return;
    langsLoading = true;
    try {
      const res = await fetch('/translate/languages', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      if (!data.languages?.length) {
        for (const id of ['tr-source', 'tr-target']) {
          const sel = $(id);
          const opt = el('option', 'Install NLLB-200 first');
          opt.value = '';
          sel.replaceChildren(opt);
          sel.disabled = true;
        }
        renderTranslation();
        return;
      }
      for (const id of ['tr-source', 'tr-target']) {
        const sel = $(id), common = document.createElement('optgroup'), all = document.createElement('optgroup');
        common.label = 'Common'; all.label = 'All languages';
        for (const lang of data.languages) {
          const opt = el('option', lang.name);
          opt.value = lang.code;
          (lang.name === lang.code ? all : common).append(opt);
        }
        const groups = [];
        if (common.childElementCount) groups.push(common);
        if (all.childElementCount) groups.push(all);
        sel.replaceChildren(...groups);
        sel.disabled = !online;
      }
      $('tr-source').value = uiPrefs.trSource || data.default_source;
      $('tr-target').value = uiPrefs.trTarget || data.default_target;
      if (!$('tr-source').value) $('tr-source').value = data.default_source;
      if (!$('tr-target').value) $('tr-target').value = data.default_target;
      window.SigooSelect?.sync($('tr-source'));
      window.SigooSelect?.sync($('tr-target'));
      syncTrLangAttrs();
      renderTranslation();
    } catch {} finally { langsLoading = false; }
  }

  function selectTrBeams(btn) {
    if (!btn || trBusy) return;
    trBeams = Number(btn.dataset.beams);
    uiPrefs.trBeams = trBeams;
    saveUiPrefs();
    $('tr-beams-seg').querySelectorAll('.segment-btn').forEach(x => {
      const on = x === btn;
      x.classList.toggle('active', on);
      x.setAttribute('aria-checked', String(on));
    });
    syncRovingTabindex($('tr-beams-seg'), '[data-beams]');
  }
  $('tr-beams-seg').querySelectorAll('.segment-btn').forEach(b => {
    const on = Number(b.dataset.beams) === trBeams;
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', String(on));
  });
  syncRovingTabindex($('tr-beams-seg'), '[data-beams]');
  $('tr-beams-seg').addEventListener('click', e => selectTrBeams(e.target.closest('[data-beams]')));
  wireRadioGroupKeys($('tr-beams-seg'), '[data-beams]', selectTrBeams);

  $('tr-source').addEventListener('change', () => { uiPrefs.trSource = $('tr-source').value; saveUiPrefs(); syncTrLangAttrs(); });
  $('tr-target').addEventListener('change', () => {
    uiPrefs.trTarget = $('tr-target').value;
    saveUiPrefs();
    syncTrLangAttrs();
    stopTrSpeech();
    renderTranslation();
  });

  function syncTrChars() {
    const len = $('tr-input').value.length;
    $('tr-chars').textContent = `${len} / 2000`;
    $('tr-chars').className = `section-meta${len >= 1850 ? ' warn' : ''}`;
    $('tr-clear').hidden = len === 0;
    if (!trBusy) $('tr-form-status').textContent = '';
  }
  $('tr-clear').addEventListener('click', () => { $('tr-input').value = ''; syncTrChars(); $('tr-input').focus(); });

  $('tr-swap').addEventListener('click', () => {
    if (!$('tr-source').value || !$('tr-target').value || trBusy) return;
    stopTrSpeech();
    const s = $('tr-source').value; $('tr-source').value = $('tr-target').value; $('tr-target').value = s;
    if ($('tr-output').value) {
      $('tr-input').value = $('tr-output').value;
      $('tr-output').value = '';
      $('tr-copy').disabled = true;
      $('tr-speak').disabled = true;
      $('tr-segments-box').hidden = true;
      $('tr-form-status').textContent = '';
      syncTrChars();
      animateSwap($('tr-input'));
    }
    uiPrefs.trSource = $('tr-source').value;
    uiPrefs.trTarget = $('tr-target').value;
    saveUiPrefs();
    window.SigooSelect?.sync($('tr-source'));
    window.SigooSelect?.sync($('tr-target'));
    syncTrLangAttrs();
  });

  $('tr-input').addEventListener('input', syncTrChars);
  $('tr-input').addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $('tr-form').requestSubmit(); } });
  $('tr-copy').addEventListener('click', () => copyText($('tr-output').value, $('tr-copy')));

  const trTtsAudio = $('tr-tts-audio');
  const stopTrSpeech = () => {
    trSpeakSeq++;
    trSpeakAbort?.abort();
    trSpeakAbort = null;
    if (!trTtsAudio.paused || trTtsAudio.currentTime > 0) {
      trTtsAudio.pause();
      trTtsAudio.currentTime = 0;
    }
    const btn = $('tr-speak');
    if (btn.classList.contains('is-loading')) setBtnLoading(btn, false);
    btn.textContent = 'Speak';
  };
  trTtsAudio.addEventListener('ended', () => { $('tr-speak').textContent = 'Speak'; });
  trTtsAudio.addEventListener('pause', () => { if (!trTtsAudio.ended) $('tr-speak').textContent = 'Speak'; });

  const canSpeakTarget = () => {
    const t = $('tr-target').value || '';
    return t.startsWith('eng_') || t.startsWith('zho_');
  };

  $('tr-speak').addEventListener('click', async () => {
    if (!trTtsAudio.paused) { stopTrSpeech(); return; }
    const raw = $('tr-output').value.trim();
    if (!raw) return;
    const text = raw.slice(0, 500);
    if (raw.length > 500) toast('Speaking first 500 characters');
    const pickVoice = target => {
      if (target.startsWith('eng_')) {
        return allVoices.find(v => v.id === 'af_maple')?.id
          || allVoices.find(v => v.lang_code === 'a' || v.lang_code === 'b')?.id
          || allVoices[0]?.id;
      }
      return allVoices.find(v => v.id === 'zf_001')?.id
        || allVoices.find(v => v.lang_code === 'z')?.id
        || allVoices[0]?.id;
    };
    const voice = pickVoice($('tr-target').value || '');
    if (!voice) return toast('No voice installed for Speech', 'danger');
    const btn = $('tr-speak');
    trSpeakAbort?.abort();
    const controller = new AbortController();
    trSpeakAbort = controller;
    const mySeq = ++trSpeakSeq;
    setBtnLoading(btn, true, 'Loading…');
    try {
      const res = await fetch('/tts', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ voice, text, format: 'mp3' }),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(await apiError(res));
      const blob = await res.blob();
      if (mySeq !== trSpeakSeq) return;
      if (trSpeakUrl) URL.revokeObjectURL(trSpeakUrl);
      trSpeakUrl = URL.createObjectURL(blob);
      trTtsAudio.src = trSpeakUrl;
      setBtnLoading(btn, false);
      btn.textContent = 'Stop';
      trTtsAudio.play().catch(() => { if (mySeq === trSpeakSeq) btn.textContent = 'Speak'; });
    } catch (err) {
      if (err.name === 'AbortError' || mySeq !== trSpeakSeq) return;
      setBtnLoading(btn, false);
      toast(err.message, 'danger');
    } finally {
      if (mySeq === trSpeakSeq) {
        trSpeakAbort = null;
        const ffmpegOk = Boolean(state?.setup?.system?.tools?.ffmpeg);
        btn.disabled = !online || !$('tr-output').value || !state?.kokoro?.installed || !ffmpegOk || !canSpeakTarget();
      }
    }
  });

  async function transModelAction(action) {
    const key = `tr-${action}`;
    pendingActions.add(key);
    const btn = $(action === 'load' ? 'tr-load' : 'tr-unload');
    setBtnLoading(btn, true, action === 'load' ? 'Loading…' : 'Unloading…');
    try {
      const res = await fetch(`/translate/model/${action}`, { method: 'POST' });
      if (!res.ok) throw new Error(await apiError(res));
      toast(action === 'load' ? 'NLLB-200 loaded' : 'NLLB-200 unloaded', 'ok');
    } catch (err) { toast(err.message, 'danger'); }
    finally {
      setBtnLoading(btn, false);
      pendingActions.delete(key);
      renderTranslation();
      refreshAll();
    }
  }
  $('tr-load').addEventListener('click', () => transModelAction('load'));
  $('tr-unload').addEventListener('click', () => transModelAction('unload'));

  $('tr-form').addEventListener('submit', async e => {
    e.preventDefault(); if (trBusy) return;
    const text = $('tr-input').value.trim();
    if (!text) { $('tr-error').textContent = 'Enter text to translate.'; $('tr-error').hidden = false; $('tr-input').focus(); return; }
    if (!$('tr-source').value || !$('tr-target').value) return;
    if ($('tr-source').value === $('tr-target').value) return toast('Choose two different languages', 'danger');
    stopTrSpeech();
    trBusy = true;
    $('tr-error').hidden = true;
    $('tr-output-skeleton').hidden = false;
    $('tr-output').setAttribute('aria-busy', 'true');
    $('tr-progress').classList.add('active');
    $('tr-copy').disabled = true;
    $('tr-speak').disabled = true;
    $('tr-swap').disabled = true;
    $('tr-beams-seg').querySelectorAll('.segment-btn').forEach(b => { b.disabled = true; });
    $('tr-form-status').textContent = state?.translation?.model_loaded ? 'Translating…' : 'Loading NLLB-200…';
    setBtnLoading($('tr-submit'), true, state?.translation?.model_loaded ? 'Translating…' : 'Loading…');
    try {
      const res = await fetch('/translate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, source: $('tr-source').value, target: $('tr-target').value, beams: trBeams }),
      });
      if (!res.ok) throw new Error(await apiError(res));
      const data = await res.json();
      $('tr-output').value = data.translation;
      animateSwap($('tr-output'));
      $('tr-form-status').textContent = `Done in ${data.elapsed_seconds.toFixed(2)}s`;
      $('tr-segments-count').textContent = String(data.segments.length);
      $('tr-segments-box').hidden = data.segments.length < 2;
      $('tr-segments-list').replaceChildren(...data.segments.map(seg => {
        const li = el('li', '', 'ledger-row');
        const grid = el('div', '', 'ledger-seg');
        grid.append(el('small', seg.source), el('strong', seg.translation));
        li.append(grid);
        return li;
      }));
    } catch (err) {
      $('tr-output').value = '';
      $('tr-segments-box').hidden = true;
      $('tr-error').textContent = err.message; $('tr-error').hidden = false;
      $('tr-form-status').textContent = '';
    } finally {
      trBusy = false;
      $('tr-output-skeleton').hidden = true;
      $('tr-output').removeAttribute('aria-busy');
      $('tr-progress').classList.remove('active');
      $('tr-beams-seg').querySelectorAll('.segment-btn').forEach(b => { b.disabled = false; });
      setBtnLoading($('tr-submit'), false);
      renderTranslation();
      refreshAll();
    }
  });

  function renderTranslation() {
    if (!state) return;
    const t = state.translation;
    const comp = state.setup.components.find(c => c.id === 'nllb');
    const inst = !!comp?.installed;
    $('tr-missing-banner').hidden = inst;
    if (!inst && comp?.estimated_bytes) $('tr-missing-text').textContent = `NLLB-200 isn’t downloaded yet (~${fmtBytes(comp.estimated_bytes)}).`;

    const busyLabel = t.model_state === 'loading' ? 'Loading NLLB-200…' : t.model_state === 'translating' ? 'Translating…' : t.model_state === 'unloading' ? 'Unloading…' : '';
    updateWorkerStrip($('tr-mem-info'), 'tr', {
      installed: inst,
      loaded: t.model_loaded,
      busyLabel,
      memText: t.gpu_allocated_bytes > 0 ? `${fmtBytes(t.gpu_allocated_bytes)} GPU` : 'Loaded',
      idleNodeId: 'tr-idle',
      fallbackText: 'Loads automatically when you translate',
    });

    const loadBtn = $('tr-load');
    const unloadBtn = $('tr-unload');
    const busy = pendingActions.has('tr-load') || pendingActions.has('tr-unload') || t.busy;
    loadBtn.hidden = !inst || t.model_loaded;
    unloadBtn.hidden = !inst || !t.model_loaded;
    if (!loadBtn.classList.contains('is-loading')) loadBtn.disabled = !online || busy;
    if (!unloadBtn.classList.contains('is-loading')) unloadBtn.disabled = !online || busy;

    if (!inst) {
      for (const id of ['tr-source', 'tr-target']) {
        const sel = $(id);
        const opt = el('option', 'Install NLLB-200 first');
        opt.value = '';
        sel.replaceChildren(opt);
        sel.disabled = true;
      }
    } else {
      $('tr-source').disabled = !online || trBusy || !$('tr-source').value;
      $('tr-target').disabled = !online || trBusy || !$('tr-target').value;
    }

    $('tr-swap').disabled = !online || !inst || trBusy || !$('tr-source').value;
    if (!trBusy) {
      $('tr-submit').disabled = !online || !inst || !$('tr-source').value;
      $('tr-copy').disabled = !$('tr-output').value;
      const ffmpegOk = Boolean(state.setup.system.tools?.ffmpeg);
      const canSpeak = Boolean(online && $('tr-output').value && state.kokoro?.installed && ffmpegOk && canSpeakTarget());
      if (!$('tr-speak').classList.contains('is-loading')) {
        $('tr-speak').disabled = !canSpeak;
        $('tr-speak').title = !$('tr-output').value ? '' : !state.kokoro?.installed ? 'Install Kokoro-82M to speak' : !ffmpegOk ? 'Needs FFmpeg to play speech' : !canSpeakTarget() ? 'Speech supports Chinese and English' : '';
      }
    }

    const txItems = (t.recent_requests || []).filter(r => r.kind === 'translate');
    $('tr-history-count').textContent = String(txItems.length);
    const nextTrSig = JSON.stringify({
      busy: trBusy,
      items: txItems.map(r => [r.id, r.status, r.label, r.text, r.translation, r.finished_at]),
    });
    if (nextTrSig !== trHistorySig) {
      trHistorySig = nextTrSig;
      if (!txItems.length) {
        $('tr-history-list').replaceChildren(el('li', 'No translations yet.', 'ledger-row section-meta'));
      } else {
        $('tr-history-list').replaceChildren(...txItems.map(r => {
          const li = el('li', '', 'ledger-row');
          const left = el('div', '', 'ledger-row-tx');
          left.append(el('strong', r.label), el('span', r.text ? `${r.text} → ${r.translation || ''}` : '—', 'ledger-preview'));
          if (r.status === 'failed') left.append(el('span', 'Failed', 'tag danger'));
          const right = el('div', '', 'ledger-row-actions');
          right.append(el('time', fmtLocalTime(r.finished_at)));
          if (r.text) {
            const reuse = el('button', 'Reuse', 'row-action'); reuse.type = 'button';
            reuse.disabled = trBusy;
            reuse.setAttribute('aria-label', `Reuse ${r.label} translation`);
            reuse.addEventListener('click', () => {
              stopTrSpeech();
              const pair = String(r.label || '').split(' → ');
              if (pair.length === 2) {
                const hasOption = (sel, val) => [...sel.options].some(o => o.value === val);
                if (hasOption($('tr-source'), pair[0])) { $('tr-source').value = pair[0]; uiPrefs.trSource = pair[0]; }
                if (hasOption($('tr-target'), pair[1])) { $('tr-target').value = pair[1]; uiPrefs.trTarget = pair[1]; }
                saveUiPrefs();
                window.SigooSelect?.sync($('tr-source'));
                window.SigooSelect?.sync($('tr-target'));
                syncTrLangAttrs();
              }
              $('tr-input').value = r.text;
              $('tr-output').value = r.translation || '';
              $('tr-segments-box').hidden = true;
              $('tr-form-status').textContent = '';
              syncTrChars();
              renderTranslation();
              scrollTopSafe();
              $('tr-input').focus();
            });
            right.append(reuse);
          }
          li.append(left, right);
          return li;
        }));
      }
    }

    const errs = t.errors || [];
    $('tr-errors-box').hidden = errs.length === 0;
    $('tr-errors-count').textContent = String(errs.length);
    const nextTrErrSig = JSON.stringify(errs.map(e => [e.id, e.label, e.message, e.timestamp]));
    if (nextTrErrSig !== trErrorsSig) {
      trErrorsSig = nextTrErrSig;
      $('tr-errors-list').replaceChildren(...errs.map(e => {
        const li = el('li', '', 'ledger-row');
        li.append(el('strong', `${e.label} · ${e.message}`, 'ledger-row-err'), el('time', fmtLocalTime(e.timestamp)));
        return li;
      }));
    }
  }

  /* ------------------------------------------------------------------ *
   * Live Tick & Sequence-Guarded Polling
   * ------------------------------------------------------------------ */
  function tick() {
    if (!state || !online) return;
    const elapsed = (performance.now() - receivedAt) / 1000;
    $('ov-uptime').textContent = `Up ${fmtDuration(state.kokoro.uptime_seconds + elapsed)}`;
    const fmtIdle = (loaded, remaining) => !loaded ? '—' : remaining == null ? 'Never' : Math.max(0, remaining - elapsed) > 0 ? fmtClock(remaining - elapsed) : 'Unloading';
    if ($('sp-idle')) $('sp-idle').textContent = fmtIdle(state.kokoro.model_loaded, state.kokoro.idle_remaining_seconds);
    if ($('ka-idle')) $('ka-idle').textContent = fmtIdle(state.kaldi.worker_loaded, state.kaldi.idle_remaining_seconds);
    if ($('tr-idle')) $('tr-idle').textContent = fmtIdle(state.translation.model_loaded, state.translation.idle_remaining_seconds);
  }

  function applyOfflineState() {
    online = false;
    healthOpen = false;
    $('ov-health-list').hidden = true;
    $('ov-check-summary').hidden = true;
    $('ov-check-btn').setAttribute('aria-expanded', 'false');
    $('ov-check-btn').textContent = 'Check health';
    $('offline-banner').hidden = false;
    if (!state) {
      $('ov-active-url').textContent = 'Unavailable';
      $('ov-host-line').textContent = 'Waiting for server…';
      $('ov-uptime').textContent = '—';
      for (const id of ['ov-kokoro-state', 'ov-kaldi-state', 'ov-trans-state']) setEngineRowState($(id), 'Offline', 'danger');
      for (const id of ['sp-mem-info', 'ka-mem-info', 'tr-mem-info']) $(id).textContent = 'Server offline';
      for (const id of ['models-used-bytes', 'models-free-bytes']) $(id).textContent = '—';
      $('storage-legend').textContent = 'Connect to view model storage.';
      $('models-list').replaceChildren(el('div', 'Cannot reach server — click Retry to reload.', 'banner danger'));
      $('idle-list').replaceChildren(el('div', 'Server offline.', 'section-meta'));
      $('sp-history-list').replaceChildren(el('li', 'Server offline.', 'ledger-row section-meta'));
      $('tr-history-list').replaceChildren(el('li', 'Server offline.', 'ledger-row section-meta'));
      $('ka-jobs-list').replaceChildren(el('div', 'Server offline.', 'ledger-row section-meta'));
      return;
    }
    // Disable interactive server actions while offline.
    $('ov-copy-btn').disabled = true;
    $('ov-check-btn').disabled = true;
    $('verify-all-btn').disabled = true;
    $('install-core-btn').disabled = true;
    $('sp-load').disabled = true;
    $('sp-unload').disabled = true;
    $('sp-generate').disabled = true;
    $('sp-voice').disabled = true;
    $('ka-unload').disabled = true;
    $('tr-load').disabled = true;
    $('tr-unload').disabled = true;
    $('tr-submit').disabled = true;
    $('tr-swap').disabled = true;
    $('tr-source').disabled = true;
    $('tr-target').disabled = true;
    updateKaldiControls();
    renderModels();
    renderIdleSettings();
  }

  let pollTimer = null;
  async function refreshAll() {
    const mySeq = ++fetchSeq;
    try {
      const res = await fetch('/api/overview', { cache: 'no-store', signal: AbortSignal.timeout(6000) });
      if (!res.ok) throw new Error('Unavailable');
      const data = await res.json();
      if (mySeq !== fetchSeq) return; // discard stale out-of-order response
      const prevKokoro = state?.setup?.components?.find(c => c.id === 'kokoro')?.installed;
      const prevNllb = state?.setup?.components?.find(c => c.id === 'nllb')?.installed;
      const wasOffline = !online;
      state = data;
      receivedAt = performance.now();
      online = true;
      $('offline-banner').hidden = true;
      window.dispatchEvent(new Event('sigoo-reconnect'));
      renderOverview(); renderModels(); renderIdleSettings(); renderSpeech(); renderKaldi(); renderTranslation(); tick();
      const nowKokoro = state.setup.components.find(c => c.id === 'kokoro')?.installed;
      const nowNllb = state.setup.components.find(c => c.id === 'nllb')?.installed;
      if (nowKokoro && (!prevKokoro || !allVoices.length)) loadVoices(true);
      if (nowNllb && (!prevNllb || !$('tr-source').value)) loadLanguages(true);
      if ((wasOffline || !phrasesLoaded) && !phrasesLoading) loadKaldiPhrases();
    } catch {
      if (mySeq !== fetchSeq) return;
      applyOfflineState();
    }
  }

  function schedulePoll() {
    clearTimeout(pollTimer);
    const activeDl = state?.setup?.components?.some(c => ['downloading', 'building', 'extracting'].includes(c.task?.state));
    pollTimer = setTimeout(async () => { await refreshAll(); schedulePoll(); }, activeDl ? 1000 : 2500);
  }

  $('retry-connection').addEventListener('click', () => {
    window.dispatchEvent(new Event('sigoo-reconnect'));
    refreshAll();
  });
  window.addEventListener('sigoo-setup', () => refreshAll());
  window.addEventListener('sigoo-job', () => refreshAll());
  window.addEventListener('pagehide', () => {
    cancelAnimationFrame(spPlayheadRaf);
    cancelAnimationFrame(kaPlayheadRaf);
    if (spAudioUrl) URL.revokeObjectURL(spAudioUrl);
    if (ka.audioUrl) URL.revokeObjectURL(ka.audioUrl);
    if (trSpeakUrl) URL.revokeObjectURL(trSpeakUrl);
  });

  setInterval(tick, 250);
  loadVoices();
  loadLanguages();
  loadKaldiPhrases();
  refreshAll().finally(schedulePoll);
})();
