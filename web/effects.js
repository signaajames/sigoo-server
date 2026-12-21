/* Sigoo Server visual effects: smooth dot backdrop and interactive waveform view. */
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
      this.speed = 11;
      this.width = 0;
      this.height = 0;
      this.dpr = 1;
      this.raf = 0;
      this.start = performance.now();
      this._motionQuery = matchMedia('(prefers-reduced-motion: reduce)');
      this.reduced = this._motionQuery.matches;
      this._onMotionChange = e => {
        this.reduced = e.matches;
        if (this.reduced) {
          this._stop();
          if (this.mode !== 'off') this._draw(0, 0);
        } else if (this.mode === 'drift' && !document.hidden) {
          this.start = performance.now();
          this._start();
        }
      };
      this._motionQuery.addEventListener('change', this._onMotionChange);
      this._onResize = () => this.rebuild();
      window.addEventListener('resize', this._onResize);
      this._onVisibility = () => {
        if (document.hidden) this._stop();
        else if (this.mode === 'drift' && !this.reduced) this._start();
      };
      document.addEventListener('visibilitychange', this._onVisibility);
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

      const dotColor = getComputedStyle(document.documentElement).getPropertyValue('--dot').trim() || 'rgba(255,255,255,0.1)';
      const cell = document.createElement('canvas');
      cell.width = Math.max(1, Math.round(s * this.dpr));
      cell.height = Math.max(1, Math.round(s * this.dpr));
      const cctx = cell.getContext('2d');
      if (!cctx) return;
      cctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      const grad = cctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, 1.85);
      grad.addColorStop(0, dotColor);
      grad.addColorStop(0.55, dotColor);
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      cctx.fillStyle = grad;
      cctx.fillRect(0, 0, s, s);

      const pattern = tctx.createPattern(cell, 'repeat');
      if (pattern) {
        tctx.save();
        tctx.scale(1 / this.dpr, 1 / this.dpr);
        tctx.fillStyle = pattern;
        tctx.fillRect(0, 0, this.tile.width, this.tile.height);
        tctx.restore();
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
        if (this.mode !== 'drift' || document.hidden || this.reduced) {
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

    destroy() {
      this._stop();
      this._motionQuery.removeEventListener('change', this._onMotionChange);
      window.removeEventListener('resize', this._onResize);
      document.removeEventListener('visibilitychange', this._onVisibility);
    }
  }

  /* ------------------------------------------------------------------ *
   * 1. WaveformView: decoded peaks + live mic + pointer/keyboard seek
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
        canvas.setAttribute('role', 'slider');
        canvas.setAttribute('aria-valuemin', '0');
        canvas.setAttribute('aria-valuemax', '0');
        canvas.setAttribute('aria-valuenow', '0');
        canvas.setAttribute('tabindex', '-1');
        canvas.addEventListener('pointerdown', event => {
          if (event.button !== 0 || !this.duration) return;
          const rect = canvas.getBoundingClientRect();
          const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / Math.max(1, rect.width)));
          this.position = ratio * this.duration;
          this._syncAria();
          this.render();
          onSeek(this.position);
        });
        canvas.addEventListener('keydown', event => {
          if (!this.duration) return;
          const step = event.shiftKey ? 5 : 1;
          let next = null;
          if (event.key === 'ArrowLeft') next = Math.max(0, this.position - step);
          else if (event.key === 'ArrowRight') next = Math.min(this.duration, this.position + step);
          else if (event.key === 'Home') next = 0;
          else if (event.key === 'End') next = this.duration;
          if (next === null) return;
          event.preventDefault();
          this.position = next;
          this._syncAria();
          this.render();
          onSeek(this.position);
        });
      }
      this.render();
    }

    _syncAria() {
      if (!this.onSeek) return;
      this.canvas.setAttribute('aria-valuemax', String(Math.round(this.duration * 10) / 10));
      this.canvas.setAttribute('aria-valuenow', String(Math.round(this.position * 10) / 10));
      this.canvas.setAttribute('tabindex', this.duration > 0 ? '0' : '-1');
      this.canvas.classList.toggle('is-seekable', this.duration > 0);
    }

    clear() {
      this.seq++;
      this.peaks = null;
      this.duration = 0;
      this.position = 0;
      this.canvas.dataset.signalState = 'idle';
      this._syncAria();
      this.render();
    }

    async load(blob) {
      const token = ++this.seq;
      let ctx;
      try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return null;
        const buf = await blob.arrayBuffer();
        if (token !== this.seq) return null;
        ctx = new AudioCtx();
        const audio = await ctx.decodeAudioData(buf);
        if (token !== this.seq) return null;
        if (!audio.length || !audio.duration) {
          this.clear();
          return null;
        }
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
        this._syncAria();
        this.render();
        return audio.duration;
      } catch {
        if (token === this.seq) this.clear();
        return null;
      } finally {
        if (ctx) await ctx.close().catch(() => {});
      }
    }

    seek(seconds) {
      this.position = seconds;
      this._syncAria();
      this.render();
    }

    render(liveSamples = null) {
      const canvas = this.canvas;
      const width = canvas.clientWidth;
      if (!width) return;
      const height = canvas.clientHeight || 86;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const style = getComputedStyle(document.documentElement);
      const accent = style.getPropertyValue('--accent').trim() || '#ffffff';
      const muted = style.getPropertyValue('--muted').trim() || '#8b8b93';
      const recording = style.getPropertyValue('--recording').trim() || '#f27480';

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const top = 10;
      const bottom = this.duration && !liveSamples ? height - 20 : height - 10;
      const mid = (top + bottom) / 2;
      const amp = (bottom - top) / 2;

      ctx.strokeStyle = style.getPropertyValue('--line').trim() || 'rgba(255,255,255,0.08)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, mid);
      ctx.lineTo(width, mid);
      ctx.stroke();

      if (liveSamples && liveSamples.length) {
        this.canvas.dataset.signalState = 'live';
        const bars = Math.max(1, Math.floor(width / 5));
        ctx.fillStyle = recording;
        for (let i = 0; i < bars; i++) {
          const pos = (i / bars) * (liveSamples.length - 1);
          const idx = Math.floor(pos);
          const frac = pos - idx;
          const s0 = (liveSamples[idx] - 128) / 128;
          const s1 = (liveSamples[Math.min(liveSamples.length - 1, idx + 1)] - 128) / 128;
          const v = s0 + (s1 - s0) * frac;
          const h = Math.max(1.5, Math.abs(v) * amp * 1.4);
          ctx.fillRect(i * 5, mid - h, 2, h * 2);
        }
      } else if (this.peaks && this.peaks.length) {
        this.canvas.dataset.signalState = 'audio';
        const bars = Math.max(1, Math.floor(width / 5));
        const progressRatio = this.duration > 0 ? this.position / this.duration : 0;
        for (let i = 0; i < bars; i++) {
          const peak = this.peaks[Math.floor((i * this.peaks.length) / bars)];
          if (!peak) continue;
          const [min, max] = peak;
          const barRatio = i / bars;
          ctx.fillStyle = barRatio <= progressRatio ? accent : muted;
          const yTop = mid - max * amp;
          const barH = Math.max(2, (max - min) * amp);
          ctx.fillRect(i * 5, yTop, 2, barH);
        }
        if (this.duration > 0) {
          const x = Math.min(width - 1, Math.max(0.75, width * progressRatio));
          ctx.strokeStyle = accent;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(x, top - 2);
          ctx.lineTo(x, bottom + 2);
          ctx.stroke();
        }
      } else {
        this.canvas.dataset.signalState = 'idle';
      }

      if (this.duration && !liveSamples) {
        ctx.fillStyle = muted;
        ctx.font = '11px "JetBrains Mono", ui-monospace, monospace';
        ctx.textBaseline = 'bottom';
        for (let i = 0; i < 5; i++) {
          ctx.textAlign = i === 0 ? 'left' : i === 4 ? 'right' : 'center';
          ctx.fillText(`${((this.duration * i) / 4).toFixed(1)}s`, (i * (width - 1)) / 4, height - 1);
        }
      }
    }

    destroy() {
      this.observer.disconnect();
    }
  }

  window.SigooEffects = { DotBackdrop, WaveformView };
})();
