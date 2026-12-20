/* Sigoo Server visual effects: DotRipple (inspired by Sigoo), interactive WaveformView, and pure-JS QR SVG. */
'use strict';

(() => {
  /* ------------------------------------------------------------------ *
   * 0. DotBackdrop: native-refresh-rate subpixel-smooth dot field
   * ------------------------------------------------------------------ */
  class DotBackdrop {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.tile = document.createElement('canvas');
      this.mode = 'static';
      this.spacing = 24;
      this.speed = 11; // CSS px/sec per axis
      this.width = 0;
      this.height = 0;
      this.dpr = 1;
      this.raf = 0;
      this.start = performance.now();
      this.reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
      window.addEventListener('resize', () => this.rebuild());
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) this._stop();
        else if (this.mode === 'drift' && !this.reduced) this._start();
      });
      this.rebuild();
    }

    setMode(mode) {
      const next = mode || 'static';
      if (next === 'drift' && this.mode === 'drift' && this.raf) return;
      this.mode = next;
      this._stop();
      if (this.mode === 'off') {
        if (this.ctx) this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
        return;
      }
      if (!this.width) this.rebuild();
      if (this.mode === 'drift' && !this.reduced) {
        this.start = performance.now();
        this._start();
      } else {
        this._draw(0, 0);
      }
    }

    rebuild() {
      this.width = window.innerWidth;
      this.height = window.innerHeight;
      this.dpr = Math.min(window.devicePixelRatio || 1, 2);
      this.canvas.width = Math.max(1, Math.round(this.width * this.dpr));
      this.canvas.height = Math.max(1, Math.round(this.height * this.dpr));

      const s = this.spacing;
      const tileW = this.width + s * 2;
      const tileH = this.height + s * 2;
      this.tileW = tileW;
      this.tileH = tileH;
      this.tile.width = Math.max(1, Math.round(tileW * this.dpr));
      this.tile.height = Math.max(1, Math.round(tileH * this.dpr));

      const tctx = this.tile.getContext('2d');
      if (!tctx) return;
      tctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      tctx.clearRect(0, 0, tileW, tileH);

      const dotColor = getComputedStyle(document.documentElement).getPropertyValue('--dot').trim() || 'rgba(255,255,255,0.12)';

      // Band-limited soft dot sprite prevents brightness shimmer at subpixel offsets.
      const sprite = document.createElement('canvas');
      const sr = 3;
      sprite.width = Math.ceil(sr * 2 * this.dpr);
      sprite.height = Math.ceil(sr * 2 * this.dpr);
      const sctx = sprite.getContext('2d');
      sctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      const grad = sctx.createRadialGradient(sr, sr, 0, sr, sr, 1.85);
      grad.addColorStop(0, dotColor);
      grad.addColorStop(0.55, dotColor);
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      sctx.fillStyle = grad;
      sctx.fillRect(0, 0, sr * 2, sr * 2);

      for (let y = s / 2; y < tileH; y += s) {
        for (let x = s / 2; x < tileW; x += s) {
          tctx.drawImage(sprite, x - sr, y - sr, sr * 2, sr * 2);
        }
      }

      if (this.mode === 'off') {
        if (this.ctx) this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
      } else if (this.mode === 'drift' && !this.reduced) {
        if (!this.raf) this._start();
      } else {
        this._draw(0, 0);
      }
    }

    _draw(ox, oy) {
      const ctx = this.ctx;
      if (!ctx || !this.width) return;
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.clearRect(0, 0, this.width, this.height);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(this.tile, -ox, -oy, this.tileW, this.tileH);
    }

    _start() {
      if (this.raf) return;
      const step = now => {
        if (this.mode !== 'drift' || document.hidden) {
          this.raf = 0;
          return;
        }
        const offset = (((now - this.start) / 1000) * this.speed) % this.spacing;
        this._draw(offset, offset);
        this.raf = requestAnimationFrame(step);
      };
      this.raf = requestAnimationFrame(step);
    }

    _stop() {
      if (this.raf) {
        cancelAnimationFrame(this.raf);
        this.raf = 0;
      }
    }
  }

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
      const muted = style.getPropertyValue('--muted').trim() || '#737373';
      const line = style.getPropertyValue('--line-strong').trim() || 'rgba(255,255,255,0.14)';
      const recording = style.getPropertyValue('--recording').trim() || '#f27480';

      const ctx = canvas.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const top = 10;
      const bottom = this.duration && !liveSamples ? height - 22 : height - 10;
      const mid = (top + bottom) / 2;
      const amp = (bottom - top) / 2;

      ctx.strokeStyle = style.getPropertyValue('--line').trim() || 'rgba(255,255,255,0.08)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, mid);
      ctx.lineTo(width, mid);
      ctx.stroke();

      if (liveSamples) {
        this.canvas.dataset.signalState = 'live';
        const bars = Math.max(1, Math.floor(width / 5));
        ctx.fillStyle = recording;
        for (let i = 0; i < bars; i++) {
          const v = (liveSamples[Math.floor((i * liveSamples.length) / bars)] - 128) / 128;
          const h = Math.max(1.5, Math.abs(v) * amp * 1.4);
          ctx.fillRect(i * 5, mid - h, 2.2, h * 2);
        }
      } else if (this.peaks) {
        const bars = Math.max(1, Math.floor(width / 5));
        const progressRatio = this.duration > 0 ? this.position / this.duration : 0;
        for (let i = 0; i < bars; i++) {
          const [min, max] = this.peaks[Math.floor((i * this.peaks.length) / bars)];
          const barRatio = i / bars;
          ctx.fillStyle = barRatio <= progressRatio ? accent : muted;
          const yTop = mid - max * amp;
          const barH = Math.max(2, (max - min) * amp);
          ctx.fillRect(i * 5, yTop, 2.4, barH);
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

      if (this.duration && !liveSamples) {
        ctx.fillStyle = muted;
        ctx.font = '11px "Inter Tight", system-ui, sans-serif';
        ctx.textBaseline = 'bottom';
        for (let i = 0; i < 5; i++) {
          ctx.textAlign = i === 0 ? 'left' : i === 4 ? 'right' : 'center';
          ctx.fillText(`${((this.duration * i) / 4).toFixed(1)}s`, (i * (width - 1)) / 4, height - 2);
        }
      }
    }
  }

  window.SigooEffects = { DotBackdrop, DotRipple, WaveformView };
})();
