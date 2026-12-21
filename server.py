"""Sigoo Server — local speech, pronunciation analysis, and translation API.

Run with: .venv/bin/python server.py --port 1111
"""
import argparse
from collections import deque
from contextlib import asynccontextmanager, contextmanager
from datetime import datetime, timezone
import io
import ipaddress
import logging
from pathlib import Path
import shutil
import socket
import subprocess
import threading
import time
from typing import Literal

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, field_validator
import numpy as np
import soundfile as sf

import kokoro_tts
from kaldi_service import KaldiService, add_kaldi_routes
from live_events import EventHub, HubLogHandler
from model_manager import ModelManager
from model_worker import ProcessModel
from runtime_settings import RuntimeSettings
from system_info import collect_system_info
import translation
from translation_service import TranslationService, add_translation_routes

ROOT = Path(__file__).resolve().parent
MODEL = kokoro_tts.REPO_ID
log = logging.getLogger('kokoro-server')
VOICES: list[dict] = []


def refresh_voices():
    """Reload installed Kokoro voice packs into VOICES in place."""
    try:
        loaded = kokoro_tts.voice_infos()
    except RuntimeError as exc:
        log.warning('Voice packs unavailable: %s', exc)
        loaded = []
    VOICES[:] = loaded
    return VOICES


refresh_voices()


def kokoro_installed():
    return ((kokoro_tts.MODEL_DIR / kokoro_tts.CHECKPOINT).is_file()
            and (kokoro_tts.MODEL_DIR / 'config.json').is_file()
            and bool(VOICES))


def generate_speech(model, request):
    wave, sr = model.generate(voice=request.voice, text=request.text, speed=request.speed)
    wave = np.asarray(wave, dtype=np.float32)
    valid = (sr > 0 and wave.ndim == 1 and wave.size and np.isfinite(wave).all()
             and np.max(np.abs(wave)) >= .001)
    if not valid:
        # Never return silent or corrupt audio as if it were a recording.
        raise RuntimeError('Model returned silent or invalid audio; try different text')
    return wave, sr


class SpeechRequest(BaseModel):
    voice: str
    text: str = Field(min_length=1, max_length=500)
    speed: float = Field(1.0, ge=.5, le=2.0, description='Playback rate multiplier')
    format: Literal['mp3', 'flac', 'wav'] = 'mp3'
    # Kokoro has no style prompting and detects Chinese/English itself. These
    # stay accepted (and ignored) so older Qwen-era clients keep working.
    instructions: str | None = Field(None, max_length=2000, description='Ignored; Kokoro has no style control.')
    language: str | None = Field(None, max_length=40, description='Ignored; language is detected from the text.')

    @field_validator('text')
    @classmethod
    def nonblank(cls, value):
        value = value.strip()
        if not value:
            raise ValueError('Must not be blank')
        if not any(char.isalnum() for char in value):
            raise ValueError('Must contain letters, numbers, or Chinese characters')
        return value

    @field_validator('voice')
    @classmethod
    def known_voice(cls, value):
        if not VOICES:
            refresh_voices()
        if not VOICES:
            raise ValueError('Kokoro voice packs are not downloaded yet; install Kokoro in Models.')
        for voice in VOICES:
            if value.strip().lower() == voice['id'].lower():
                return voice['id']
        raise ValueError(f'Choose one of: {", ".join(voice["id"] for voice in VOICES)}')


def load_model():
    if not (kokoro_tts.MODEL_DIR / kokoro_tts.CHECKPOINT).exists():
        raise RuntimeError('Missing local checkpoint: model-kokoro-zh/; download Kokoro in Models.')
    return kokoro_tts.KokoroSpeech()


def encode_audio(wave, sample_rate, format):
    buffer = io.BytesIO()
    sf.write(buffer, wave, sample_rate, format='FLAC' if format == 'flac' else 'WAV', subtype='PCM_16')
    if format != 'mp3':
        return buffer.getvalue()
    if not shutil.which('ffmpeg'):
        raise RuntimeError('ffmpeg is required for MP3 output')
    return subprocess.run(
        ['ffmpeg', '-hide_banner', '-loglevel', 'error', '-i', 'pipe:0',
         '-codec:a', 'libmp3lame', '-b:a', '96k', '-f', 'mp3', 'pipe:1'],
        input=buffer.getvalue(), capture_output=True, check=True, timeout=60,
    ).stdout


def client_server_url(request):
    host = request.url.hostname
    try:
        local_only = ipaddress.ip_address(host).is_loopback or ipaddress.ip_address(host).is_unspecified
    except ValueError:
        local_only = host.lower() == 'localhost'
    if not local_only:
        return str(request.base_url).rstrip('/')
    # UDP connect asks the OS for its default-route source IP; no packets are sent.
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
            probe.connect(('192.0.2.1', 9))
            host = probe.getsockname()[0]
        address = ipaddress.ip_address(host)
        if address.is_loopback or address.is_unspecified:
            return None
    except OSError:
        return None
    port = request.url.port
    return f'{request.url.scheme}://{host}' + (f':{port}' if port else '')


class SettingsUpdate(BaseModel):
    model_config = {'extra': 'forbid'}
    kokoro_idle_seconds: float | None = Field(None, ge=1, le=604800, strict=True)
    kaldi_idle_seconds: float | None = Field(None, ge=1, le=604800, strict=True)
    translation_idle_seconds: float | None = Field(None, ge=1, le=604800, strict=True)


def create_app(model_loader=ProcessModel, idle_timeout=30 * 60, kaldi_factory=KaldiService, settings_path=None,
               translation_factory=TranslationService, setup_factory=None):
    if idle_timeout <= 0:
        raise ValueError('idle_timeout must be positive')
    queue_condition = threading.Condition()
    queue = deque()
    history, errors = deque(maxlen=20), deque(maxlen=20)
    queue_capacity = 5
    stopped = False
    last_used = started_at = time.monotonic()
    completed = failed = accepted = 0
    loading = False
    events = EventHub()
    settings = RuntimeSettings(settings_path, kokoro_idle_seconds=idle_timeout)
    idle_timeout = settings.snapshot()['kokoro_idle_seconds']

    def unload_model(app):
        model = app.state.model
        if model is not None:
            close = getattr(model, 'close', None)
            if close is not None:
                close()
        app.state.model = None
        log.info('Model process stopped; GPU memory released')

    def ensure_model(app):
        nonlocal loading
        if app.state.model is None:
            with queue_condition:
                loading = True
            try:
                log.info('Loading Kokoro model worker')
                loaded_model = (model_loader(log_callback=lambda message: events.publish(message, source='kokoro'))
                                if model_loader is ProcessModel else model_loader())
                with queue_condition:
                    app.state.model = loaded_model
                log.info('Kokoro worker ready')
            finally:
                with queue_condition:
                    loading = False

    @contextmanager
    def turn(label, kind='speech', text=None):
        nonlocal accepted, completed, failed, last_used, loading
        with queue_condition:
            if len(queue) >= queue_capacity:
                raise HTTPException(503, 'Speech queue full; retry later', headers={'Retry-After': '10'})
            accepted += 1
            ticket = dict(id=accepted, voice=label, kind=kind,
                          submitted_at=time.monotonic(), started_at=None, text=text)
            queue.append(ticket)
            log.info('Queued %s request %s: %s', kind, accepted, label)
        success, error = False, None
        try:
            with queue_condition:
                queue_condition.wait_for(lambda: queue[0] is ticket)
                ticket['started_at'] = time.monotonic()
            log.info('Starting %s request %s: %s', kind, ticket['id'], label)
            yield ticket
            success = True
        except Exception as exc:
            error = f'{type(exc).__name__}: {exc}'[:600]
            raise
        finally:
            with queue_condition:
                finished = datetime.now(timezone.utc).isoformat()
                elapsed = round(time.monotonic() - ticket['started_at'], 2) if ticket['started_at'] else 0
                entry = dict(id=ticket['id'], voice=label, kind=kind,
                             status='completed' if success else 'failed', finished_at=finished,
                             elapsed_seconds=elapsed, audio_seconds=ticket.get('audio_seconds'),
                             text=ticket['text'])
                history.appendleft(entry)
                if error:
                    errors.appendleft(dict(id=ticket['id'], voice=label, kind=kind,
                                           timestamp=finished, message=error))
                if kind == 'speech':
                    completed += int(success)
                    failed += int(not success)
                loading = False
                queue.remove(ticket)
                last_used = time.monotonic()
                queue_condition.notify_all()
            log.info('%s request %s %s in %.2fs', kind, ticket['id'], entry['status'], elapsed)

    def idle_monitor(app):
        with queue_condition:
            while not stopped:
                if queue or app.state.model is None or idle_timeout is None:
                    queue_condition.wait()
                    continue
                remaining = idle_timeout - (time.monotonic() - last_used)
                if remaining > 0:
                    queue_condition.wait(timeout=remaining)
                else:
                    unload_model(app)

    @asynccontextmanager
    async def lifespan(app):
        nonlocal stopped
        app.state.model = None
        app.state.events = events
        handler = HubLogHandler(events)
        loggers = [logging.getLogger(name) for name in ('kokoro-server', 'model_worker', 'translation', 'uvicorn.error')]
        previous_levels = [logger.level for logger in loggers]
        for logger in loggers:
            logger.addHandler(handler)
            logger.setLevel(logging.INFO)
        app.state.kaldi = kaldi_factory(events)
        app.state.kaldi.idle_seconds = settings.snapshot()['kaldi_idle_seconds']
        app.state.translation = translation_factory(events, idle_seconds=settings.snapshot()['translation_idle_seconds'])

        def on_component_change(component_id):
            if component_id == 'kokoro':
                refresh_voices()
            elif component_id in ('kaldi_model', 'kaldi_engine'):
                reset = getattr(app.state.kaldi.engine, 'reset_symbols', None)
                if reset:
                    reset()

        def before_component_remove(component_id):
            if component_id == 'kokoro':
                with queue_condition:
                    if queue:
                        raise RuntimeError('Wait for active Kokoro speech requests before removing the model')
                    unload_model(app)
            elif component_id == 'nllb':
                with app.state.translation.condition:
                    if app.state.translation.queue:
                        raise RuntimeError('Wait for active translation requests before removing the model')
                    app.state.translation._unload()
            elif component_id in ('kaldi_model', 'kaldi_engine'):
                app.state.kaldi.unload()

        if setup_factory is not None:
            app.state.setup = setup_factory(events, ROOT, on_component_change, before_component_remove)
        else:
            app.state.setup = ModelManager(
                events, ROOT,
                on_change=on_component_change,
                before_remove=before_component_remove,
            )

        events.publish('Sigoo Server ready. Kokoro, Kaldi, and translation use independent queues and workers.')
        stopped = False
        monitor = threading.Thread(target=idle_monitor, args=(app,), daemon=True,
                                   name='model-idle-monitor')
        monitor.start()
        try:
            yield
        finally:
            events.close()
            with queue_condition:
                stopped = True
                queue_condition.notify_all()
            monitor.join()
            app.state.setup.close()
            unload_model(app)
            app.state.kaldi.close()
            app.state.translation.close()
            events.publish('Sigoo Server shutting down.')
            for logger, level in zip(loggers, previous_levels):
                logger.removeHandler(handler)
                logger.setLevel(level)

    app = FastAPI(
        title='Sigoo Server',
        lifespan=lifespan,
        description='Local speech synthesis (Kokoro), Mandarin pronunciation analysis (Kaldi), and offline translation (NLLB-200) for Sigoo.',
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=['*'],
        allow_methods=['*'],
        allow_headers=['*'],
        expose_headers=['X-Audio-Duration'],
    )
    app.state.events = events
    add_kaldi_routes(app)
    add_translation_routes(app, ROOT)

    if (ROOT / 'web').is_dir():
        app.mount('/web', StaticFiles(directory=ROOT / 'web'), name='web-assets')
    if (ROOT / 'web/audio').is_dir():
        app.mount('/kaldi/assets/audio', StaticFiles(directory=ROOT / 'web/audio'), name='kaldi-reference-audio')
    if (ROOT / 'translation-web').is_dir():
        app.mount('/translation/assets', StaticFiles(directory=ROOT / 'translation-web'), name='translation-assets')
    if (ROOT / 'kaldi-web').is_dir():
        app.mount('/kaldi/assets', StaticFiles(directory=ROOT / 'kaldi-web'), name='kaldi-assets')
    if (ROOT / 'shared-web').is_dir():
        app.mount('/shared', StaticFiles(directory=ROOT / 'shared-web'), name='shared-assets')

    def serve_spa():
        spa = ROOT / 'web/index.html'
        fallback = ROOT / 'dashboard.html'
        return FileResponse(spa if spa.is_file() else fallback, headers={'Cache-Control': 'no-store'})

    def build_kokoro_health(request: Request):
        server_url = client_server_url(request)
        with queue_condition:
            now = time.monotonic()
            loaded = app.state.model is not None
            active = queue[0] if queue and queue[0]['started_at'] is not None else None
            state = ('loading' if loading else 'unloading' if active and active['kind'] == 'unload'
                     else 'generating' if active and active['kind'] == 'speech'
                     else 'ready' if loaded else 'sleeping')
            idle_remaining = max(0, idle_timeout - (now - last_used)) if loaded and not queue and idle_timeout is not None else None
            requests = [dict(id=item['id'], voice=item['voice'], kind=item['kind'], position=position,
                             state=state if item is active else 'queued',
                             waiting_seconds=round((item['started_at'] or now) - item['submitted_at'], 1),
                             elapsed_seconds=round(now - item['started_at'], 1) if item['started_at'] is not None else None)
                        for position, item in enumerate(queue)]
            gpu = app.state.model.gpu_metrics() if loaded and hasattr(app.state.model, 'gpu_metrics') else dict(allocated=0, reserved=0)
            installed = kokoro_installed()
            return {'status': 'ready', 'model': MODEL, 'installed': installed, 'busy': bool(queue),
                    'client_server_url': server_url,
                    'queued': max(0, len(queue) - 1), 'queue_capacity': queue_capacity - 1,
                    'model_loaded': loaded, 'model_state': state,
                    'idle_timeout_seconds': idle_timeout,
                    'idle_remaining_seconds': round(idle_remaining, 1) if idle_remaining is not None else None,
                    'uptime_seconds': round(now - started_at, 1),
                    'completed_requests': completed, 'failed_requests': failed,
                    'requests': requests, 'recent_requests': list(history), 'errors': list(errors),
                    'gpu_allocated_bytes': gpu['allocated'], 'gpu_reserved_bytes': gpu['reserved']}

    @app.get('/settings', tags=['Settings'])
    def get_settings():
        return settings.snapshot()

    @app.patch('/settings', tags=['Settings'])
    def set_settings(change: SettingsUpdate):
        nonlocal idle_timeout
        changes = change.model_dump(exclude_unset=True)
        try:
            with settings.lock:
                updated = settings.update(changes)
                with queue_condition:
                    idle_timeout = updated['kokoro_idle_seconds']
                    queue_condition.notify_all()
                with app.state.kaldi.lock:
                    app.state.kaldi.idle_seconds = updated['kaldi_idle_seconds']
                app.state.translation.set_idle_seconds(updated['translation_idle_seconds'])
        except OSError:
            log.exception('Unable to save settings')
            raise HTTPException(500, 'Could not save settings') from None
        events.publish('Idle settings updated.', settings=updated)
        return updated

    @app.get('/setup/status', tags=['Setup'])
    def setup_status(request: Request):
        components = app.state.setup.components()
        by_id = {c['id']: c for c in components}
        sys_info = collect_system_info(ROOT, request.url)
        client_url = client_server_url(request)
        if client_url and not sys_info['network']['primary_lan_url']:
            sys_info['network']['primary_lan_url'] = client_url
        capabilities = {
            'pronunciation': bool(by_id['kokoro']['installed']),
            'speaking': bool(by_id['kaldi_model']['installed'] and by_id['kaldi_engine']['installed'] and sys_info['tools']['ffmpeg']),
            'translation': bool(by_id['nllb']['installed']),
        }
        return {
            'system': sys_info,
            'components': components,
            'capabilities': capabilities,
            'client_server_url': client_url,
        }

    @app.post('/setup/components/{component_id}/verify', tags=['Setup'])
    def verify_component(component_id: str):
        try:
            return app.state.setup.verify_component(component_id)
        except KeyError:
            raise HTTPException(404, f'Unknown component: {component_id}') from None

    @app.post('/setup/components/{component_id}/install', status_code=202, tags=['Setup'])
    def install_component(component_id: str):
        try:
            task = app.state.setup.start_install(component_id)
        except KeyError:
            raise HTTPException(404, f'Unknown component: {component_id}') from None
        except RuntimeError as exc:
            raise HTTPException(409, str(exc)) from None
        return {'id': component_id, 'task': task}

    @app.post('/setup/components/{component_id}/cancel', tags=['Setup'])
    def cancel_component_install(component_id: str):
        if app.state.setup.get_component(component_id) is None:
            raise HTTPException(404, f'Unknown component: {component_id}')
        cancelled = app.state.setup.cancel_install(component_id)
        return {'id': component_id, 'cancelled': cancelled}

    @app.delete('/setup/components/{component_id}', tags=['Setup'])
    def remove_component(component_id: str):
        try:
            updated = app.state.setup.remove_component(component_id)
        except KeyError:
            raise HTTPException(404, f'Unknown component: {component_id}') from None
        except HTTPException:
            raise
        except RuntimeError as exc:
            raise HTTPException(409, str(exc)) from None
        return updated

    @app.post('/setup/self-test', tags=['Setup'])
    def self_test(request: Request):
        status = setup_status(request)
        by_id = {c['id']: c for c in status['components']}
        tools = status['system']['tools']
        checks = [
            {
                'id': 'server',
                'label': 'Server reachable',
                'ok': True,
                'detail': status['client_server_url'] or status['system']['network']['local_url'],
            },
            {
                'id': 'ffmpeg',
                'label': 'Audio encoder (FFmpeg)',
                'ok': bool(tools['ffmpeg']),
                'detail': 'Installed' if tools['ffmpeg'] else 'Missing — needed for MP3 output and audio uploads',
            },
            {
                'id': 'tts',
                'label': 'Speech synthesis',
                'ok': bool(by_id['kokoro']['installed'] and VOICES),
                'detail': (
                    f"{len(VOICES)} voices ready (FLAC/WAV only — install FFmpeg for MP3)" if (by_id['kokoro']['installed'] and VOICES and not tools['ffmpeg'])
                    else f"{len(VOICES)} voices ready" if (by_id['kokoro']['installed'] and VOICES)
                    else 'Download Kokoro-82M in Models'
                ),
            },
            {
                'id': 'kaldi',
                'label': 'Pronunciation & voice search',
                'ok': bool(app.state.kaldi.engine.ready() and tools['ffmpeg']),
                'detail': (
                    'Needs FFmpeg' if (app.state.kaldi.engine.ready() and not tools['ffmpeg'])
                    else 'Ready' if app.state.kaldi.engine.ready()
                    else 'Finish Kaldi setup in Models'
                ),
            },
            {
                'id': 'translation',
                'label': 'Offline translation',
                'ok': bool(by_id['nllb']['installed']),
                'detail': f"{len(translation.language_codes())} languages ready" if by_id['nllb']['installed'] else 'Download NLLB-200 in Models',
            },
        ]
        return {'ok': all(c['ok'] for c in checks[:3]), 'all_ready': all(c['ok'] for c in checks), 'checks': checks}

    @app.get('/api/overview', tags=['Setup'])
    def overview(request: Request):
        setup = setup_status(request)
        return {
            'kokoro': build_kokoro_health(request),
            'kaldi': app.state.kaldi.status(),
            'translation': app.state.translation.health(),
            'settings': settings.snapshot(),
            'setup': setup,
        }

    @app.get('/kaldi', include_in_schema=False)
    @app.get('/kaldi/dashboard', include_in_schema=False)
    def kaldi_dashboard():
        return serve_spa()

    @app.get('/events', tags=['Live logs'])
    async def live_events(request: Request, after: int = 0, source: str | None = None, job_id: str | None = None):
        """Real-time server/Kokoro/Kaldi/translation/setup logs and job progress; replays retained events on reconnect."""
        try:
            raw_cursor = request.headers.get('last-event-id')
            cursor = int(raw_cursor) if raw_cursor is not None and raw_cursor.strip() != '' else after
        except (TypeError, ValueError):
            raise HTTPException(422, 'Invalid event cursor') from None
        if source not in (None, 'kaldi', 'kokoro', 'translation', 'setup', 'server') or cursor < 0:
            raise HTTPException(422, 'Invalid source or cursor')
        return StreamingResponse(events.stream(cursor, source, job_id), media_type='text/event-stream',
                                 headers={'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no'})

    @app.get('/logs', tags=['Live logs'])
    def logs(after: int = 0):
        return {'events': events.snapshot(after)}

    @app.get('/', include_in_schema=False)
    @app.get('/dashboard', include_in_schema=False)
    @app.get('/speech', include_in_schema=False)
    @app.get('/kokoro', include_in_schema=False)
    @app.get('/models', include_in_schema=False)
    @app.get('/setup', include_in_schema=False)
    @app.get('/connect', include_in_schema=False)
    def dashboard():
        return serve_spa()

    @app.get('/health')
    def health(request: Request):
        return build_kokoro_health(request)

    @app.get('/voices')
    def voices():
        if not VOICES:
            refresh_voices()
        return {'voices': VOICES, 'formats': ['mp3', 'flac', 'wav'],
                'sample_rate': kokoro_tts.SAMPLE_RATE}

    def model_command(action):
        try:
            with turn('Load model' if action == 'load' else 'Unload model', action):
                if action == 'load':
                    ensure_model(app)
                else:
                    unload_model(app)
            return {'model_loaded': app.state.model is not None}
        except HTTPException:
            raise
        except Exception:
            log.exception('Model control failed')
            raise HTTPException(500, 'Model control failed; see dashboard error log') from None

    @app.post('/model/load')
    def load():
        return model_command('load')

    @app.post('/model/unload')
    def unload():
        return model_command('unload')

    @app.post('/tts', responses={200: {'content': {'audio/mpeg': {}, 'audio/flac': {}, 'audio/wav': {}}}})
    def speech(request: SpeechRequest):
        if request.format == 'mp3' and not shutil.which('ffmpeg'):
            raise HTTPException(503, 'FFmpeg is required for MP3 output; use format wav or flac, or install FFmpeg.')
        try:
            with turn(request.voice, text=request.text) as ticket:
                try:
                    ensure_model(app)
                    wave, sr = generate_speech(app.state.model, request)
                    data = encode_audio(wave, sr, request.format)
                    ticket['audio_seconds'] = round(len(wave) / sr, 3)
                except Exception:
                    with queue_condition:
                        unload_model(app)
                    raise
            return Response(data, media_type={'mp3': 'audio/mpeg', 'flac': 'audio/flac', 'wav': 'audio/wav'}[request.format],
                            headers={'Content-Disposition': f'attachment; filename="speech.{request.format}"',
                                     'Cache-Control': 'no-store', 'X-Audio-Duration': f'{len(wave)/sr:.3f}'})
        except HTTPException:
            raise
        except Exception:
            log.exception('Speech generation failed')
            raise HTTPException(500, 'Speech generation failed; see dashboard error log') from None

    return app


def main():
    import uvicorn
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--host', default='0.0.0.0')
    parser.add_argument('--port', type=int, default=1111, help='First port to try; tries the next 99 if occupied')
    parser.add_argument('--settings', type=Path, default=ROOT / 'settings.json', help='Persistent runtime settings file')
    args = parser.parse_args()
    # Keep the socket reserved while loading the model, avoiding a port-selection race.
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    for port in range(args.port, min(args.port + 100, 65536)):
        try:
            sock.bind((args.host, port))
            break
        except OSError as exc:
            if exc.errno != 98:  # EADDRINUSE
                raise
    else:
        raise SystemExit('No available port in requested range')
    sock.listen(128)
    print(f'Sigoo Server: http://localhost:{port}  (API docs: http://localhost:{port}/docs)', flush=True)
    app = create_app(settings_path=args.settings)

    class SpeechServer(uvicorn.Server):
        def handle_exit(self, sig, frame):
            # SSE connections must finish before uvicorn waits for requests to drain.
            app.state.events.close()
            super().handle_exit(sig, frame)

    server = SpeechServer(uvicorn.Config(app, host=args.host, port=port, workers=1))
    server.run(sockets=[sock])


if __name__ == '__main__':
    main()
