"""NLLB translation: its own FIFO queue, disposable GPU worker process, idle unload, and HTTP routes."""
from collections import deque
from contextlib import contextmanager
from datetime import datetime, timezone
import logging
import threading
import time

from fastapi import HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, field_validator

from model_worker import ProcessModel
import translation

log = logging.getLogger('translation')


class TranslationRequest(BaseModel):
    text: str = Field(min_length=1, max_length=translation.MAX_CHARACTERS)
    source: str = Field('zho_Hans', description='NLLB-200 language code of the input, e.g. zho_Hans, eng_Latn')
    target: str = Field('eng_Latn', description='NLLB-200 language code of the output')
    beams: int = Field(4, ge=1, le=8, description='Beam search width; 1 is fastest (greedy)')

    @field_validator('text')
    @classmethod
    def nonblank(cls, value):
        if not value.strip():
            raise ValueError('Must not be blank')
        return value.strip()

    @field_validator('source', 'target')
    @classmethod
    def known_language(cls, value):
        codes = translation.language_codes()
        if not codes:
            raise ValueError('Translation model files are missing (model-nllb-600m/)')
        for code in codes:
            if value.strip().lower() == code.lower():
                return code
        raise ValueError('Unknown language code; see GET /translate/languages')


class TranslationService:
    def __init__(self, hub, model_loader=None, idle_seconds=1800, queue_capacity=8):
        self.hub = hub
        self.model_loader = model_loader
        self.idle_seconds = idle_seconds
        self.capacity = queue_capacity
        self.condition = threading.Condition()
        self.lock = self.condition  # Used by PATCH /settings, like KaldiService.lock
        self.queue = deque()
        self.history, self.errors = deque(maxlen=20), deque(maxlen=20)
        self.model = None
        self.loading = False
        self.stopped = False
        self.accepted = self.completed = self.failed = 0
        self.last_used = self.started_at = time.monotonic()
        self.monitor = threading.Thread(target=self._idle_monitor, daemon=True, name='translation-idle')
        self.monitor.start()

    def publish(self, message, **data):
        self.hub.publish(message, source='translation', **data)

    def set_idle_seconds(self, seconds):
        with self.condition:
            self.idle_seconds = seconds
            self.condition.notify_all()

    def _unload(self):
        if self.model is not None:
            close = getattr(self.model, 'close', None)
            if close:
                close()
            self.model = None
            self.publish('Translation worker stopped; GPU memory released')

    def _ensure_model(self):
        if self.model is not None:
            return
        with self.condition:
            self.loading = True
        try:
            self.publish('Loading NLLB-200 translation worker')
            if self.model_loader is None:
                model = ProcessModel(translation.load_translator, log_callback=self.publish, name='translation')
            else:
                model = self.model_loader()
            with self.condition:
                self.model = model
            self.publish('Translation worker ready')
        finally:
            with self.condition:
                self.loading = False

    def _idle_monitor(self):
        with self.condition:
            while not self.stopped:
                if self.queue or self.model is None or self.idle_seconds is None:
                    self.condition.wait()
                    continue
                remaining = self.idle_seconds - (time.monotonic() - self.last_used)
                if remaining > 0:
                    self.condition.wait(timeout=remaining)
                else:
                    self._unload()

    @contextmanager
    def turn(self, kind, label, text=None):
        with self.condition:
            if self.stopped:
                raise HTTPException(503, 'Server is shutting down')
            if len(self.queue) >= self.capacity:
                raise HTTPException(503, 'Translation queue full; retry later', headers={'Retry-After': '5'})
            self.accepted += 1
            ticket = dict(id=self.accepted, kind=kind, label=label, text=text,
                          submitted_at=time.monotonic(), started_at=None)
            self.queue.append(ticket)
        success, error = False, None
        try:
            with self.condition:
                self.condition.wait_for(lambda: self.queue[0] is ticket)
                ticket['started_at'] = time.monotonic()
            yield ticket
            success = True
        except Exception as exc:
            error = ticket.get('error') or (exc.detail if isinstance(exc, HTTPException) else f'{type(exc).__name__}: {exc}')
            raise
        finally:
            with self.condition:
                finished = datetime.now(timezone.utc).isoformat()
                elapsed = round(time.monotonic() - ticket['started_at'], 3) if ticket['started_at'] else 0
                self.history.appendleft(dict(id=ticket['id'], kind=kind, label=label,
                                             status='completed' if success else 'failed',
                                             finished_at=finished, elapsed_seconds=elapsed, text=text,
                                             translation=ticket.get('translation')))
                if error:
                    self.errors.appendleft(dict(id=ticket['id'], kind=kind, label=label,
                                                timestamp=finished, message=str(error)[:600]))
                if kind == 'translate':
                    self.completed += int(success)
                    self.failed += int(not success)
                self.queue.remove(ticket)
                self.last_used = time.monotonic()
                self.condition.notify_all()
            self.publish(f'{kind} request {ticket["id"]} {"completed" if success else "failed"} in {elapsed:.2f}s')

    def translate(self, request: TranslationRequest):
        label = f'{request.source} → {request.target}'
        with self.turn('translate', label, request.text) as ticket:
            try:
                self._ensure_model()
                result = self.model.generate(text=request.text, source=request.source,
                                             target=request.target, beams=request.beams)
            except Exception as exc:
                log.exception('Translation failed')
                ticket['error'] = f'{type(exc).__name__}: {exc}'
                with self.condition:
                    self._unload()  # A fresh worker handles the next request.
                raise HTTPException(500, 'Translation failed; see dashboard error log') from None
            ticket['translation'] = result['translation']
        return dict(result, source=request.source, target=request.target, model=translation.REPO_ID)

    def control(self, action):
        with self.turn(action, 'Load model' if action == 'load' else 'Unload model') as ticket:
            try:
                if action == 'load':
                    self._ensure_model()
                else:
                    with self.condition:
                        self._unload()
            except Exception as exc:
                ticket['error'] = f'{type(exc).__name__}: {exc}'
                log.exception('Translation model control failed')
                raise HTTPException(500, 'Model control failed; see dashboard error log') from None
        return {'model_loaded': self.model is not None}

    def health(self):
        with self.condition:
            now = time.monotonic()
            loaded = self.model is not None
            active = self.queue[0] if self.queue and self.queue[0]['started_at'] is not None else None
            state = ('loading' if self.loading else 'unloading' if active and active['kind'] == 'unload'
                     else 'translating' if active and active['kind'] == 'translate'
                     else 'ready' if loaded else 'sleeping')
            idle = (max(0, self.idle_seconds - (now - self.last_used))
                    if loaded and not self.queue and self.idle_seconds is not None else None)
            gpu = self.model.gpu_metrics() if loaded and hasattr(self.model, 'gpu_metrics') else dict(allocated=0, reserved=0)
            requests = [dict(id=item['id'], kind=item['kind'], label=item['label'], position=position,
                             state=state if item is active else 'queued',
                             waiting_seconds=round((item['started_at'] or now) - item['submitted_at'], 1),
                             elapsed_seconds=round(now - item['started_at'], 1) if item['started_at'] is not None else None)
                        for position, item in enumerate(self.queue)]
            return {'status': 'ready' if translation.language_codes() else 'missing_model',
                    'model': translation.REPO_ID, 'model_loaded': loaded, 'model_state': state,
                    'busy': bool(self.queue), 'queued': max(0, len(self.queue) - 1),
                    'queue_capacity': self.capacity - 1,
                    'idle_timeout_seconds': self.idle_seconds,
                    'idle_remaining_seconds': round(idle, 1) if idle is not None else None,
                    'uptime_seconds': round(now - self.started_at, 1),
                    'completed_requests': self.completed, 'failed_requests': self.failed,
                    'requests': requests, 'recent_requests': list(self.history), 'errors': list(self.errors),
                    'gpu_allocated_bytes': gpu['allocated'], 'gpu_reserved_bytes': gpu['reserved']}

    def close(self):
        with self.condition:
            self.stopped = True
            self.condition.notify_all()
        self.monitor.join(timeout=5)
        with self.condition:
            self._unload()


def add_translation_routes(app, root):
    tags = ['Translation']

    @app.get('/translation', include_in_schema=False)
    def translation_dashboard():
        spa = root / 'web/index.html'
        return FileResponse(spa if spa.is_file() else root / 'translation-web/index.html',
                            headers={'Cache-Control': 'no-store'})

    @app.post('/translate', tags=tags)
    def translate(request: TranslationRequest):
        """Translate text with NLLB-200. Defaults to Simplified Chinese → English.

        Input is split into sentences (and lines), translated in batches, and rejoined;
        `segments` pairs each source sentence with its translation."""
        return app.state.translation.translate(request)

    @app.get('/translate/languages', tags=tags)
    def languages():
        """All accepted NLLB-200 language codes; common languages first, with names."""
        return {'languages': translation.languages(), 'default_source': 'zho_Hans', 'default_target': 'eng_Latn',
                'max_characters': translation.MAX_CHARACTERS}

    @app.get('/translate/health', tags=tags)
    def health():
        return app.state.translation.health()

    @app.post('/translate/model/load', tags=tags)
    def load():
        return app.state.translation.control('load')

    @app.post('/translate/model/unload', tags=tags)
    def unload():
        return app.state.translation.control('unload')
