/* Sigoo Server SPA controller — pitch-black spacious studio edition. */
'use strict';

(() => {
  const $ = id => document.getElementById(id);
  const el = (tag, text = '', className = '') => {
    const node = document.createElement(tag);
    if (text !== '') node.textContent = text;
    if (className) node.className = className;
    return node;
  };

  /* ------------------------------------------------------------------ *
   * Formatting & helpers
   * ------------------------------------------------------------------ */
  const fmtBytes = bytes => {
    if (!bytes || bytes <= 0) return '0 MB';
    if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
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
  const fmtAudioTime = sec => {
    const s = Math.max(0, Math.floor(sec || 0));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };
  const fmtLocalTime = iso => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

  function toneNumber(syllable) {
    if (/[āēīōūǖ]/.test(syllable)) return 1;
    if (/[áéíóúǘ]/.test(syllable)) return 2;
    if (/[ǎěǐǒǔǚ]/.test(syllable)) return 3;
    if (/[àèìòùǜ]/.test(syllable)) return 4;
    return 0;
  }

  function renderTonePinyin(container, pinyin) {
    container.replaceChildren();
    for (const part of String(pinyin || '').split(/\s+/).filter(Boolean)) {
      container.append(el('span', part, `tone-${toneNumber(part)}`));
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
    const item = el('div', message, `toast ${kind}`.trim());
    $('toast-stack').append(item);
    setTimeout(() => item.remove(), 3000);
  }

  async function copyText(text, btn) {
    try {
      await navigator.clipboard.writeText(text);
      toast('Copied to clipboard', 'ok');
      if (btn) {
        const orig = btn.textContent;
        btn.textContent = 'Copied';
        setTimeout(() => { btn.textContent = orig; }, 1500);
      }
    } catch {
      toast('Copy failed', 'danger');
    }
  }

  function setPill(node, text, kind = '') {
    node.className = `pill ${kind}`.trim();
    node.querySelector('span').textContent = text;
  }

  /* ------------------------------------------------------------------ *
   * Appearance
   * ------------------------------------------------------------------ */
  const UI_PREFS_KEY = 'sigoo-server-ui-v2';
  let uiPrefs = { theme: 'dark', accent: 'neutral', grid: 'static', favVoices: ['zf_001', 'zm_010'], trSource: 'zho_Hans', trTarget: 'eng_Latn', trBeams: 4 };
  try {
    const saved = JSON.parse(localStorage.getItem(UI_PREFS_KEY) || '{}');
    if (saved && typeof saved === 'object') uiPrefs = { ...uiPrefs, ...saved };
  } catch {}
  const saveUiPrefs = () => { try { localStorage.setItem(UI_PREFS_KEY, JSON.stringify(uiPrefs)); } catch {} };

  function applyAppearance() {
    document.documentElement.dataset.theme = uiPrefs.theme;
    document.documentElement.dataset.accent = uiPrefs.accent;
    document.documentElement.dataset.grid = uiPrefs.grid;
    document.querySelectorAll('[data-set-theme]').forEach(b => b.classList.toggle('active', b.dataset.setTheme === uiPrefs.theme));
    document.querySelectorAll('[data-set-accent]').forEach(b => b.classList.toggle('active', b.dataset.setAccent === uiPrefs.accent));
    document.querySelectorAll('[data-set-grid]').forEach(b => b.classList.toggle('active', b.dataset.setGrid === uiPrefs.grid));
    spWave?.render();
    kaWave?.render();
  }

  const popover = $('theme-popover');
  $('theme-trigger').addEventListener('click', e => {
    e.stopPropagation();
    const open = popover.hidden;
    popover.hidden = !open;
    $('theme-trigger').setAttribute('aria-expanded', String(open));
  });
  document.addEventListener('click', e => {
    if (!popover.hidden && !popover.contains(e.target) && !e.target.closest('#theme-trigger')) {
      popover.hidden = true;
      $('theme-trigger').setAttribute('aria-expanded', 'false');
    }
  });
  document.querySelectorAll('[data-set-theme]').forEach(b => b.addEventListener('click', () => { uiPrefs.theme = b.dataset.setTheme; saveUiPrefs(); applyAppearance(); }));
  document.querySelectorAll('[data-set-accent]').forEach(b => b.addEventListener('click', () => { uiPrefs.accent = b.dataset.setAccent; saveUiPrefs(); applyAppearance(); }));
  document.querySelectorAll('[data-set-grid]').forEach(b => b.addEventListener('click', () => { uiPrefs.grid = b.dataset.setGrid; saveUiPrefs(); applyAppearance(); }));

  /* ------------------------------------------------------------------ *
   * SPA Routing
   * ------------------------------------------------------------------ */
  const ROUTE_TO_PATH = { overview: '/', models: '/models', speech: '/kokoro', kaldi: '/kaldi', translation: '/translation' };
  function pathToRoute(pathname) {
    const p = pathname.replace(/\/+$/, '') || '/';
    if (p === '/models' || p === '/setup') return 'models';
    if (p === '/kokoro' || p === '/speech') return 'speech';
    if (p === '/kaldi' || p === '/kaldi/dashboard') return 'kaldi';
    if (p === '/translation') return 'translation';
    return 'overview';
  }
  let activeRoute = pathToRoute(location.pathname);

  function navigate(route, push = true) {
    if (!ROUTE_TO_PATH[route]) route = 'overview';
    activeRoute = route;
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
    if (push && location.pathname !== ROUTE_TO_PATH[route]) history.pushState({ route }, '', ROUTE_TO_PATH[route]);
    if (push) window.scrollTo({ top: 0, behavior: 'instant' });
    if (route === 'speech') spWave?.render();
    if (route === 'kaldi') kaWave?.render();
  }

  document.addEventListener('click', e => {
    const target = e.target.closest('[data-route]');
    if (!target) return;
    if (target.tagName === 'A') e.preventDefault();
    navigate(target.dataset.route);
  });
  window.addEventListener('popstate', () => navigate(pathToRoute(location.pathname), false));
  window.addEventListener('keydown', e => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    const map = { '1': 'overview', '2': 'models', '3': 'speech', '4': 'kaldi', '5': 'translation' };
    if (map[e.key]) { e.preventDefault(); navigate(map[e.key]); }
  });

  /* ------------------------------------------------------------------ *
   * Visual Effects
   * ------------------------------------------------------------------ */
  const { DotRipple, WaveformView, QR } = window.SigooEffects;
  const ovRipple = new DotRipple($('ov-ripple'));
  const spRipple = new DotRipple($('sp-ripple'));
  const kaRipple = new DotRipple($('ka-ripple'));
  const trRipple = new DotRipple($('tr-ripple'));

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
   * State & Overview
   * ------------------------------------------------------------------ */
  let state = null;
  let receivedAt = 0;
  let online = false;
  let pendingModelAction = false;
  let activeSnippet = 'tts';
  let confirmDeleteId = null;

  function primaryEndpoint() {
    const net = state?.setup?.system?.network;
    return state?.setup?.client_server_url || net?.primary_lan_url || `${location.protocol}//${location.host}`;
  }

  function updateSnippet() {
    const base = primaryEndpoint();
    const snippets = {
      tts: `curl --fail-with-body ${base}/tts \\\n  -H 'Content-Type: application/json' \\\n  -d '{"voice":"zf_001","text":"你好，我是 Sigoo。","format":"mp3"}' \\\n  --output speech.mp3`,
      kaldi: `# Pronunciation scoring\ncurl --fail-with-body '${base}/kaldi/score?phrase=hello&mode=both' \\\n  -H 'Content-Type: audio/wav' --data-binary @take.wav\n\n# Voice search transcription\ncurl --fail-with-body '${base}/kaldi/score?mode=transcribe' \\\n  -H 'Content-Type: audio/wav' --data-binary @take.wav`,
      translate: `curl --fail-with-body ${base}/translate \\\n  -H 'Content-Type: application/json' \\\n  -d '{"text":"这家餐厅的菜很好吃。","source":"zho_Hans","target":"eng_Latn"}'`,
    };
    $('api-snippet-code').textContent = snippets[activeSnippet];
  }

  $('api-snippet-tabs').addEventListener('click', e => {
    const btn = e.target.closest('[data-snippet]');
    if (!btn) return;
    activeSnippet = btn.dataset.snippet;
    $('api-snippet-tabs').querySelectorAll('.segment-btn').forEach(b => b.classList.toggle('active', b === btn));
    updateSnippet();
  });
  $('copy-snippet').addEventListener('click', () => copyText($('api-snippet-code').textContent, $('copy-snippet')));

  document.querySelectorAll('[data-copy-text]').forEach(btn => {
    btn.addEventListener('click', () => {
      const val = $(btn.dataset.copyText)?.textContent?.trim();
      if (val && !val.includes('unavailable') && val !== 'Detecting…') copyText(val, btn);
    });
  });

  $('ov-qr-btn').addEventListener('click', () => {
    const url = primaryEndpoint();
    $('qr-svg').innerHTML = QR.toSvg(url, 196);
    $('qr-url').textContent = url;
    $('qr-modal').hidden = false;
  });
  $('qr-close').addEventListener('click', () => { $('qr-modal').hidden = true; });
  $('qr-modal').addEventListener('click', e => { if (e.target === $('qr-modal')) $('qr-modal').hidden = true; });

  $('ov-selftest-btn').addEventListener('click', async () => {
    const btn = $('ov-selftest-btn');
    btn.disabled = true;
    btn.textContent = 'Testing…';
    ovRipple.setActive(true);
    try {
      const res = await fetch('/setup/self-test', { method: 'POST' });
      const data = await res.json();
      const box = $('ov-selftest-results');
      box.hidden = false;
      box.replaceChildren(...data.checks.map(check => {
        const row = el('div', '', `selftest-item ${check.ok ? 'ok' : 'fail'}`);
        const body = document.createElement('div');
        body.append(el('strong', check.label), el('span', check.detail));
        row.append(el('span', check.ok ? '✓' : '!', 'mark'), body);
        return row;
      }));
      toast(data.all_ready ? 'All Sigoo checks passed' : 'Self-test complete — install missing models to enable all features', data.all_ready ? 'ok' : '');
    } catch {
      toast('Self-test failed', 'danger');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Run Self-Test';
      setTimeout(() => ovRipple.setActive(false), 750);
    }
  });

  function renderOverview() {
    if (!state) return;
    const { kokoro, kaldi, translation: tr, setup } = state;
    const caps = setup.capabilities;
    const byId = Object.fromEntries(setup.components.map(c => [c.id, c]));
    const readyCount = [caps.pronunciation, caps.speaking, caps.translation].filter(Boolean).length;

    $('ov-title').textContent = readyCount === 3 ? 'Ready for Sigoo.' : readyCount > 0 ? `${readyCount} of 3 ready.` : 'Download models.';
    $('ov-copy').textContent = readyCount === 3
      ? 'Speech synthesis, Mandarin scoring, and local translation are online. Paste either address below into Sigoo.'
      : 'Open Models & Setup to download Kokoro, NLLB-200, or Kaldi with one click.';

    const capItems = [
      { key: 'pronunciation', label: '/tts', route: caps.pronunciation ? 'speech' : 'models' },
      { key: 'speaking', label: '/kaldi', route: caps.speaking ? 'kaldi' : 'models' },
      { key: 'translation', label: '/translate', route: caps.translation ? 'translation' : 'models' },
    ];
    $('ov-capabilities').replaceChildren(...capItems.map(item => {
      const ok = caps[item.key];
      const b = el('button', '', `cap-pill ${ok ? 'ready' : ''}`);
      b.type = 'button';
      b.append(document.createElement('i'), el('span', item.label));
      b.addEventListener('click', () => navigate(item.route));
      return b;
    }));

    const net = setup.system.network;
    $('ov-local-url').textContent = net.local_url || `http://localhost:${location.port || 1111}`;
    const lan = setup.client_server_url || net.primary_lan_url;
    $('ov-lan-url').textContent = lan || 'LAN unavailable';
    $('ov-copy-lan').disabled = !lan;

    const missing = setup.components.filter(c => !c.installed).length;
    const activeDl = setup.components.some(c => ['downloading', 'building', 'extracting'].includes(c.task?.state));
    const badge = $('nav-models-badge');
    badge.hidden = !activeDl && missing === 0;
    badge.textContent = activeDl ? '…' : String(missing);

    // Engines
    const kInst = byId.kokoro?.installed;
    const kStates = { sleeping: ['Sleeping', ''], loading: ['Loading', 'warn'], generating: ['Running', 'accent'], ready: ['Ready', 'ok'], unloading: ['Unloading', 'warn'] };
    setPill($('ov-kokoro-pill'), ...(kInst ? (kStates[kokoro.model_state] || ['Sleeping', '']) : ['Missing', 'warn']));
    $('ov-kokoro-mem').textContent = kokoro.model_loaded ? fmtBytes(kokoro.gpu_allocated_bytes) : '0 MB';
    $('ov-kokoro-done').textContent = String(kokoro.completed_requests);
    $('ov-kokoro-load').hidden = !kInst;
    $('ov-kokoro-unload').hidden = !kInst;
    $('ov-kokoro-dl').hidden = !!kInst;
    $('ov-kokoro-load').disabled = pendingModelAction || kokoro.busy || kokoro.model_loaded;
    $('ov-kokoro-unload').disabled = pendingModelAction || kokoro.busy || !kokoro.model_loaded;

    if (!kaldi.ready) setPill($('ov-kaldi-pill'), 'Missing', 'warn');
    else if (kaldi.busy) setPill($('ov-kaldi-pill'), 'Running', 'accent');
    else if (kaldi.worker_loaded) setPill($('ov-kaldi-pill'), 'Ready', 'ok');
    else setPill($('ov-kaldi-pill'), 'Sleeping', '');
    $('ov-kaldi-mem').textContent = kaldi.worker_loaded ? fmtBytes(kaldi.worker_resident_bytes) : '0 MB';
    $('ov-kaldi-done').textContent = String(kaldi.completed);
    $('ov-kaldi-unload').hidden = !kaldi.ready;
    $('ov-kaldi-dl').hidden = !!kaldi.ready;
    $('ov-kaldi-unload').disabled = !kaldi.worker_loaded || kaldi.busy || kaldi.queued > 0;

    const tInst = byId.nllb?.installed;
    const tStates = { sleeping: ['Sleeping', ''], loading: ['Loading', 'warn'], translating: ['Running', 'accent'], ready: ['Ready', 'ok'], unloading: ['Unloading', 'warn'] };
    setPill($('ov-trans-pill'), ...(tInst ? (tStates[tr.model_state] || ['Sleeping', '']) : ['Missing', 'warn']));
    $('ov-trans-mem').textContent = tr.model_loaded ? fmtBytes(tr.gpu_allocated_bytes) : '0 MB';
    $('ov-trans-done').textContent = String(tr.completed_requests);
    $('ov-trans-load').hidden = !tInst;
    $('ov-trans-unload').hidden = !tInst;
    $('ov-trans-dl').hidden = !!tInst;
    $('ov-trans-load').disabled = pendingModelAction || tr.busy || tr.model_loaded;
    $('ov-trans-unload').disabled = pendingModelAction || tr.busy || !tr.model_loaded;

    // Hardware Ledger
    const hw = setup.system.hardware;
    const plat = setup.system.platform;
    const tools = setup.system.tools;
    const svc = setup.system.service;
    $('hw-gpu').textContent = hw.gpu.name;
    $('hw-vram').textContent = hw.gpu.vram_total_bytes ? `${fmtBytes(hw.gpu.vram_used_bytes)} / ${fmtBytes(hw.gpu.vram_total_bytes)} VRAM` : 'CPU compute';
    $('hw-os').textContent = plat.os;
    $('hw-cpu').textContent = `${hw.cpu_count} threads · ${fmtBytes(hw.ram_available_bytes)} free RAM`;
    $('hw-disk').textContent = `${fmtBytes(hw.disk_free_bytes)} free`;
    $('hw-tools').textContent = `ffmpeg ${tools.ffmpeg ? '✓' : '✗'} · espeak ${tools.espeak ? '✓' : '✗'}`;
    $('hw-service').textContent = svc.installed ? (svc.active ? 'Active' : 'Stopped') : 'Manual';
    $('hw-service-sub').textContent = svc.installed ? `${svc.unit}${svc.enabled ? ' · boot' : ''}` : 'Run ./sigoo-server install-service';

    updateSnippet();
  }

  /* ------------------------------------------------------------------ *
   * 02 / Models & Setup
   * ------------------------------------------------------------------ */
  async function triggerInstall(componentId) {
    try {
      const res = await fetch(`/setup/components/${componentId}/install`, { method: 'POST' });
      if (!res.ok) throw new Error(await apiError(res));
      toast(`Installing ${componentId}…`, 'ok');
      window.SigooLogs?.open('setup');
      refreshAll();
    } catch (err) { toast(err.message, 'danger'); }
  }
  async function triggerCancel(componentId) {
    await fetch(`/setup/components/${componentId}/cancel`, { method: 'POST' }).catch(() => {});
    toast('Cancelling…');
    refreshAll();
  }
  async function triggerRemove(componentId) {
    if (confirmDeleteId !== componentId) {
      confirmDeleteId = componentId;
      renderModels();
      setTimeout(() => { if (confirmDeleteId === componentId) { confirmDeleteId = null; renderModels(); } }, 4500);
      return;
    }
    confirmDeleteId = null;
    try {
      const res = await fetch(`/setup/components/${componentId}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(await apiError(res));
      toast(`Removed ${componentId}`);
      await refreshAll();
      loadVoices();
      loadLanguages();
    } catch (err) { toast(err.message, 'danger'); }
  }

  $('install-core-btn').addEventListener('click', async () => {
    const missing = (state?.setup?.components || []).filter(c => !c.installed && c.kind === 'model');
    if (!missing.length) return toast('All models already installed', 'ok');
    for (const c of missing) await triggerInstall(c.id);
  });
  document.querySelectorAll('[data-quick-install]').forEach(b => b.addEventListener('click', () => { navigate('models'); triggerInstall(b.dataset.quickInstall); }));
  $('ov-kokoro-dl').addEventListener('click', () => { navigate('models'); triggerInstall('kokoro'); });
  $('ov-trans-dl').addEventListener('click', () => { navigate('models'); triggerInstall('nllb'); });
  $('ov-kaldi-dl').addEventListener('click', () => navigate('models'));

  function renderModels() {
    if (!state) return;
    const { components, system } = state.setup;
    const totalUsed = components.reduce((s, c) => s + (c.disk_bytes || 0), 0);
    setPill($('models-disk-summary'), `${fmtBytes(totalUsed)} used · ${fmtBytes(system.hardware.disk_free_bytes)} free`, '');

    const missingModels = components.filter(c => !c.installed && c.kind === 'model');
    $('install-core-btn').disabled = missingModels.length === 0;
    $('install-core-btn').textContent = missingModels.length ? `Download ${missingModels.length} Missing` : 'All Models Installed';

    const svc = system.service;
    setPill($('service-pill'), svc.installed ? `${svc.unit} · ${svc.active ? 'active' : 'stopped'}` : 'Not installed', svc.active ? 'ok' : '');

    $('models-stack').replaceChildren(...components.map(comp => {
      const task = comp.task || {};
      const busy = ['downloading', 'building', 'extracting'].includes(task.state);
      const row = el('article', '', 'model-row');

      const info = document.createElement('div');
      const titleWrap = el('div', '', 'model-row-title');
      const badge = el('span', '', 'pill');
      badge.append(document.createElement('i'), el('span', ''));
      if (busy) setPill(badge, task.state === 'building' ? 'Building…' : `${Math.round(task.progress || 0)}%`, 'accent');
      else if (comp.installed) setPill(badge, comp.external ? 'External · Ready' : 'Installed', 'ok');
      else if (task.state === 'failed') setPill(badge, 'Failed', 'danger');
      else setPill(badge, 'Not installed', 'warn');

      titleWrap.append(el('h2', comp.name), badge);
      const desc = el('p', comp.description, 'model-row-desc');
      const meta = el('div', '', 'model-row-meta');
      meta.append(
        el('span', comp.installed ? fmtBytes(comp.disk_bytes) : `~${fmtBytes(comp.estimated_bytes)}`),
        el('span', '·'),
        el('span', comp.sigoo_feature),
        el('span', '·'),
        el('span', comp.license),
        el('span', '·'),
        el('span', comp.details),
      );
      info.append(titleWrap, desc, meta);

      const actions = el('div', '', 'model-row-actions');
      if (busy) {
        const cancelBtn = el('button', 'Cancel', 'btn btn-sm btn-danger');
        cancelBtn.type = 'button'; cancelBtn.addEventListener('click', () => triggerCancel(comp.id));
        const logsBtn = el('button', 'Logs', 'btn btn-sm btn-ghost');
        logsBtn.type = 'button'; logsBtn.addEventListener('click', () => window.SigooLogs?.open('setup'));
        actions.append(cancelBtn, logsBtn);
      } else if (!comp.installed) {
        const dlBtn = el('button', comp.kind === 'build' ? 'Build Engine' : 'Download', 'btn btn-primary');
        dlBtn.type = 'button';
        dlBtn.disabled = comp.requirements?.length > 0;
        dlBtn.addEventListener('click', () => triggerInstall(comp.id));
        actions.append(dlBtn);
      } else {
        const vBtn = el('button', comp.kind === 'build' ? 'Rebuild' : 'Verify', 'btn btn-sm btn-ghost');
        vBtn.type = 'button'; vBtn.addEventListener('click', () => triggerInstall(comp.id));
        actions.append(vBtn);
        if (comp.removable) {
          const confirming = confirmDeleteId === comp.id;
          const delBtn = el('button', confirming ? 'Confirm Delete' : 'Remove', `btn btn-sm ${confirming ? 'btn-danger' : 'btn-ghost'}`);
          delBtn.type = 'button'; delBtn.addEventListener('click', () => triggerRemove(comp.id));
          actions.append(delBtn);
        }
      }

      row.append(info, actions);

      if (busy || task.error) {
        const pw = el('div', '', 'progress-wrap');
        if (busy) {
          const track = el('div', '', 'progress-track');
          const bar = el('div', '', 'progress-bar');
          if (task.progress == null || task.progress <= 1) bar.classList.add('indeterminate');
          else bar.style.width = `${Math.min(100, Math.max(2, task.progress))}%`;
          track.append(bar);
          const cap = el('div', '', 'progress-caption');
          const bytesStr = task.total_bytes > 0 && task.downloaded_bytes > 0 ? `${fmtBytes(task.downloaded_bytes)} / ${fmtBytes(task.total_bytes)}` : '';
          cap.append(el('span', task.stage || 'Working…'), el('span', bytesStr));
          pw.append(track, cap);
        }
        if (task.error) pw.append(el('div', task.error, 'banner danger'));
        row.append(pw);
      }
      return row;
    }));
  }

  let idleInit = false;
  const IDLE_MODELS = [
    { key: 'kokoro_idle_seconds', label: 'Kokoro Speech', hint: 'GPU · ~550 MB VRAM' },
    { key: 'kaldi_idle_seconds', label: 'Kaldi Mandarin', hint: 'CPU · resident worker' },
    { key: 'translation_idle_seconds', label: 'NLLB-200 Translation', hint: 'GPU · ~1.2 GB VRAM' },
  ];
  const IDLE_PRESETS = [
    { label: '5m', sec: 300 }, { label: '15m', sec: 900 }, { label: '30m', sec: 1800 },
    { label: '1h', sec: 3600 }, { label: 'Never', sec: null },
  ];

  async function saveIdleSetting(key, seconds) {
    try {
      const res = await fetch('/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ [key]: seconds }) });
      if (!res.ok) throw new Error(await apiError(res));
      toast(seconds === null ? 'Idle unload disabled' : `Idle off set to ${fmtDuration(seconds)}`, 'ok');
      refreshAll();
    } catch (err) { toast(err.message, 'danger'); }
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
        const ctrl = el('div', '', 'idle-row-controls');
        const chips = el('div', '', 'chip-row');
        for (const p of IDLE_PRESETS) {
          const b = el('button', p.label, 'chip');
          b.type = 'button';
          b.dataset.idlePreset = p.sec === null ? 'never' : String(p.sec);
          b.addEventListener('click', () => saveIdleSetting(item.key, p.sec));
          chips.append(b);
        }
        const form = el('form', '', 'idle-custom');
        const num = document.createElement('input'); num.className = 'input'; num.type = 'number'; num.min = '1'; num.step = 'any'; num.placeholder = 'Custom';
        const unit = document.createElement('select'); unit.className = 'select';
        for (const [v, t] of [['60', 'min'], ['1', 'sec'], ['3600', 'hr']]) { const o = el('option', t); o.value = v; unit.append(o); }
        const btn = el('button', 'Set', 'btn btn-sm'); btn.type = 'submit';
        form.append(num, unit, btn);
        form.addEventListener('submit', e => {
          e.preventDefault();
          const sec = Number(num.value) * Number(unit.value);
          if (!Number.isFinite(sec) || sec < 1 || sec > 604800) return toast('Enter 1 sec – 7 days', 'danger');
          saveIdleSetting(item.key, sec);
        });
        ctrl.append(chips, form);
        row.append(info, ctrl);
        return row;
      }));
    }
    for (const item of IDLE_MODELS) {
      const row = host.querySelector(`[data-idle-row="${item.key}"]`);
      if (!row) continue;
      const val = state.settings[item.key];
      const match = val === null ? 'never' : String(val);
      row.querySelectorAll('[data-idle-preset]').forEach(b => b.classList.toggle('active', b.dataset.idlePreset === match));
    }
  }

  /* ------------------------------------------------------------------ *
   * 03 / Kokoro Speech Studio
   * ------------------------------------------------------------------ */
  let allVoices = [], voicesLoading = false, voiceFilter = 'all', speechFormat = 'mp3', spAudioUrl = null, spGenerating = false;

  async function loadVoices() {
    if (voicesLoading) return;
    voicesLoading = true;
    try {
      const res = await fetch('/voices', { cache: 'no-store' });
      if (!res.ok) return;
      allVoices = (await res.json()).voices || [];
      renderVoiceSelect();
    } catch {} finally { voicesLoading = false; }
  }

  function renderVoiceSelect() {
    const q = $('sp-voice-search').value.trim().toLowerCase();
    const favs = new Set(uiPrefs.favVoices || []);
    const filtered = allVoices.filter(v => {
      if (voiceFilter === 'zf' && !v.id.startsWith('zf_')) return false;
      if (voiceFilter === 'zm' && !v.id.startsWith('zm_')) return false;
      if (voiceFilter === 'en' && !v.id.startsWith('af_') && !v.id.startsWith('bf_')) return false;
      if (voiceFilter === 'fav' && !favs.has(v.id)) return false;
      if (q && !v.id.toLowerCase().includes(q) && !(v.description || '').toLowerCase().includes(q)) return false;
      return true;
    });
    const sel = $('sp-voice'), prev = sel.value;
    sel.replaceChildren();
    if (!filtered.length) {
      sel.append(el('option', allVoices.length ? 'No matching voices' : 'No voices downloaded'));
      $('sp-voice-count').textContent = `0 / ${allVoices.length}`;
      return;
    }
    const groups = new Map();
    for (const v of filtered) {
      const key = v.description || 'Voices';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(v);
    }
    for (const [label, list] of groups) {
      const grp = document.createElement('optgroup'); grp.label = label;
      for (const v of list) {
        const opt = el('option', `${favs.has(v.id) ? '★ ' : ''}${v.id}${v.id === 'zf_001' ? ' · Sigoo default' : ''}`);
        opt.value = v.id; grp.append(opt);
      }
      sel.append(grp);
    }
    if (prev && filtered.some(v => v.id === prev)) sel.value = prev;
    else if (filtered.some(v => v.id === 'zf_001')) sel.value = 'zf_001';
    $('sp-voice-count').textContent = `${filtered.length} voices`;
    syncFavBtn();
  }

  function syncFavBtn() {
    const isFav = (uiPrefs.favVoices || []).includes($('sp-voice').value);
    $('sp-fav-btn').textContent = isFav ? '★' : '☆';
    $('sp-fav-btn').style.color = isFav ? 'var(--warn)' : '';
  }

  $('sp-voice-filters').addEventListener('click', e => {
    const chip = e.target.closest('[data-vfilter]');
    if (!chip) return;
    voiceFilter = chip.dataset.vfilter;
    $('sp-voice-filters').querySelectorAll('.chip').forEach(c => c.classList.toggle('active', c === chip));
    renderVoiceSelect();
  });
  $('sp-voice-search').addEventListener('input', renderVoiceSelect);
  $('sp-voice').addEventListener('change', syncFavBtn);
  $('sp-fav-btn').addEventListener('click', () => {
    const id = $('sp-voice').value; if (!id) return;
    const set = new Set(uiPrefs.favVoices || []);
    set.has(id) ? set.delete(id) : set.add(id);
    uiPrefs.favVoices = [...set]; saveUiPrefs(); renderVoiceSelect();
  });
  document.querySelectorAll('[data-sp-sample]').forEach(b => b.addEventListener('click', () => {
    $('sp-text').value = b.dataset.spSample;
    $('sp-chars').textContent = `${$('sp-text').value.length} / 500 · Ctrl+Enter`;
    $('sp-text').focus();
  }));
  $('sp-text').addEventListener('input', () => { $('sp-chars').textContent = `${$('sp-text').value.length} / 500 · Ctrl+Enter`; });
  $('sp-text').addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $('sp-form').requestSubmit(); } });
  $('sp-speed').addEventListener('input', () => { $('sp-speed-val').textContent = `${Number($('sp-speed').value).toFixed(2).replace(/0$/, '')}×`; });
  document.querySelectorAll('[data-sp-speed]').forEach(b => b.addEventListener('click', () => { $('sp-speed').value = b.dataset.spSpeed; $('sp-speed').dispatchEvent(new Event('input')); }));
  $('sp-format-seg').addEventListener('click', e => {
    const btn = e.target.closest('[data-format]'); if (!btn) return;
    speechFormat = btn.dataset.format;
    $('sp-format-seg').querySelectorAll('.segment-btn').forEach(b => b.classList.toggle('active', b === btn));
  });

  $('sp-play').addEventListener('click', () => { if (spAudio.src) spAudio.paused ? spAudio.play().catch(() => {}) : spAudio.pause(); });
  spAudio.addEventListener('play', () => { $('sp-play').textContent = 'Pause'; });
  spAudio.addEventListener('pause', () => { $('sp-play').textContent = 'Play'; });
  spAudio.addEventListener('ended', () => { $('sp-play').textContent = 'Play'; spWave.seek(0); });
  spAudio.addEventListener('timeupdate', () => {
    spWave.seek(spAudio.currentTime);
    $('sp-time').textContent = `${fmtAudioTime(spAudio.currentTime)} / ${fmtAudioTime(spAudio.duration || 0)}`;
  });

  async function kokoroModelAction(action) {
    pendingModelAction = true; renderOverview(); renderSpeech();
    try {
      const res = await fetch(`/model/${action}`, { method: 'POST' });
      if (!res.ok) throw new Error(await apiError(res));
      toast(action === 'load' ? 'Kokoro loaded' : 'Kokoro unloaded · VRAM released', 'ok');
    } catch (err) { toast(err.message, 'danger'); }
    finally { pendingModelAction = false; refreshAll(); }
  }
  $('sp-load').addEventListener('click', () => kokoroModelAction('load'));
  $('sp-unload').addEventListener('click', () => kokoroModelAction('unload'));
  $('ov-kokoro-load').addEventListener('click', () => kokoroModelAction('load'));
  $('ov-kokoro-unload').addEventListener('click', () => kokoroModelAction('unload'));

  $('sp-form').addEventListener('submit', async e => {
    e.preventDefault(); if (spGenerating) return;
    const text = $('sp-text').value.trim(); if (!text) return;
    spGenerating = true; $('sp-error').hidden = true;
    $('sp-generate').disabled = true; $('sp-generate').textContent = 'Generating…';
    $('sp-meta').textContent = state?.kokoro?.model_loaded ? 'Synthesizing…' : 'Loading Kokoro & synthesizing…';
    spRipple.setActive(true);
    try {
      const res = await fetch('/tts', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ voice: $('sp-voice').value, text, speed: Number($('sp-speed').value), format: speechFormat }),
      });
      if (!res.ok) throw new Error(await apiError(res));
      const blob = await res.blob();
      spAudio.pause();
      if (spAudioUrl) URL.revokeObjectURL(spAudioUrl);
      spAudioUrl = URL.createObjectURL(blob);
      spAudio.src = spAudioUrl;
      await spWave.load(blob);
      const sec = Number(res.headers.get('X-Audio-Duration')) || spWave.duration || 0;
      $('sp-play').disabled = false;
      $('sp-time').textContent = `0:00 / ${fmtAudioTime(sec)}`;
      $('sp-meta').textContent = `${sec.toFixed(2)}s · ${fmtBytes(blob.size)} · ${speechFormat.toUpperCase()}`;
      $('sp-download').href = spAudioUrl;
      $('sp-download').download = `sigoo-speech.${speechFormat}`;
      $('sp-download').hidden = false;
      spAudio.play().catch(() => {});
    } catch (err) {
      $('sp-error').textContent = err.message; $('sp-error').hidden = false;
      $('sp-meta').textContent = 'Synthesis failed';
    } finally {
      spGenerating = false; spRipple.setActive(false);
      $('sp-generate').textContent = 'Generate'; $('sp-generate').disabled = !online;
      refreshAll();
    }
  });

  function renderSpeech() {
    if (!state) return;
    const k = state.kokoro;
    const inst = state.setup.components.find(c => c.id === 'kokoro')?.installed;
    $('sp-missing-banner').hidden = !!inst;
    const states = { sleeping: ['Sleeping', ''], loading: ['Loading', 'warn'], generating: ['Running', 'accent'], ready: ['Ready', 'ok'], unloading: ['Unloading', 'warn'] };
    setPill($('sp-status-pill'), ...(inst ? (states[k.model_state] || ['Sleeping', '']) : ['Not installed', 'warn']));
    $('sp-vram').textContent = k.model_loaded ? fmtBytes(k.gpu_allocated_bytes) : '0 MB';
    $('sp-queue').textContent = k.requests.length ? `${k.queued} waiting` : 'Idle';
    $('sp-done').textContent = String(k.completed_requests);
    $('sp-load').disabled = !inst || pendingModelAction || k.busy || k.model_loaded;
    $('sp-unload').disabled = !inst || pendingModelAction || k.busy || !k.model_loaded;
    $('sp-generate').disabled = !online || !inst || spGenerating;

    const recent = k.recent_requests || [];
    $('sp-history-empty').hidden = recent.length > 0;
    $('sp-history-summary').textContent = `${k.completed_requests} completed${k.failed_requests ? ` · ${k.failed_requests} failed` : ''}`;
    $('sp-history-list').replaceChildren(...recent.map(r => {
      const li = el('li', '', 'ledger-row');
      const left = document.createElement('div');
      left.style.display = 'flex'; left.style.gap = '12px'; left.style.alignItems = 'baseline'; left.style.minWidth = '0';
      left.append(el('strong', r.voice), el('span', r.text || (r.kind === 'speech' ? '' : 'Model control'), 'ledger-preview'));
      const right = document.createElement('div');
      right.style.display = 'flex'; right.style.gap = '12px'; right.style.alignItems = 'center';
      right.append(el('small', `${r.elapsed_seconds}s`), el('time', fmtLocalTime(r.finished_at)));
      if (r.text) {
        const reuse = el('button', 'Reuse', 'btn btn-sm btn-ghost');
        reuse.type = 'button';
        reuse.addEventListener('click', () => {
          $('sp-text').value = r.text;
          $('sp-chars').textContent = `${r.text.length} / 500 · Ctrl+Enter`;
          window.scrollTo({ top: 0, behavior: 'smooth' });
        });
        right.append(reuse);
      }
      li.append(left, right);
      return li;
    }));

    const errs = k.errors || [];
    $('sp-errors-box').hidden = errs.length === 0;
    $('sp-errors-count').textContent = `(${errs.length})`;
    $('sp-errors-list').replaceChildren(...errs.map(e => {
      const li = el('li', '', 'ledger-row');
      li.append(el('strong', `${e.voice} · ${e.message}`), el('time', fmtLocalTime(e.timestamp)));
      return li;
    }));
  }

  /* ------------------------------------------------------------------ *
   * 04 / Kaldi Pronunciation Lab
   * ------------------------------------------------------------------ */
  const ka = {
    mode: 'practice', phrases: [], selected: null, busy: false, recording: false, starting: false,
    recorder: null, stream: null, ctx: null, analyser: null, chunks: [], start: 0, timer: null, raf: null,
    blob: null, audioUrl: null, currentData: null, matrixName: null, matrixOffset: 0,
  };

  function setKaldiMode(mode) {
    ka.mode = mode;
    $('ka-mode-seg').querySelectorAll('.segment-btn').forEach(b => b.classList.toggle('active', b.dataset.kamode === mode));
    $('ka-practice-head').hidden = mode !== 'practice';
    $('ka-phrase-bar').hidden = mode !== 'practice';
    $('ka-transcribe-head').hidden = mode !== 'transcribe';
    $('ka-custom-head').hidden = mode !== 'custom';
    $('ka-transcribe-opt').hidden = mode === 'transcribe';
    $('ka-feedback-title').textContent = mode === 'transcribe' ? 'Voice Search Result' : 'Pronunciation Breakdown';
    $('ka-transcript-card').hidden = mode !== 'transcribe';
    $('ka-results').hidden = mode === 'transcribe';
    if (mode === 'practice' && ka.selected) renderKaldiPlaceholders();
    else if (mode === 'custom') $('ka-results').replaceChildren();
  }
  $('ka-mode-seg').addEventListener('click', e => {
    const btn = e.target.closest('[data-kamode]');
    if (btn && !ka.busy && !ka.recording) setKaldiMode(btn.dataset.kamode);
  });

  async function loadKaldiPhrases() {
    try {
      const res = await fetch('/kaldi/phrases');
      if (!res.ok) return;
      ka.phrases = await res.json();
      if (ka.phrases.length && !ka.selected) selectPhrase(ka.phrases[0]);
      else renderPhraseBar();
    } catch {}
  }

  function renderPhraseBar() {
    $('ka-phrase-bar').replaceChildren(...ka.phrases.map(p => {
      const b = el('button', `${p.chinese} · ${p.english}`, `chip ${p.id === ka.selected?.id ? 'active' : ''}`);
      b.type = 'button';
      b.addEventListener('click', () => { if (!ka.busy && !ka.recording) selectPhrase(p); });
      return b;
    }));
  }

  function selectPhrase(p) {
    ka.selected = p;
    $('ka-hanzi').textContent = p.chinese;
    renderTonePinyin($('ka-pinyin'), p.pinyin);
    $('ka-english').textContent = p.english;
    $('ka-note').textContent = p.note || '';
    $('ka-ref-audio').src = `/kaldi/assets/audio/${encodeURIComponent(p.id)}.wav`;
    renderPhraseBar();
    renderKaldiPlaceholders();
  }

  function renderKaldiPlaceholders() {
    if (!ka.selected) return;
    $('ka-results').replaceChildren(...ka.selected.syllables.map(s => {
      const card = el('article', '', 'syllable-card');
      const top = el('div', '', 'syllable-top');
      top.append(el('span', s.hanzi, 'syllable-hanzi'), el('span', '—', 'syllable-mark'));
      const py = el('div', '', 'syllable-py');
      renderTonePinyin(py, s.pinyin);
      card.append(top, py, el('div', 'Awaiting take', 'section-meta'));
      return card;
    }));
    $('ka-feedback-summary').textContent = 'Awaiting recording';
  }

  const BAND_LABELS = { good: 'Strong', close: 'Close', retry: 'Focus', uncertain: 'Uncertain' };
  const BAND_MARKS = { good: '✓', close: '~', retry: '!', uncertain: '?' };

  function renderKaldiResult(data) {
    ka.currentData = data;
    if (data.transcription) {
      $('ka-transcript-big').textContent = data.transcription.text || '(no speech recognized)';
      $('ka-transcript-card').hidden = false;
    } else if (ka.mode !== 'transcribe') $('ka-transcript-card').hidden = true;

    if (Array.isArray(data.syllables) && data.syllables.length) {
      $('ka-results').hidden = false;
      $('ka-results').replaceChildren(...data.syllables.map(s => {
        const card = el('article', '', `syllable-card ${s.overall_band}`);
        const top = el('div', '', 'syllable-top');
        top.append(el('span', s.hanzi, 'syllable-hanzi'), el('span', BAND_MARKS[s.overall_band] || '?', 'syllable-mark'));
        const py = el('div', '', 'syllable-py');
        renderTonePinyin(py, s.pinyin);
        const m1 = el('div', '', 'syllable-metric'); m1.append(el('span', 'Sound'), el('strong', BAND_LABELS[s.sound_band] || s.sound_band, s.sound_band));
        const m2 = el('div', '', 'syllable-metric'); m2.append(el('span', 'Tone'), el('strong', BAND_LABELS[s.tone_band] || s.tone_band, s.tone_band));
        const det = el('details', '', 'calm-details'); det.style.marginTop = '6px'; det.style.paddingTop = '8px';
        det.append(el('summary', 'Phone GOP'));
        if (s.tip) det.append(el('p', s.tip, 'section-meta'));
        for (const ph of s.phones || []) det.append(el('div', `${ph.phone}: ${ph.sound_gop.toFixed(2)}${ph.tone_gop !== null ? ` / tone ${ph.tone_gop.toFixed(2)}` : ''}`, 'section-meta'));
        card.append(top, py, m1, m2, det);
        return card;
      }));
      const sounds = data.syllables.filter(s => s.sound_band === 'good').length;
      const tones = data.syllables.filter(s => s.tone_band === 'good').length;
      $('ka-feedback-summary').textContent = `${sounds}/${data.syllables.length} sounds · ${tones}/${data.syllables.length} tones`;
    } else $('ka-feedback-summary').textContent = 'Transcribed';

    $('ka-inspector').hidden = false;
    $('ka-zip').href = data.archive_url; $('ka-zip').download = `kaldi-${data.job_id}.zip`;
    $('ka-json-link').href = `/kaldi/jobs/${data.job_id}/result`;
    $('ka-delete-job').disabled = false;
    $('ka-metrics').replaceChildren(...[
      `${data.timings.analysis_seconds.toFixed(2)}s`, `${data.timings.real_time_factor.toFixed(2)}× RTF`,
      `${data.native.cold_start ? 'cold' : 'warm'} CPU`, `${data.native.input_frames} MFCC`, `${data.native.output_frames} neural`,
    ].map(t => el('span', t, 'pill')));
    $('ka-artifacts').replaceChildren(...(data.artifacts || []).map(f => {
      const a = el('a', `${f.name} · ${fmtBytes(f.bytes)}`, 'chip'); a.href = f.url; a.download = f.name; return a;
    }));
    $('ka-raw-json').textContent = JSON.stringify(data, null, 2);
    $('ka-matrix-out').textContent = 'Select a matrix to inspect frames.'; $('ka-matrix-next').disabled = true;
  }

  $('ka-listen').addEventListener('click', () => { kaPlayback.pause(); $('ka-ref-audio').currentTime = 0; $('ka-ref-audio').play().catch(() => toast('Reference audio unavailable', 'danger')); });
  $('ka-copy-tx').addEventListener('click', () => copyText($('ka-transcript-big').textContent, $('ka-copy-tx')));
  $('ka-send-tts').addEventListener('click', () => { const t = $('ka-transcript-big').textContent.trim(); if (!t || t.startsWith('(')) return; $('sp-text').value = t; $('sp-chars').textContent = `${t.length} / 500 · Ctrl+Enter`; navigate('speech'); });
  $('ka-send-trans').addEventListener('click', () => { const t = $('ka-transcript-big').textContent.trim(); if (!t || t.startsWith('(')) return; $('tr-input').value = t; $('tr-chars').textContent = `${t.length} / 2000`; navigate('translation'); });

  function updateKaldiControls() {
    const ready = !!state?.kaldi?.ready;
    const locked = ka.busy || ka.recording || ka.starting;
    $('ka-record').disabled = !ready || ka.busy || ka.starting;
    $('ka-record').classList.toggle('recording', ka.recording);
    $('ka-record-label').textContent = ka.starting ? 'Opening…' : ka.recording ? 'Stop' : ka.busy ? 'Analyzing…' : 'Record';
    $('ka-upload-btn').disabled = !ready || locked;
    $('ka-rescore').disabled = !ready || locked || !ka.blob;
  }

  function setKaldiBlob(blob) {
    if (ka.audioUrl) URL.revokeObjectURL(ka.audioUrl);
    ka.blob = blob; ka.audioUrl = URL.createObjectURL(blob);
    kaPlayback.src = ka.audioUrl;
    $('ka-play-take').hidden = false; $('ka-rescore').hidden = false;
  }
  $('ka-play-take').addEventListener('click', () => { if (kaPlayback.src) kaPlayback.paused ? kaPlayback.play().catch(() => {}) : kaPlayback.pause(); });
  kaPlayback.addEventListener('play', () => { $('ka-play-take').textContent = 'Pause Take'; });
  kaPlayback.addEventListener('pause', () => { $('ka-play-take').textContent = 'Play Take'; });
  kaPlayback.addEventListener('ended', () => { $('ka-play-take').textContent = 'Play Take'; kaWave.seek(0); });
  kaPlayback.addEventListener('timeupdate', () => kaWave.seek(kaPlayback.currentTime));

  async function runKaldiAnalysis(blob) {
    ka.busy = true; updateKaldiControls(); kaRipple.setActive(true);
    $('ka-msg').textContent = 'Uploading & analyzing…';
    try {
      const params = new URLSearchParams();
      if (ka.mode === 'transcribe') params.set('mode', 'transcribe');
      else if (ka.mode === 'custom') {
        const text = $('ka-custom-text').value.trim(), phones = $('ka-custom-phones').value.trim();
        if (!text || !phones) throw new Error('Enter both expected text and Kaldi phones.');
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
        $('ka-msg').textContent = job.status === 'queued' ? `Queued (#${job.queue_position})…` : `Analyzing · ${job.stage}…`;
        await new Promise(r => setTimeout(r, 450));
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
      if (dur) $('ka-timer').textContent = `00:${String(Math.floor(dur)).padStart(2, '0')}`;
      $('ka-msg').textContent = data.audio_note || `Done in ${data.timings.analysis_seconds.toFixed(2)}s`;
    } catch (err) {
      $('ka-msg').textContent = err.message; toast(err.message, 'danger');
    } finally {
      ka.busy = false; kaRipple.setActive(false); updateKaldiControls(); refreshAll();
    }
  }

  function stopMicCleanup() {
    clearInterval(ka.timer); cancelAnimationFrame(ka.raf);
    ka.stream?.getTracks().forEach(t => t.stop()); ka.stream = null;
    if (ka.ctx) ka.ctx.close().catch(() => {}); ka.ctx = null; ka.analyser = null;
    ka.recording = false; ka.starting = false; kaWave.render(); updateKaldiControls();
  }
  function drawMicLive() {
    if (!ka.recording || !ka.analyser) return;
    const buf = new Uint8Array(ka.analyser.frequencyBinCount);
    ka.analyser.getByteTimeDomainData(buf);
    kaWave.render(buf);
    ka.raf = requestAnimationFrame(drawMicLive);
  }
  async function startRecording() {
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return toast('Mic requires localhost or HTTPS — use Upload Audio.', 'danger');
    ka.starting = true; kaWave.clear(); updateKaldiControls(); $('ka-ref-audio').pause(); kaPlayback.pause();
    try {
      ka.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      const mime = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'].find(t => MediaRecorder.isTypeSupported(t));
      ka.recorder = new MediaRecorder(ka.stream, mime ? { mimeType: mime } : {});
      ka.chunks = [];
      ka.recorder.ondataavailable = e => { if (e.data.size) ka.chunks.push(e.data); };
      ka.recorder.onstop = () => { const blob = new Blob(ka.chunks, { type: ka.recorder.mimeType }); stopMicCleanup(); setKaldiBlob(blob); runKaldiAnalysis(blob); };
      try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        ka.ctx = new AudioCtx(); ka.analyser = ka.ctx.createAnalyser(); ka.analyser.fftSize = 256;
        ka.ctx.createMediaStreamSource(ka.stream).connect(ka.analyser); await ka.ctx.resume();
      } catch { ka.analyser = null; }
      ka.starting = false; ka.recording = true; ka.start = performance.now();
      ka.recorder.start(250); updateKaldiControls(); drawMicLive();
      $('ka-msg').textContent = 'Recording… press Space or Stop when finished.';
      ka.timer = setInterval(() => {
        const sec = Math.floor((performance.now() - ka.start) / 1000);
        $('ka-timer').textContent = `00:${String(sec).padStart(2, '0')}`;
        if (sec >= 17) stopRecording();
      }, 200);
    } catch { stopMicCleanup(); toast('Could not access microphone.', 'danger'); }
  }
  function stopRecording() { if (ka.recorder?.state === 'recording') { clearInterval(ka.timer); $('ka-record').disabled = true; ka.recorder.stop(); } }

  $('ka-record').addEventListener('click', () => (ka.recording ? stopRecording() : startRecording()));
  $('ka-upload-btn').addEventListener('click', () => $('ka-upload').click());
  $('ka-upload').addEventListener('change', () => { const f = $('ka-upload').files[0]; $('ka-upload').value = ''; if (f && !ka.busy && !ka.recording) { setKaldiBlob(f); runKaldiAnalysis(f); } });
  $('ka-rescore').addEventListener('click', () => ka.blob && runKaldiAnalysis(ka.blob));

  const studioCard = $('ka-studio-card');
  studioCard.addEventListener('dragover', e => { e.preventDefault(); studioCard.classList.add('dropzone-active'); });
  studioCard.addEventListener('dragleave', () => studioCard.classList.remove('dropzone-active'));
  studioCard.addEventListener('drop', e => { e.preventDefault(); studioCard.classList.remove('dropzone-active'); const f = e.dataTransfer?.files?.[0]; if (f && !ka.busy && !ka.recording) { setKaldiBlob(f); runKaldiAnalysis(f); } });
  window.addEventListener('keydown', e => {
    if (activeRoute !== 'kaldi' || e.code !== 'Space' || e.repeat) return;
    const tag = document.activeElement?.tagName;
    if (['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(tag)) return;
    if (!state?.kaldi?.ready || ka.busy || ka.starting) return;
    e.preventDefault(); ka.recording ? stopRecording() : startRecording();
  });

  async function loadMatrix(name, offset = 0) {
    if (!ka.currentData) return;
    try {
      const res = await fetch(`/kaldi/jobs/${ka.currentData.job_id}/matrix?name=${encodeURIComponent(name)}&offset=${offset}&limit=5`);
      if (!res.ok) throw new Error(await apiError(res));
      const data = await res.json();
      ka.matrixName = name; ka.matrixOffset = data.next_offset;
      $('ka-matrix-out').textContent = `${data.name}: ${data.rows}×${data.columns}\n\n` +
        data.values.map((r, i) => `${offset + i}: ${r.slice(0, 12).map(n => n.toFixed(3)).join(' ')}`).join('\n');
      $('ka-matrix-next').disabled = data.next_offset === null;
    } catch (err) { $('ka-matrix-out').textContent = err.message; }
  }
  document.querySelectorAll('[data-matrix]').forEach(b => b.addEventListener('click', () => loadMatrix(b.dataset.matrix, 0)));
  $('ka-matrix-next').addEventListener('click', () => ka.matrixName && ka.matrixOffset !== null && loadMatrix(ka.matrixName, ka.matrixOffset));
  $('ka-delete-job').addEventListener('click', async () => {
    if (!ka.currentData) return;
    const res = await fetch(`/kaldi/jobs/${ka.currentData.job_id}`, { method: 'DELETE' });
    if (res.ok) { $('ka-delete-job').disabled = true; toast('Job artifacts deleted'); refreshAll(); }
  });

  async function unloadKaldi() {
    try {
      const res = await fetch('/kaldi/worker/unload', { method: 'POST' });
      if (!res.ok) throw new Error(await apiError(res));
      toast('Kaldi CPU worker released', 'ok'); refreshAll();
    } catch (err) { toast(err.message, 'danger'); }
  }
  $('ka-unload').addEventListener('click', unloadKaldi);
  $('ov-kaldi-unload').addEventListener('click', unloadKaldi);

  function renderKaldi() {
    if (!state) return;
    const k = state.kaldi;
    $('ka-missing-banner').hidden = !!k.ready;
    $('ka-worker-state').textContent = !k.ready ? 'Missing' : k.busy ? 'Running' : k.worker_loaded ? `PID ${k.worker_pid}` : 'Sleeping';
    $('ka-ram').textContent = k.worker_loaded ? fmtBytes(k.worker_resident_bytes) : '0 MB';
    $('ka-unload').disabled = !k.worker_loaded || k.busy || k.queued > 0;
    const jobs = k.requests || [];
    $('ka-jobs-count').textContent = String(jobs.length);
    $('ka-jobs-meta').textContent = String(jobs.length);
    $('ka-jobs-list').replaceChildren(...jobs.map(j => {
      const row = el('div', '', 'ledger-row');
      const del = el('button', j.status === 'running' || j.status === 'queued' ? 'Cancel' : 'Delete', 'btn btn-sm btn-ghost');
      del.type = 'button'; del.addEventListener('click', async () => { await fetch(`/kaldi/jobs/${j.id}`, { method: 'DELETE' }); refreshAll(); });
      row.append(el('strong', `${j.expected_text || j.mode} · ${j.status} (${j.elapsed_seconds}s)`), del);
      return row;
    }));
    updateKaldiControls();
  }

  /* ------------------------------------------------------------------ *
   * 05 / NLLB-200 Translation
   * ------------------------------------------------------------------ */
  let trBusy = false, langsLoading = false, trBeams = uiPrefs.trBeams || 4, trSpeakUrl = null;

  async function loadLanguages() {
    if (langsLoading) return;
    langsLoading = true;
    try {
      const res = await fetch('/translate/languages', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      if (!data.languages?.length) return;
      for (const id of ['tr-source', 'tr-target']) {
        const sel = $(id), common = document.createElement('optgroup'), all = document.createElement('optgroup');
        common.label = 'Common'; all.label = 'All NLLB-200';
        for (const lang of data.languages) {
          const opt = el('option', lang.name === lang.code ? lang.code : `${lang.name} · ${lang.code}`);
          opt.value = lang.code;
          (lang.name === lang.code ? all : common).append(opt);
        }
        sel.replaceChildren(common, all);
      }
      $('tr-source').value = uiPrefs.trSource || data.default_source;
      $('tr-target').value = uiPrefs.trTarget || data.default_target;
      if (!$('tr-source').value) $('tr-source').value = data.default_source;
      if (!$('tr-target').value) $('tr-target').value = data.default_target;
    } catch {} finally { langsLoading = false; }
  }

  $('tr-beams-seg').querySelectorAll('.segment-btn').forEach(b => {
    b.classList.toggle('active', Number(b.dataset.beams) === trBeams);
    b.addEventListener('click', () => {
      trBeams = Number(b.dataset.beams); uiPrefs.trBeams = trBeams; saveUiPrefs();
      $('tr-beams-seg').querySelectorAll('.segment-btn').forEach(x => x.classList.toggle('active', x === b));
    });
  });
  document.querySelectorAll('[data-pair]').forEach(btn => btn.addEventListener('click', () => {
    const [s, t] = btn.dataset.pair.split(':');
    $('tr-source').value = s; $('tr-target').value = t;
    uiPrefs.trSource = s; uiPrefs.trTarget = t; saveUiPrefs();
  }));
  $('tr-source').addEventListener('change', () => { uiPrefs.trSource = $('tr-source').value; saveUiPrefs(); });
  $('tr-target').addEventListener('change', () => { uiPrefs.trTarget = $('tr-target').value; saveUiPrefs(); });
  $('tr-swap').addEventListener('click', () => {
    const s = $('tr-source').value; $('tr-source').value = $('tr-target').value; $('tr-target').value = s;
    if ($('tr-output').value) { $('tr-input').value = $('tr-output').value; $('tr-output').value = ''; $('tr-copy').disabled = true; $('tr-speak').disabled = true; $('tr-chars').textContent = `${$('tr-input').value.length} / 2000`; }
    uiPrefs.trSource = $('tr-source').value; uiPrefs.trTarget = $('tr-target').value; saveUiPrefs();
  });
  $('tr-input').addEventListener('input', () => { $('tr-chars').textContent = `${$('tr-input').value.length} / 2000`; });
  $('tr-input').addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $('tr-form').requestSubmit(); } });
  $('tr-copy').addEventListener('click', () => copyText($('tr-output').value, $('tr-copy')));

  $('tr-speak').addEventListener('click', async () => {
    const text = $('tr-output').value.trim().slice(0, 500); if (!text) return;
    const voice = ($('tr-target').value || '').startsWith('eng_') ? 'af_maple' : 'zf_001';
    $('tr-speak').disabled = true; $('tr-speak').textContent = 'Speaking…';
    try {
      const res = await fetch('/tts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ voice, text, format: 'mp3' }) });
      if (!res.ok) throw new Error(await apiError(res));
      const blob = await res.blob();
      const audio = $('tr-tts-audio'); audio.pause();
      if (trSpeakUrl) URL.revokeObjectURL(trSpeakUrl);
      trSpeakUrl = URL.createObjectURL(blob); audio.src = trSpeakUrl; audio.play().catch(() => {});
    } catch (err) { toast(err.message, 'danger'); }
    finally { $('tr-speak').disabled = !$('tr-output').value; $('tr-speak').textContent = 'Speak'; }
  });

  async function transModelAction(action) {
    pendingModelAction = true; renderOverview(); renderTranslation();
    try {
      const res = await fetch(`/translate/model/${action}`, { method: 'POST' });
      if (!res.ok) throw new Error(await apiError(res));
      toast(action === 'load' ? 'NLLB-200 loaded' : 'NLLB-200 unloaded · VRAM released', 'ok');
    } catch (err) { toast(err.message, 'danger'); }
    finally { pendingModelAction = false; refreshAll(); }
  }
  $('tr-load').addEventListener('click', () => transModelAction('load'));
  $('tr-unload').addEventListener('click', () => transModelAction('unload'));
  $('ov-trans-load').addEventListener('click', () => transModelAction('load'));
  $('ov-trans-unload').addEventListener('click', () => transModelAction('unload'));

  $('tr-form').addEventListener('submit', async e => {
    e.preventDefault(); if (trBusy) return;
    const text = $('tr-input').value.trim(); if (!text) return;
    if ($('tr-source').value === $('tr-target').value) return toast('Choose two different languages', 'danger');
    trBusy = true; $('tr-error').hidden = true; $('tr-submit').disabled = true; $('tr-submit').textContent = 'Translating…';
    $('tr-form-status').textContent = state?.translation?.model_loaded ? 'Translating…' : 'Loading NLLB-200…';
    trRipple.setActive(true);
    try {
      const res = await fetch('/translate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, source: $('tr-source').value, target: $('tr-target').value, beams: trBeams }),
      });
      if (!res.ok) throw new Error(await apiError(res));
      const data = await res.json();
      $('tr-output').value = data.translation;
      $('tr-copy').disabled = !data.translation;
      $('tr-speak').disabled = !data.translation || !state?.kokoro?.installed;
      $('tr-form-status').textContent = `${data.segments.length} sent · ${data.elapsed_seconds.toFixed(2)}s · ${data.device}`;
      $('tr-segments-count').textContent = `(${data.segments.length})`;
      $('tr-segments-box').hidden = data.segments.length < 2;
      $('tr-segments-list').replaceChildren(...data.segments.map(seg => {
        const li = el('li', '', 'ledger-row');
        li.append(el('small', seg.source), el('strong', seg.translation));
        return li;
      }));
    } catch (err) {
      $('tr-error').textContent = err.message; $('tr-error').hidden = false; $('tr-form-status').textContent = 'Failed';
    } finally {
      trBusy = false; trRipple.setActive(false); $('tr-submit').textContent = 'Translate'; $('tr-submit').disabled = !online; refreshAll();
    }
  });

  function renderTranslation() {
    if (!state) return;
    const t = state.translation;
    const inst = state.setup.components.find(c => c.id === 'nllb')?.installed;
    $('tr-missing-banner').hidden = !!inst;
    const states = { sleeping: ['Sleeping', ''], loading: ['Loading', 'warn'], translating: ['Running', 'accent'], ready: ['Ready', 'ok'], unloading: ['Unloading', 'warn'] };
    setPill($('tr-status-pill'), ...(inst ? (states[t.model_state] || ['Sleeping', '']) : ['Not installed', 'warn']));
    $('tr-vram').textContent = t.model_loaded ? fmtBytes(t.gpu_allocated_bytes) : '0 MB';
    $('tr-done').textContent = String(t.completed_requests);
    $('tr-load').disabled = !inst || pendingModelAction || t.busy || t.model_loaded;
    $('tr-unload').disabled = !inst || pendingModelAction || t.busy || !t.model_loaded;
    $('tr-submit').disabled = !online || !inst || trBusy;

    const recent = t.recent_requests || [];
    $('tr-history-empty').hidden = recent.length > 0;
    $('tr-history-summary').textContent = `${t.completed_requests} completed${t.failed_requests ? ` · ${t.failed_requests} failed` : ''}`;
    $('tr-history-list').replaceChildren(...recent.map(r => {
      const li = el('li', '', 'ledger-row');
      const left = document.createElement('div');
      left.style.display = 'flex'; left.style.gap = '12px'; left.style.alignItems = 'baseline'; left.style.minWidth = '0';
      left.append(el('strong', r.label), el('span', r.text ? `${r.text} → ${r.translation || ''}` : 'Model control', 'ledger-preview'));
      const right = document.createElement('div');
      right.style.display = 'flex'; right.style.gap = '12px'; right.style.alignItems = 'center';
      right.append(el('small', `${r.elapsed_seconds.toFixed(2)}s`), el('time', fmtLocalTime(r.finished_at)));
      if (r.text) {
        const loadBtn = el('button', 'Load', 'btn btn-sm btn-ghost');
        loadBtn.type = 'button';
        loadBtn.addEventListener('click', () => {
          $('tr-input').value = r.text; $('tr-output').value = r.translation || '';
          $('tr-copy').disabled = !r.translation; $('tr-chars').textContent = `${r.text.length} / 2000`;
          window.scrollTo({ top: 0, behavior: 'smooth' });
        });
        right.append(loadBtn);
      }
      li.append(left, right);
      return li;
    }));

    const errs = t.errors || [];
    $('tr-errors-box').hidden = errs.length === 0;
    $('tr-errors-count').textContent = `(${errs.length})`;
    $('tr-errors-list').replaceChildren(...errs.map(e => {
      const li = el('li', '', 'ledger-row');
      li.append(el('strong', `${e.label} · ${e.message}`), el('time', fmtLocalTime(e.timestamp)));
      return li;
    }));
  }

  /* ------------------------------------------------------------------ *
   * Live Tick & Polling
   * ------------------------------------------------------------------ */
  function tick() {
    if (!state || !online) return;
    const elapsed = (performance.now() - receivedAt) / 1000;
    $('ov-uptime').textContent = `Uptime ${fmtDuration(state.kokoro.uptime_seconds + elapsed)}`;
    const fmtIdle = (loaded, remaining) => !loaded ? 'Sleeping' : remaining == null ? 'Never' : Math.max(0, remaining - elapsed) > 0 ? fmtClock(remaining - elapsed) : 'Unloading';
    const kIdle = fmtIdle(state.kokoro.model_loaded, state.kokoro.idle_remaining_seconds);
    const kaIdle = fmtIdle(state.kaldi.worker_loaded, state.kaldi.idle_remaining_seconds);
    const tIdle = fmtIdle(state.translation.model_loaded, state.translation.idle_remaining_seconds);
    $('ov-kokoro-idle').textContent = kIdle;
    $('ov-kaldi-idle').textContent = kaIdle;
    $('ov-trans-idle').textContent = tIdle;
    $('sp-idle').textContent = kIdle;
    $('ka-idle').textContent = kaIdle;
    $('tr-idle').textContent = tIdle;
  }

  let pollTimer = null;
  async function refreshAll() {
    try {
      const res = await fetch('/api/overview', { cache: 'no-store', signal: AbortSignal.timeout(6000) });
      if (!res.ok) throw new Error('Unavailable');
      const prevKokoro = state?.kokoro?.installed;
      const prevNllb = state?.setup?.components?.find(c => c.id === 'nllb')?.installed;
      state = await res.json();
      receivedAt = performance.now();
      online = true;
      $('server-dot').className = 'brand-dot online';
      setPill($('server-status-label'), 'Online', 'ok');
      $('offline-banner').hidden = true;
      renderOverview(); renderModels(); renderIdleSettings(); renderSpeech(); renderKaldi(); renderTranslation(); tick();
      if (state.kokoro.installed && (!prevKokoro || !allVoices.length)) loadVoices();
      if (state.setup.components.find(c => c.id === 'nllb')?.installed && (!prevNllb || !$('tr-source').options.length)) loadLanguages();
    } catch {
      online = false;
      $('server-dot').className = 'brand-dot offline';
      setPill($('server-status-label'), 'Offline', 'danger');
      $('offline-banner').hidden = false;
    }
  }

  function schedulePoll() {
    clearTimeout(pollTimer);
    const activeDl = state?.setup?.components?.some(c => ['downloading', 'building', 'extracting'].includes(c.task?.state));
    pollTimer = setTimeout(async () => { await refreshAll(); schedulePoll(); }, activeDl ? 1000 : 2500);
  }

  $('retry-connection').addEventListener('click', () => refreshAll());
  window.addEventListener('sigoo-setup', () => refreshAll());
  window.addEventListener('sigoo-job', () => refreshAll());
  window.addEventListener('pagehide', () => {
    if (spAudioUrl) URL.revokeObjectURL(spAudioUrl);
    if (ka.audioUrl) URL.revokeObjectURL(ka.audioUrl);
    if (trSpeakUrl) URL.revokeObjectURL(trSpeakUrl);
  });

  updateSnippet();
  setInterval(tick, 250);
  loadVoices();
  loadLanguages();
  loadKaldiPhrases();
  refreshAll().finally(schedulePoll);
})();
