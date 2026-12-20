/* Sigoo Server visual effects: DotRipple (inspired by Sigoo), interactive WaveformView, and pure-JS QR SVG. */
'use strict';

(() => {
  /* ------------------------------------------------------------------ *
   * 1. DotRipple: organic 3-lobed rings of softly lit dots on a canvas
   * ------------------------------------------------------------------ */
  class DotRipple {
    constructor(canvas) {
      this.canvas = canvas;
      this.active = false;
      this.frame = 0;
      this.start = 0;
      this.width = 0;
      this.height = 0;
      this.scale = 1;
      this.reach = 1;
      this.xs = new Float32Array();
      this.ys = new Float32Array();
      this.distances = new Float32Array();
      this.angles = new Float32Array();
      this.light = new Float32Array();
      this.observer = new ResizeObserver(() => this.resize());
      this.observer.observe(canvas);
      this.resize();
    }

    resize() {
      const SPACING = 12;
      const box = this.canvas.getBoundingClientRect();
      this.scale = window.devicePixelRatio || 1;
      this.width = box.width;
      this.height = box.height;
      this.canvas.width = Math.max(1, Math.round(this.width * this.scale));
      this.canvas.height = Math.max(1, Math.round(this.height * this.scale));
      const cols = Math.max(0, Math.ceil((this.width - SPACING / 2) / SPACING));
      const rows = Math.max(0, Math.ceil((this.height - SPACING / 2) / SPACING));
      const cx = this.width / 2;
      const cy = this.height / 2;
      const dots = [];
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const x = SPACING / 2 + c * SPACING;
          const y = SPACING / 2 + r * SPACING;
          dots.push({ x, y, d: Math.hypot(x - cx, y - cy), a: Math.atan2(y - cy, x - cx) });
        }
      }
      dots.sort((a, b) => a.d - b.d);
      this.xs = Float32Array.from(dots, p => p.x);
      this.ys = Float32Array.from(dots, p => p.y);
      this.distances = Float32Array.from(dots, p => p.d);
      this.angles = Float32Array.from(dots, p => p.a);
      this.light = new Float32Array(dots.length);
      this.reach = Math.hypot(cx, cy) + 120;
    }

    setActive(on) {
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) on = false;
      if (this.active === on) return;
      this.active = on;
      if (on) {
        this.resize();
        this.start = performance.now();
        this.frame = requestAnimationFrame(t => this.draw(t));
      } else {
        cancelAnimationFrame(this.frame);
        const ctx = this.canvas.getContext('2d');
        if (ctx) ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
      }
    }

    _from(dist) {
      let lo = 0, hi = this.distances.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (this.distances[mid] < dist) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    }

    draw(now) {
      if (!this.active) return;
      this.frame = requestAnimationFrame(t => this.draw(t));
      if (!this.width) return;
      const ctx = this.canvas.getContext('2d');
      if (!ctx) return;
      const PERIOD = 950;
      const LIFE = PERIOD * 3;
      const EDGE = 12;
      const TAIL = 120;
      const WOBBLE = 7;

      ctx.setTransform(this.scale, 0, 0, this.scale, 0, 0);
      ctx.clearRect(0, 0, this.width, this.height);
      ctx.fillStyle = getComputedStyle(this.canvas).color;

      const elapsed = now - this.start;
      this.light.fill(0);
      let first = this.distances.length;
      let last = 0;

      for (let age = elapsed % PERIOD, born = Math.floor(elapsed / PERIOD); age < LIFE && age <= elapsed; age += PERIOD, born--) {
        const t = age / LIFE;
        const radius = (1 - (1 - t) ** 2) * this.reach;
        const strength = 1 - t * t;
        const phase = born * 2.1 + elapsed / 950;
        const begin = this._from(radius - TAIL - WOBBLE);
        const end = this._from(radius + EDGE + WOBBLE);
        if (begin < first) first = begin;
        if (end > last) last = end;
        for (let i = begin; i < end; i++) {
          const behind = radius + Math.sin(this.angles[i] * 3 + phase) * WOBBLE - this.distances[i];
          const shape = behind < -EDGE || behind > TAIL ? 0 : behind < 0 ? 1 + behind / EDGE : (1 - behind / TAIL) ** 1.6;
          const val = shape * strength;
          if (val > this.light[i]) this.light[i] = val;
        }
      }

      const LEVELS = 7;
      for (let lvl = 1; lvl <= LEVELS; lvl++) {
        const low = (lvl - 1) / LEVELS;
        const high = lvl / LEVELS;
        const size = 0.8 + high * 1.15;
        ctx.globalAlpha = high * 0.7;
        ctx.beginPath();
        for (let i = first; i < last; i++) {
          const v = this.light[i];
          if (v < 0.06 || v <= low || v > high) continue;
          ctx.moveTo(this.xs[i] + size, this.ys[i]);
          ctx.arc(this.xs[i], this.ys[i], size, 0, Math.PI * 2);
        }
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }
  }

  /* ------------------------------------------------------------------ *
   * 2. WaveformView: decoded peaks + live mic + click-to-seek playhead
   * ------------------------------------------------------------------ */
  class WaveformView {
    constructor(canvas, onSeek = null) {
      this.canvas = canvas;
      this.onSeek = onSeek;
      this.peaks = null;
      this.duration = 0;
      this.position = 0;
      this.seq = 0;
      this.canvas.dataset.signalState = 'idle';
      this.observer = new ResizeObserver(() => this.render());
      this.observer.observe(canvas);
      if (onSeek) {
        canvas.addEventListener('pointerdown', event => {
          if (!this.duration) return;
          const rect = canvas.getBoundingClientRect();
          const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / Math.max(1, rect.width)));
          this.position = ratio * this.duration;
          this.render();
          onSeek(this.position);
        });
      }
      this.render();
    }

    clear() {
      this.seq++;
      this.peaks = null;
      this.duration = 0;
      this.position = 0;
      this.canvas.dataset.signalState = 'idle';
      this.render();
    }

    async load(blob) {
      const token = ++this.seq;
      let ctx;
      try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return null;
        ctx = new AudioCtx();
        const audio = await ctx.decodeAudioData(await blob.arrayBuffer());
        if (token !== this.seq) return null;
        const channels = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i));
        const bins = Math.min(480, audio.length);
        this.peaks = Array.from({ length: bins }, (_, i) => {
          const start = Math.floor((i * audio.length) / bins);
          const end = Math.max(start + 1, Math.floor(((i + 1) * audio.length) / bins));
          let min = 0, max = 0;
          for (let s = start; s < end; s++) {
            let v = 0;
            for (const ch of channels) v += ch[s] / channels.length;
            if (v < min) min = v;
            if (v > max) max = v;
          }
          return [min, max];
        });
        this.duration = audio.duration;
        this.position = 0;
        this.canvas.dataset.signalState = 'audio';
        this.render();
        return audio.duration;
      } catch {
        if (token === this.seq) {
          this.peaks = null;
          this.duration = 0;
          this.render();
        }
        return null;
      } finally {
        if (ctx) await ctx.close().catch(() => {});
      }
    }

    seek(seconds) {
      this.position = seconds;
      this.render();
    }

    render(liveSamples = null) {
      const canvas = this.canvas;
      const width = canvas.clientWidth;
      if (!width) return;
      const height = canvas.clientHeight || 86;
      const dpr = window.devicePixelRatio || 1;
      if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
      }
      const style = getComputedStyle(document.documentElement);
      const accent = style.getPropertyValue('--accent').trim() || '#ffffff';
      const muted = style.getPropertyValue('--muted').trim() || '#686870';
      const line = style.getPropertyValue('--line-strong').trim() || 'rgba(255,255,255,0.14)';
      const recording = style.getPropertyValue('--recording').trim() || '#f27480';

      const ctx = canvas.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const top = 8;
      const bottom = height - 22;
      const mid = (top + bottom) / 2;
      const amp = (bottom - top) / 2;

      ctx.strokeStyle = line;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, mid);
      ctx.lineTo(width, mid);
      ctx.stroke();

      for (let i = 0; i < 5; i++) {
        const x = Math.round((i * (width - 1)) / 4) + 0.5;
        ctx.beginPath();
        ctx.moveTo(x, top);
        ctx.lineTo(x, bottom);
        ctx.stroke();
      }

      if (liveSamples) {
        this.canvas.dataset.signalState = 'live';
        const bars = Math.max(1, Math.floor(width / 4));
        ctx.fillStyle = recording;
        for (let i = 0; i < bars; i++) {
          const v = (liveSamples[Math.floor((i * liveSamples.length) / bars)] - 128) / 128;
          const h = Math.max(1.5, Math.abs(v) * amp * 1.4);
          ctx.fillRect(i * 4, mid - h, 2, h * 2);
        }
      } else if (this.peaks) {
        const bars = Math.max(1, Math.floor(width / 4));
        const progressRatio = this.duration > 0 ? this.position / this.duration : 0;
        for (let i = 0; i < bars; i++) {
          const [min, max] = this.peaks[Math.floor((i * this.peaks.length) / bars)];
          const barRatio = i / bars;
          ctx.fillStyle = barRatio <= progressRatio ? accent : muted;
          const yTop = mid - max * amp;
          const barH = Math.max(2, (max - min) * amp);
          ctx.fillRect(i * 4, yTop, 2.2, barH);
        }
        if (this.position > 0 && this.duration) {
          const x = Math.min(width - 1, width * progressRatio);
          ctx.strokeStyle = accent;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(x, top - 2);
          ctx.lineTo(x, bottom + 2);
          ctx.stroke();
        }
      }

      ctx.fillStyle = muted;
      ctx.font = '10.5px "JetBrains Mono", ui-monospace, monospace';
      ctx.textBaseline = 'bottom';
      if (this.duration && !liveSamples) {
        for (let i = 0; i < 5; i++) {
          ctx.textAlign = i === 0 ? 'left' : i === 4 ? 'right' : 'center';
          ctx.fillText(`${((this.duration * i) / 4).toFixed(1)}s`, (i * (width - 1)) / 4, height - 2);
        }
      } else {
        ctx.textAlign = 'left';
        ctx.fillText(liveSamples ? 'Live microphone' : 'Ready · 0.0s', 0, height - 2);
      }
    }
  }

  /* ------------------------------------------------------------------ *
   * 3. Minimal QR Code (Version 2–4 Byte Mode, ECC-L) SVG Generator
   * ------------------------------------------------------------------ */
  const QR = (() => {
    const EXP = new Uint8Array(512);
    const LOG = new Uint8Array(256);
    for (let i = 0, x = 1; i < 255; i++) {
      EXP[i] = x;
      EXP[i + 255] = x;
      LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);
    function rsGen(deg) {
      let poly = [1];
      for (let i = 0; i < deg; i++) {
        const next = new Array(poly.length + 1).fill(0);
        for (let j = 0; j < poly.length; j++) {
          next[j] ^= poly[j];
          next[j + 1] ^= mul(poly[j], EXP[i]);
        }
        poly = next;
      }
      return poly;
    }
    function rsRemainder(data, ecLen) {
      const gen = rsGen(ecLen);
      const out = new Uint8Array(data.length + ecLen);
      out.set(data);
      for (let i = 0; i < data.length; i++) {
        const factor = out[i];
        if (!factor) continue;
        for (let j = 0; j < gen.length; j++) out[i + j] ^= mul(gen[j], factor);
      }
      return out.slice(data.length);
    }

    const SPECS = [
      { v: 1, size: 21, dataBytes: 19, ecBytes: 7, align: [] },
      { v: 2, size: 25, dataBytes: 34, ecBytes: 10, align: [6, 18] },
      { v: 3, size: 29, dataBytes: 55, ecBytes: 15, align: [6, 22] },
      { v: 4, size: 33, dataBytes: 80, ecBytes: 20, align: [6, 26] },
    ];

    function makeMatrix(text) {
      const bytes = Array.from(new TextEncoder().encode(text));
      const spec = SPECS.find(s => bytes.length + 2 <= s.dataBytes) || SPECS[SPECS.length - 1];
      const bits = [];
      const push = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1); };
      push(0b0100, 4); // Byte mode
      push(Math.min(bytes.length, spec.dataBytes - 2), 8);
      for (let i = 0; i < Math.min(bytes.length, spec.dataBytes - 2); i++) push(bytes[i], 8);
      for (let i = 0; i < 4 && bits.length < spec.dataBytes * 8; i++) bits.push(0);
      while (bits.length % 8) bits.push(0);
      const data = [];
      for (let i = 0; i < bits.length; i += 8) {
        let b = 0;
        for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
        data.push(b);
      }
      const pad = [0xec, 0x11];
      let p = 0;
      while (data.length < spec.dataBytes) data.push(pad[p++ % 2]);
      const ec = rsRemainder(data, spec.ecBytes);
      const stream = [...data, ...ec];
      const allBits = [];
      for (const byte of stream) for (let i = 7; i >= 0; i--) allBits.push((byte >> i) & 1);

      const n = spec.size;
      const mat = Array.from({ length: n }, () => new Int8Array(n).fill(-1));
      const reserved = Array.from({ length: n }, () => new Uint8Array(n));
      const setMod = (r, c, v, res = true) => {
        if (r < 0 || c < 0 || r >= n || c >= n) return;
        mat[r][c] = v ? 1 : 0;
        if (res) reserved[r][c] = 1;
      };
      const finder = (r0, c0) => {
        for (let r = -1; r <= 7; r++) {
          for (let c = -1; c <= 7; c++) {
            const inside = r >= 0 && r <= 6 && c >= 0 && c <= 6;
            const dark = inside && (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
            setMod(r0 + r, c0 + c, dark);
          }
        }
      };
      finder(0, 0); finder(0, n - 7); finder(n - 7, 0);
      for (const ar of spec.align) {
        for (const ac of spec.align) {
          if ((ar === 6 && ac === 6) || (ar === 6 && ac === n - 7) || (ar === n - 7 && ac === 6)) continue;
          for (let r = -2; r <= 2; r++) {
            for (let c = -2; c <= 2; c++) {
              setMod(ar + r, ac + c, Math.max(Math.abs(r), Math.abs(c)) !== 1);
            }
          }
        }
      }
      for (let i = 8; i < n - 8; i++) {
        setMod(6, i, i % 2 === 0);
        setMod(i, 6, i % 2 === 0);
      }
      setMod(n - 8, 8, 1);
      // Reserve format areas
      for (let i = 0; i < 9; i++) { reserved[8][i] = 1; reserved[i][8] = 1; }
      for (let i = n - 8; i < n; i++) { reserved[8][i] = 1; reserved[i][8] = 1; }

      // Place data with mask 0 ((r + c) % 2 === 0)
      let bi = 0;
      let up = true;
      for (let col = n - 1; col > 0; col -= 2) {
        if (col === 6) col--;
        for (let step = 0; step < n; step++) {
          const r = up ? n - 1 - step : step;
          for (let dx = 0; dx < 2; dx++) {
            const c = col - dx;
            if (reserved[r][c]) continue;
            const bit = bi < allBits.length ? allBits[bi++] : 0;
            mat[r][c] = bit ^ (((r + c) % 2) === 0 ? 1 : 0);
          }
        }
        up = !up;
      }

      // Format info for ECC-L (01) + Mask 0 (000) -> 0b01000 -> 0x77c4
      const fmt = 0x77c4;
      const fbit = i => (fmt >> i) & 1;
      const coordsA = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
      const coordsB = [[n - 1, 8], [n - 2, 8], [n - 3, 8], [n - 4, 8], [n - 5, 8], [n - 6, 8], [n - 7, 8], [8, n - 8], [8, n - 7], [8, n - 6], [8, n - 5], [8, n - 4], [8, n - 3], [8, n - 2], [8, n - 1]];
      for (let i = 0; i < 15; i++) {
        const v = fbit(14 - i);
        mat[coordsA[i][0]][coordsA[i][1]] = v;
        mat[coordsB[i][0]][coordsB[i][1]] = v;
      }
      return mat;
    }

    function toSvg(text, size = 184) {
      const mat = makeMatrix(text);
      const n = mat.length;
      const cells = [];
      for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; c++) {
          if (mat[r][c] === 1) cells.push(`M${c},${r}h1v1h-1z`);
        }
      }
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-2 -2 ${n + 4} ${n + 4}" width="${size}" height="${size}" shape-rendering="crispEdges"><path d="${cells.join('')}" fill="currentColor"/></svg>`;
    }

    return { toSvg };
  })();

  window.SigooEffects = { DotRipple, WaveformView, QR };
})();
