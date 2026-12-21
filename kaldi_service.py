"""Independent bounded Kaldi job queue, artifact retention, and HTTP endpoints."""
import asyncio
from dataclasses import dataclass, field
from datetime import datetime, timezone
import json
from pathlib import Path
import queue
import shutil
import tempfile
import threading
import time
import uuid
import zipfile

from fastapi import HTTPException, Query, Request
from fastapi.responses import FileResponse
from starlette.background import BackgroundTask

from kaldi_assessment import InputError, PHRASES, PHRASE_BY_ID
from kaldi_engine import Cancelled, KaldiEngine, ROOT, matrix_data

MAX_UPLOAD = 12 * 1024 * 1024
TERMINAL = {'completed', 'failed', 'cancelled'}


def _to_pinyin(text: str) -> str:
    try:
        from pypinyin import Style, pinyin
    except ImportError:
        return ''
    syllables = [item[0] for item in pinyin(text, style=Style.TONE, errors='ignore') if item and item[0].strip()]
    return ' '.join(syllables)


@dataclass
class Job:
    id: str
    folder: Path
    mode: str
    reference: dict | None
    status: str = 'queued'
    stage: str = 'queued'
    submitted: float = field(default_factory=time.monotonic)
    created_at: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
    started: float | None = None
    finished: float | None = None
    result: dict | None = None
    error: str | None = None
    error_status: int = 422
    cancel: threading.Event = field(default_factory=threading.Event)
    done: threading.Event = field(default_factory=threading.Event)
    leases: int = 0
    delete_requested: bool = False
    archive_lock: threading.Lock = field(default_factory=threading.Lock)


class KaldiService:
    def __init__(self, hub, engine_factory=KaldiEngine, retention_seconds=1800, max_finished=12,
                 max_bytes=256 * 1024 * 1024, idle_seconds=300):
        self.hub = hub
        self.engine = engine_factory(lambda message: hub.publish(message, source='kaldi'))
        self.retention_seconds, self.max_finished = retention_seconds, max_finished
        self.max_bytes, self.idle_seconds = max_bytes, idle_seconds
        self.lock = threading.RLock()
        self.jobs = {}
        self.queue = queue.Queue()
        self.storage = Path(tempfile.mkdtemp(prefix='sigoo-kaldi-'))
        self.stop = threading.Event()
        self.active = None
        self.last_used = time.monotonic()
        self.completed = self.failed = 0
        self.thread = threading.Thread(target=self.run, daemon=True, name='kaldi-jobs')
        self.thread.start()

    def submit(self, body, mode, reference):
        if not self.engine.ready():
            raise HTTPException(503, 'Kaldi is not built or model files are missing. Run build_kaldi_native.py.')
        with self.lock:
            if self.stop.is_set():
                raise HTTPException(503, 'Server is shutting down')
            if sum(job.status == 'queued' for job in self.jobs.values()) >= 4:
                raise HTTPException(503, 'Kaldi queue full; retry later', headers={'Retry-After': '5'})
            self.prune()
            key = uuid.uuid4().hex
            folder = self.storage / key
            folder.mkdir()
            (folder / 'input.audio').write_bytes(body)
            job = Job(key, folder, mode, reference)
            self.jobs[key] = job
            self.queue.put_nowait(job)
            self.hub.publish(f'Queued {mode} analysis.', source='kaldi', kind='job', job_id=key, status='queued')
            return job

    def get(self, key):
        with self.lock:
            self.prune()
            job = self.jobs.get(key)
            if not job or job.delete_requested:
                raise HTTPException(404, 'Kaldi job not found or artifacts expired')
            return job

    def snapshot(self, job):
        with self.lock:
            waiting = [j.id for j in self.jobs.values() if j.status == 'queued']
            tx = (job.result or {}).get('transcription') if isinstance(job.result, dict) else None
            return dict(id=job.id, status=job.status, stage=job.stage, mode=job.mode,
                        phrase_id=job.reference['id'] if job.reference else None,
                        expected_text=job.reference['chinese'] if job.reference else None,
                        transcript_text=tx.get('text') if isinstance(tx, dict) else None,
                        transcript_pinyin=tx.get('pinyin') if isinstance(tx, dict) else None,
                        created_at=job.created_at,
                        queue_position=waiting.index(job.id) + 1 if job.id in waiting else 0,
                        elapsed_seconds=round((job.finished or time.monotonic()) - (job.started or job.submitted), 3),
                        queue_seconds=round((job.started or time.monotonic()) - job.submitted, 3),
                        error=job.error, result_url=f'/kaldi/jobs/{job.id}/result',
                        artifacts_url=f'/kaldi/jobs/{job.id}/artifacts',
                        archive_url=f'/kaldi/jobs/{job.id}/archive',
                        retention_seconds=self.retention_seconds)

    def prune(self):
        # Called under the lock; active jobs and in-flight downloads are never removed.
        now = time.monotonic()
        finished = sorted((j for j in self.jobs.values() if j.status in TERMINAL), key=lambda j: j.finished or 0)
        sizes = {}
        for j in finished:
            try:
                sizes[j.id] = sum(p.stat().st_size for p in j.folder.iterdir() if p.is_file())
            except OSError:
                sizes[j.id] = 0
        total = sum(sizes.values())
        count = len(finished)
        for job in finished:
            expired = now - (job.finished or now) >= self.retention_seconds
            if job.delete_requested or expired or count > self.max_finished or total > self.max_bytes:
                job.delete_requested = True
                total -= sizes[job.id]
                count -= 1
                if not job.leases:
                    shutil.rmtree(job.folder, ignore_errors=True)
                    self.jobs.pop(job.id, None)

    def run(self):
        try:
            while not self.stop.is_set():
                try:
                    job = self.queue.get(timeout=1)
                except queue.Empty:
                    with self.lock:
                        self.prune()
                        timeout = self.idle_seconds
                        waiting = any(j.status == 'queued' for j in self.jobs.values())
                        if not waiting and self.engine.native.process is not None and timeout is not None and time.monotonic() - self.last_used > timeout:
                            self.engine.close()
                            self.hub.publish('Idle Kaldi worker stopped; CPU memory released.', source='kaldi')
                    continue
                if job.cancel.is_set():
                    self.queue.task_done()
                    continue
                with self.lock:
                    self.active = job
                    job.status, job.stage, job.started = 'running', 'starting', time.monotonic()
                def progress(message, stage=None):
                    if stage:
                        with self.lock:
                            job.stage = stage
                    self.hub.publish(message, source='kaldi', job_id=job.id,
                                     kind='job' if stage else 'log', status='running', stage=job.stage)
                progress('Analysis started.', stage='starting')
                try:
                    result = self.engine.execute(job, progress)
                    if job.cancel.is_set():
                        raise Cancelled('Analysis cancelled')
                    if isinstance(result.get('transcription'), dict) and result['transcription'].get('text'):
                        tx_text = result['transcription']['text'].strip()
                        if tx_text and not result['transcription'].get('pinyin'):
                            tx_pinyin = _to_pinyin(tx_text)
                            if tx_pinyin:
                                result['transcription']['pinyin'] = tx_pinyin
                    result.update(schema_version=1, job_id=job.id, created_at=job.created_at,
                                  queue_seconds=round(job.started - job.submitted, 4),
                                  retention_seconds=self.retention_seconds,
                                  artifact_policy='Temporary: expires after retention, oldest-first storage cap, explicit delete, or server restart.')
                    (job.folder / 'report.json').write_text(json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False))
                    with self.lock:
                        job.result, job.status, job.stage = result, 'completed', 'completed'
                        self.completed += 1
                except Cancelled as error:
                    with self.lock:
                        job.status, job.stage, job.error = 'cancelled', 'cancelled', str(error)
                except Exception as error:
                    err_msg = str(error)[:1200]
                    with self.lock:
                        job.error = err_msg
                        job.error_status = 422 if isinstance(error, InputError) else 500
                        job.status = job.stage = 'failed'
                        self.failed += 1
                    self.hub.publish(err_msg, source='kaldi', level='ERROR', job_id=job.id)
                finally:
                    with self.lock:
                        job.finished = self.last_used = time.monotonic()
                        self.active = None
                        job.done.set()
                        self.hub.publish(f'Analysis {job.status}.', source='kaldi', kind='job', job_id=job.id,
                                         status=job.status, stage=job.stage)
                    self.queue.task_done()
        finally:
            self.engine.close()

    def status(self):
        with self.lock:
            self.prune()
            process = self.engine.native.process
            resident = 0
            if process and process.poll() is None:
                try:
                    resident = int(Path(f'/proc/{process.pid}/statm').read_text().split()[1]) * 4096
                except (FileNotFoundError, ValueError, IndexError):
                    pass
            return dict(ready=self.engine.ready(), worker_loaded=process is not None and process.poll() is None,
                        worker_pid=process.pid if process and process.poll() is None else None,
                        model_loads=self.engine.native.loads, idle_timeout_seconds=self.idle_seconds,
                        worker_resident_bytes=resident,
                        idle_remaining_seconds=max(0, round(self.idle_seconds - (time.monotonic() - self.last_used), 1))
                            if process and process.poll() is None and not self.active and self.idle_seconds is not None else None,
                        busy=self.active is not None, queue_capacity=4,
                        queued=sum(j.status == 'queued' for j in self.jobs.values()),
                        completed=self.completed, failed=self.failed,
                        requests=[self.snapshot(j) for j in reversed(list(self.jobs.values())) if not j.delete_requested],
                        retention_seconds=self.retention_seconds, max_retained_jobs=self.max_finished,
                        max_retained_bytes=self.max_bytes, independent_of_kokoro=True)

    def cancel_or_delete(self, job):
        with self.lock:
            job.cancel.set()
            if job.status == 'queued':
                job.status = job.stage = 'cancelled'
                job.finished = time.monotonic()
                job.done.set()
            elif job.status in TERMINAL:
                job.delete_requested = True
                self.prune()
            self.hub.publish('Cancellation/deletion requested.', source='kaldi', kind='job', job_id=job.id,
                             status=job.status)
        return dict(id=job.id, status=job.status, delete_requested=job.delete_requested)

    def unload(self):
        with self.lock:
            if self.active or any(job.status == 'queued' for job in self.jobs.values()):
                raise HTTPException(409, 'Wait for active and queued Kaldi jobs before unloading')
            self.engine.close()
            self.hub.publish('Kaldi worker stopped on request; CPU memory released.', source='kaldi')
        return dict(worker_loaded=False)

    def lease(self, job):
        with self.lock:
            if job.id not in self.jobs or job.delete_requested:
                raise HTTPException(404, 'Artifacts expired')
            job.leases += 1
        def release():
            with self.lock:
                job.leases -= 1
                self.prune()
        return release

    def artifacts(self, job):
        return [dict(name=p.name, bytes=p.stat().st_size, url=f'/kaldi/jobs/{job.id}/artifacts/{p.name}')
                for p in sorted(job.folder.iterdir()) if p.is_file() and not p.name.startswith('.')]

    def close(self):
        self.stop.set()
        with self.lock:
            for job in self.jobs.values():
                if job.status not in TERMINAL:
                    job.cancel.set()
        self.thread.join(timeout=12)
        if not self.thread.is_alive():
            shutil.rmtree(self.storage, ignore_errors=True)


def add_kaldi_routes(app):
    def service():
        return app.state.kaldi

    @app.get('/kaldi/health', tags=['Kaldi'])
    def health():
        return service().status()

    @app.get('/kaldi/phrases', tags=['Kaldi'])
    def phrases():
        return PHRASES

    @app.post('/kaldi/worker/unload', tags=['Kaldi'])
    def unload():
        return service().unload()

    async def submit(request, phrase, mode, text, phones):
        if mode not in ('score', 'transcribe', 'both'):
            raise HTTPException(422, 'mode must be score, transcribe, or both')
        reference = PHRASE_BY_ID.get(phrase) if mode != 'transcribe' else None
        if text is not None or phones is not None:
            if mode == 'transcribe':
                raise HTTPException(422, 'A reference is used only in score or both mode')
            if not text or not text.strip() or len(text) > 100 or not phones or not 1 <= len(phones.split()) <= 100:
                raise HTTPException(422, 'Custom scoring requires text (1–100 characters) and explicit phones (1–100 model symbols)')
            if not service().engine.ready():
                raise HTTPException(503, 'Kaldi model or engine is not installed yet')
            service().engine.load_symbols()
            invalid = [p for p in phones.split() if p not in service().engine.phone_ids or service().engine.phone_ids[p] in (0, 1, 2)]
            if invalid:
                raise HTTPException(422, f'Unknown/unscored reference phones: {invalid}')
            reference = dict(id='custom', chinese=text.strip(), pinyin='Custom phone reference', english='', note='',
                             syllables=[dict(hanzi=text.strip(), pinyin='custom', phones=phones.split(),
                                             tip='Inspect the raw phone scores and reference alignment.')])
        if mode != 'transcribe' and not reference:
            raise HTTPException(422, 'Choose a known phrase, or supply both text and phones')
        body = bytearray()
        try:
            async with asyncio.timeout(30):
                async for chunk in request.stream():
                    body.extend(chunk)
                    if len(body) > MAX_UPLOAD:
                        raise HTTPException(413, 'Audio upload limit is 12 MB')
        except TimeoutError:
            raise HTTPException(408, 'Audio upload timed out') from None
        if not body:
            raise HTTPException(422, 'Send audio bytes as the request body')
        return service().submit(body, mode, reference)

    binary_body = {'requestBody': {'required': True, 'content': {
        'audio/mpeg': {'schema': {'type': 'string', 'format': 'binary'}},
        'audio/wav': {'schema': {'type': 'string', 'format': 'binary'}},
        'application/octet-stream': {'schema': {'type': 'string', 'format': 'binary'}}}}}

    @app.post('/kaldi/jobs', status_code=202, tags=['Kaldi'], openapi_extra=binary_body)
    async def create_job(request: Request, phrase: str | None = 'dont-know', mode: str = 'both',
                         text: str | None = None, phones: str | None = None):
        """Upload raw audio. Returns a job ID immediately; progress is streamed via /events."""
        job = await submit(request, phrase, mode, text, phones)
        return service().snapshot(job)

    @app.post('/kaldi/score', tags=['Kaldi'], openapi_extra=binary_body)
    async def score(request: Request, phrase: str | None = 'dont-know', mode: str = 'both',
                    text: str | None = None, phones: str | None = None):
        """Convenience endpoint: wait for and return the complete structured result."""
        job = await submit(request, phrase, mode, text, phones)
        try:
            while not job.done.is_set():
                if await request.is_disconnected():
                    service().cancel_or_delete(job)
                    raise HTTPException(499, 'Client disconnected; analysis cancelled')
                await asyncio.sleep(.1)
        except asyncio.CancelledError:
            service().cancel_or_delete(job)
            raise
        if job.status != 'completed':
            raise HTTPException(job.error_status, dict(job_id=job.id, error=job.error))
        return result_payload(job)

    def result_payload(job):
        release = service().lease(job)
        try:
            return dict(job.result, artifacts=service().artifacts(job), archive_url=f'/kaldi/jobs/{job.id}/archive')
        finally:
            release()

    @app.get('/kaldi/jobs', tags=['Kaldi'])
    def jobs():
        return service().status()['requests']

    @app.get('/kaldi/jobs/{key}', tags=['Kaldi'])
    def job_status(key: str):
        return service().snapshot(service().get(key))

    @app.delete('/kaldi/jobs/{key}', tags=['Kaldi'])
    def delete_job(key: str):
        return service().cancel_or_delete(service().get(key))

    @app.get('/kaldi/jobs/{key}/result', tags=['Kaldi'])
    def result(key: str):
        job = service().get(key)
        if job.status != 'completed':
            raise HTTPException(409, service().snapshot(job))
        return result_payload(job)

    @app.get('/kaldi/jobs/{key}/artifacts', tags=['Kaldi'])
    def artifacts(key: str):
        job = service().get(key)
        return dict(job_id=key, artifacts=service().artifacts(job))

    @app.get('/kaldi/jobs/{key}/artifacts/{name}', tags=['Kaldi'])
    def artifact(key: str, name: str):
        job = service().get(key)
        if job.status not in TERMINAL:
            raise HTTPException(409, 'Wait until the job finishes before downloading artifacts')
        if name != Path(name).name or name.startswith('.') or not (job.folder / name).is_file():
            raise HTTPException(404, 'Artifact not found')
        release = service().lease(job)
        return FileResponse(job.folder / name, filename=name, background=BackgroundTask(release),
                            headers={'Cache-Control': 'no-store'})

    @app.get('/kaldi/jobs/{key}/archive', tags=['Kaldi'])
    def archive(key: str):
        job = service().get(key)
        if job.status not in TERMINAL:
            raise HTTPException(409, 'Wait until the job finishes')
        release = service().lease(job)
        try:
            with job.archive_lock:
                target = job.folder / 'all-output.zip'
                if not target.exists():
                    temporary = job.folder / '.archive.tmp'
                    with zipfile.ZipFile(temporary, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=1) as output:
                        for path in sorted(job.folder.iterdir()):
                            if path.is_file() and not path.name.startswith('.'):
                                output.write(path, path.name)
                    temporary.replace(target)
            return FileResponse(target, filename=f'kaldi-{key}.zip', background=BackgroundTask(release))
        except BaseException:
            release()
            raise

    @app.get('/kaldi/jobs/{key}/matrix', tags=['Kaldi'])
    def matrix(key: str, name: str = 'xent', offset: int = Query(0, ge=0), limit: int = Query(25, ge=1, le=300)):
        """Page through every MFCC/chain/xent matrix row without embedding megabytes in normal results."""
        if name not in ('features', 'chain', 'xent'):
            raise HTTPException(422, 'name must be features, chain, or xent')
        job = service().get(key)
        if job.status != 'completed':
            raise HTTPException(409, 'The job has not completed')
        release = service().lease(job)
        try:
            data = matrix_data(job.folder / f'{name}.ark')
            return dict(name=name, rows=data.shape[0], columns=data.shape[1], offset=offset,
                        next_offset=offset + limit if offset + limit < data.shape[0] else None,
                        frame_shift_seconds=.01 if name == 'features' else .03,
                        values=data[offset:offset + limit].tolist())
        finally:
            release()
