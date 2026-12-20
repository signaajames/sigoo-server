<p align="center">
  <img src="docs/banner.svg" alt="Sigoo Server" width="100%" />
</p>

# Sigoo Server

The local companion server for **[Sigoo](https://github.com/signaajames/sigoo)** — providing fast, private Chinese & English speech synthesis, Mandarin pronunciation analysis & voice search, and offline neural translation on your PC or trusted LAN.

Clone on a fresh Linux distro, run one installer command, click **Download** on the models you want in the web UI, and paste your server URL into Sigoo.

## What it powers in Sigoo

| Sigoo Feature | Endpoint | Local Engine | Size |
| --- | --- | --- | --- |
| **Word & sentence pronunciation** | `POST /tts` | [Kokoro-82M v1.1-zh](https://huggingface.co/hexgrad/Kokoro-82M-v1.1-zh) (24 kHz, 103 voices) | ~385 MB |
| **Speaking practice & voice search** | `POST /kaldi/score` | [DataTang Mandarin TDNN](https://kaldi-asr.org/models/m10) + resident C++ Kaldi worker | ~245 MB + CPU build |
| **Offline fallback translation** | `POST /translate` | [NLLB-200 Distilled 600M](https://huggingface.co/facebook/nllb-200-distilled-600M) (202 languages) | ~2.4 GB |

Every engine runs in its own isolated worker process with an independent queue and configurable **idle auto-unload** timer so GPU VRAM and CPU RAM are released automatically when you stop studying.

---

## Quick Start (Fresh Distro)

```bash
git clone https://github.com/signaajames/sigoo-server.git
cd sigoo-server
./install.sh
```

`install.sh` automatically:
1. Checks system prerequisites (`python3`, `ffmpeg`, `espeak-ng`) and offers the exact package command for **Arch**, **Debian/Ubuntu**, **Fedora**, **openSUSE**, or **macOS/Homebrew**.
2. Detects your accelerator (**NVIDIA CUDA**, **AMD ROCm**, or **CPU**; override with `--cuda`, `--rocm`, or `--cpu`).
3. Creates `.venv` (using `uv` if available, otherwise `venv`) and installs PyTorch + `requirements.txt`.
4. Optionally installs and enables a `systemd` user service (`sigoo-server.service`) on port `1111`.

### Connect to Sigoo

1. Open **`http://localhost:1111`** in your browser.
2. Open the **Models** tab and click **Download** on **Kokoro-82M**, **NLLB-200**, and/or **Kaldi Mandarin**.
3. Copy your **Local** (`http://localhost:1111`) or **LAN** (`http://<your-lan-ip>:1111`) URL from the **Overview** tab (or scan the built-in QR code on another device).
4. In Sigoo, open **Settings → Speech → Server URL**, paste the URL, and you're connected.

---

## CLI Commands

The included `./sigoo-server` script wraps common management tasks:

```bash
./sigoo-server start [--port 1111]      # Run in the foreground
./sigoo-server install-service          # Install & enable systemd user service
./sigoo-server uninstall-service        # Remove systemd user service
./sigoo-server restart                  # Restart background service
./sigoo-server stop                     # Stop background service
./sigoo-server logs                     # Follow live systemd logs
./sigoo-server doctor                   # Check GPU, tools, LAN IPs & models
./sigoo-server download kokoro          # Headless download (kokoro | nllb | kaldi_model | kaldi_engine | all)
```

To allow the background service to start automatically at boot even before logging in:

```bash
loginctl enable-linger "$USER"
```

---

## Web Dashboard

The dashboard is a single-page offline web app served directly by FastAPI (no external CDNs or internet required after models are downloaded):

- **Overview (`/`)** — Copyable Local & LAN URLs, LAN QR code, one-click Sigoo Self-Test, live status & VRAM/RAM cards for all 3 engines, host hardware diagnostics, and ready-to-copy cURL snippets.
- **Models (`/models`)** — One-click Download, Build, Cancel, Verify, and Remove for every model/engine with live progress bars, plus unified Idle Auto-Unload settings (`5m`, `15m`, `30m`, `1h`, `Never`, or custom).
- **Speech (`/kokoro`)** — Searchable voice browser with family filters and favorites (highlighting Sigoo's default `zf_001`), quick Mandarin/mixed test phrases, speed & format controls (`MP3`, `FLAC`, `WAV`), click-to-seek waveform player, and reusable activity history.
- **Pronunciation (`/kaldi`)** — Practice phrases with tone-colored pinyin & reference audio, **Voice Search (Transcribe)** test mode, **Custom Phones** scoring, live microphone waveform (`Space` to record), drag-and-drop audio upload, syllable GOP feedback cards, and downloadable ZIP/matrix inspector.
- **Translate (`/translation`)** — Quick language pairs, 202 NLLB-200 languages, beam quality control, sentence breakdown, and one-click **Speak** handoff to Kokoro.
- **Collapsible Live Logs Dock** — Press `` ` `` or click the bottom bar to inspect real-time SSE logs across Kokoro, Kaldi, Translation, Setup, and Server with search, filtering, and `.log` export.
- **Sigoo Themes** — Switch between Dark, OLED, and Light surfaces, Sigoo Accent presets (Neutral, Ocean, Forest, Plum, Sand), and dotted backdrop motion.

---

## API Reference

Interactive OpenAPI documentation is available at `http://localhost:1111/docs`.

### Speech Synthesis (Kokoro)

```bash
curl --fail-with-body http://localhost:1111/tts \
  -H 'Content-Type: application/json' \
  -d '{"voice":"zf_001","text":"你好，我是 Sigoo。","speed":1.0,"format":"mp3"}' \
  --output speech.mp3
```

| Endpoint | Purpose |
| --- | --- |
| `POST /tts` | Synthesize 24 kHz mono audio (`mp3`, `flac`, `wav`); returns `X-Audio-Duration` header |
| `GET /voices` | List all installed Kokoro voice packs |
| `GET /health` | Kokoro worker state, GPU VRAM, queue, idle countdown, recent activity |
| `POST /model/load` · `POST /model/unload` | Manually load or release the Kokoro GPU worker |

### Pronunciation & Voice Search (Kaldi)

```bash
# Pronunciation scoring
curl --fail-with-body 'http://localhost:1111/kaldi/score?phrase=hello&mode=both' \
  -H 'Content-Type: audio/wav' --data-binary @take.wav

# Voice search transcription (unconstrained Mandarin ASR)
curl --fail-with-body 'http://localhost:1111/kaldi/score?mode=transcribe' \
  -H 'Content-Type: audio/wav' --data-binary @take.wav
```

| Endpoint | Purpose |
| --- | --- |
| `POST /kaldi/score` | Synchronous pronunciation scoring (`mode=score`, `transcribe`, or `both`) |
| `POST /kaldi/jobs` | Asynchronous job creation (returns `202` with job ID and artifact URLs) |
| `GET /kaldi/phrases` | Built-in Mandarin reference phrases and phones |
| `GET /kaldi/health` | CPU worker readiness, PID, RAM, queue, retained jobs |
| `POST /kaldi/worker/unload` | Release the resident CPU model |

> **Note:** Kaldi GOP scores are experimental and not calibrated against human Mandarin ratings; tone labels reflect acoustic posterior preferences rather than pitch contours.

### Translation (NLLB-200)

```bash
curl --fail-with-body http://localhost:1111/translate \
  -H 'Content-Type: application/json' \
  -d '{"text":"这家餐厅的菜很好吃，但是价格有点贵。","source":"zho_Hans","target":"eng_Latn"}'
```

| Endpoint | Purpose |
| --- | --- |
| `POST /translate` | Translate text (default `zho_Hans` → `eng_Latn`, up to 2000 chars) |
| `GET /translate/languages` | All 202 supported NLLB-200 language codes |
| `GET /translate/health` | Translation worker status, VRAM, queue, activity |
| `POST /translate/model/load` · `unload` | Manually load or release the translation GPU worker |

### Setup, Settings & Live Logs

| Endpoint | Purpose |
| --- | --- |
| `GET /api/overview` | Combined snapshot of all engines, settings, hardware, and setup status |
| `GET /setup/status` | System diagnostics, LAN URLs, and component install state |
| `POST /setup/components/{id}/install` | Start async download or build (`kokoro`, `nllb`, `kaldi_model`, `kaldi_engine`) |
| `POST /setup/components/{id}/cancel` | Cancel an active download/build |
| `DELETE /setup/components/{id}` | Remove a managed model/engine from disk |
| `POST /setup/self-test` | Verify readiness of every Sigoo capability |
| `GET /settings` · `PATCH /settings` | Read/update idle unload timeouts (`kokoro_idle_seconds`, `kaldi_idle_seconds`, `translation_idle_seconds`) |
| `GET /events` · `GET /logs` | Real-time SSE log stream and retained event snapshot |

---

## Security Note

Sigoo Server binds to `0.0.0.0:1111` without authentication so Sigoo clients on your trusted home/LAN network can reach it directly. **Do not expose or port-forward port `1111` to the public internet.** To restrict it to the local machine only, pass `--host 127.0.0.1`.

---

## Development & Tests

```bash
.venv/bin/python -m unittest test_server test_kaldi test_settings test_translation test_model_manager
```

Tests stub the ML workers so they run without a GPU or downloaded checkpoints.

---

## License & Attribution

- Sigoo Server code is licensed under the **[MIT License](LICENSE)**.
- Bundled UI fonts (**Inter Tight** and **JetBrains Mono**) are licensed under the **SIL Open Font License 1.1** (see [`web/fonts/LICENSE.txt`](web/fonts/LICENSE.txt)).
- Third-party downloaded models retain their own licenses:
  - **Kokoro-82M v1.1-zh**: Apache 2.0
  - **Kaldi & DataTang Mandarin TDNN**: Apache 2.0
  - **NLLB-200 Distilled 600M**: CC-BY-NC 4.0 (non-commercial use)
