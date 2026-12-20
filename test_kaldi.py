"""Queue isolation, cancellation, retention, full-data routes, and live-event contracts."""
import asyncio
from concurrent.futures import ThreadPoolExecutor
import io
import json
from pathlib import Path
import struct
import threading
import time
from types import SimpleNamespace
import unittest
import zipfile

from fastapi import HTTPException
from fastapi.testclient import TestClient
import numpy as np

from kaldi_assessment import PHRASE_BY_ID
from kaldi_engine import Cancelled
from kaldi_service import KaldiService
from live_events import EventHub
from server import create_app, VOICES
from model_worker import ProcessModel


class LoggingModel:
    def generate(self, **params):
        print('Child generated audio', flush=True)
        return np.full(240, .1, dtype=np.float32), 24000


def load_logging_model():
    print('Child loading model', flush=True)
    return LoggingModel()


class StubEngine:
    def __init__(self, emit):
        self.native = SimpleNamespace(process=None, loads=0)
        self.entered, self.release = threading.Event(), threading.Event()
        self.closed = False

    def ready(self):
        return True

    def execute(self, job, progress):
        body = (job.folder / 'input.audio').read_bytes()
        progress('Stub inference starting', stage='inference')
        if body == b'block':
            self.entered.set()
            while not self.release.wait(.01):
                if job.cancel.is_set():
                    raise Cancelled('Cancelled active inference')
        if body == b'fail':
            raise RuntimeError('Deliberate engine failure')
        (job.folder / 'kaldi.log').write_text('inference completed\n')
        header = b'recording \0BFM \x04' + struct.pack('<i', 2) + b'\x04' + struct.pack('<i', 3)
        (job.folder / 'features.ark').write_bytes(header + np.arange(6, dtype='<f4').tobytes())
        return dict(duration_seconds=1, phones=[], mode=job.mode, experimental=True)

    def close(self):
        self.closed = True
        self.native.process = None


class KaldiQueueTest(unittest.TestCase):
    def test_capacity_cancel_recovery_and_single_worker_order(self):
        service = KaldiService(EventHub(), engine_factory=StubEngine)
        try:
            first = service.submit(b'block', 'score', PHRASE_BY_ID['hello'])
            self.assertTrue(service.engine.entered.wait(2))
            queued = [service.submit(str(n).encode(), 'score', PHRASE_BY_ID['hello']) for n in range(4)]
            with self.assertRaises(HTTPException) as error:
                service.submit(b'overflow', 'score', PHRASE_BY_ID['hello'])
            self.assertEqual(error.exception.status_code, 503)
            service.cancel_or_delete(queued[0])
            extra = service.submit(b'fail', 'score', PHRASE_BY_ID['hello'])
            service.cancel_or_delete(first)
            self.assertTrue(first.done.wait(2))
            self.assertEqual(first.status, 'cancelled')
            for job in queued[1:] + [extra]:
                self.assertTrue(job.done.wait(3))
            self.assertEqual([j.status for j in queued], ['cancelled', 'completed', 'completed', 'completed'])
            self.assertEqual(extra.status, 'failed')
            recovered = service.submit(b'ok', 'score', PHRASE_BY_ID['hello'])
            self.assertTrue(recovered.done.wait(2))
            self.assertEqual(recovered.status, 'completed')
        finally:
            storage = service.storage
            service.close()
        self.assertFalse(storage.exists())

    def test_retention_download_lease_and_explicit_delete(self):
        service = KaldiService(EventHub(), engine_factory=StubEngine, max_finished=1)
        try:
            first = service.submit(b'one', 'score', PHRASE_BY_ID['hello'])
            self.assertTrue(first.done.wait(2))
            release = service.lease(first)
            second = service.submit(b'two', 'score', PHRASE_BY_ID['hello'])
            self.assertTrue(second.done.wait(2))
            with service.lock:
                service.prune()
            self.assertTrue(first.folder.exists())
            release()
            self.assertFalse(first.folder.exists())
            service.cancel_or_delete(second)
            self.assertFalse(second.folder.exists())
        finally:
            service.close()

    def test_time_and_byte_limits(self):
        service = KaldiService(EventHub(), engine_factory=StubEngine)
        try:
            first = service.submit(b'one', 'score', PHRASE_BY_ID['hello'])
            self.assertTrue(first.done.wait(2))
            first.finished -= service.retention_seconds + 1
            with service.lock: service.prune()
            self.assertFalse(first.folder.exists())
            second = service.submit(b'two', 'score', PHRASE_BY_ID['hello'])
            self.assertTrue(second.done.wait(2))
            service.max_bytes = 1
            with service.lock: service.prune()
            self.assertFalse(second.folder.exists())
        finally:
            service.close()

    def test_idle_unload_without_polling_reset_and_shutdown_cancel(self):
        service = KaldiService(EventHub(), engine_factory=StubEngine, idle_seconds=.02)
        try:
            service.engine.native.process = SimpleNamespace(pid=1, poll=lambda: None)
            service.last_used -= 10
            deadline = time.monotonic() + 2
            while not service.engine.closed:
                service.status()
                self.assertLess(time.monotonic(), deadline)
                time.sleep(.01)
            job = service.submit(b'block', 'score', PHRASE_BY_ID['hello'])
            self.assertTrue(service.engine.entered.wait(2))
            service.close()
            self.assertTrue(job.done.is_set())
            self.assertEqual(job.status, 'cancelled')
            self.assertFalse(service.thread.is_alive())
        finally:
            service.close()


class KaldiRouteTest(unittest.TestCase):
    def factory(self, hub):
        return KaldiService(hub, engine_factory=StubEngine)

    def wait(self, client, key):
        deadline = time.monotonic() + 3
        while time.monotonic() < deadline:
            response = client.get(f'/kaldi/jobs/{key}').json()
            if response['status'] in ('completed', 'failed', 'cancelled'):
                return response
            time.sleep(.01)
        self.fail('Job did not finish')

    def test_full_result_artifacts_zip_matrix_paging_and_validation(self):
        with TestClient(create_app(kaldi_factory=self.factory)) as client:
            self.assertEqual(client.post('/kaldi/jobs', content=b'').status_code, 422)
            self.assertEqual(client.post('/kaldi/jobs?phrase=wrong', content=b'x').status_code, 422)
            self.assertEqual(client.post('/kaldi/jobs?mode=wrong', content=b'x').status_code, 422)
            self.assertEqual(client.post('/kaldi/jobs?mode=transcribe&text=hi', content=b'x').status_code, 422)
            response = client.post('/kaldi/jobs?phrase=hello&mode=score', content=b'ok')
            self.assertEqual(response.status_code, 202)
            key = response.json()['id']; self.wait(client, key)
            result = client.get(f'/kaldi/jobs/{key}/result').json()
            self.assertEqual(result['schema_version'], 1)
            self.assertTrue(any(a['name'] == 'report.json' for a in result['artifacts']))
            archive = client.get(f'/kaldi/jobs/{key}/archive')
            self.assertEqual(archive.status_code, 200)
            with zipfile.ZipFile(io.BytesIO(archive.content)) as data:
                self.assertIn('input.audio', data.namelist())
                self.assertIn('kaldi.log', data.namelist())
                self.assertEqual(json.loads(data.read('report.json'))['job_id'], key)
            matrix = client.get(f'/kaldi/jobs/{key}/matrix?name=features&limit=1').json()
            self.assertEqual(matrix['values'], [[0, 1, 2]])
            self.assertEqual(matrix['next_offset'], 1)
            self.assertEqual(client.get(f'/kaldi/jobs/{key}/matrix?name=features&offset=1&limit=1').json()['values'], [[3, 4, 5]])
            self.assertEqual(client.get(f'/kaldi/jobs/{key}/matrix?name=bad').status_code, 422)
            self.assertEqual(client.get(f'/kaldi/jobs/{key}/matrix?offset=-1').status_code, 422)
            self.assertEqual(client.get(f'/kaldi/jobs/{key}/artifacts/missing').status_code, 404)
            client.delete(f'/kaldi/jobs/{key}')
            self.assertEqual(client.get(f'/kaldi/jobs/{key}').status_code, 404)
            direct = client.post('/kaldi/score?phrase=hello&mode=score', content=b'ok')
            self.assertEqual(direct.status_code, 200)
            self.assertIn('artifacts', direct.json())

    def test_tts_and_kaldi_do_not_block_each_other(self):
        entered, release = threading.Event(), threading.Event()
        class Model:
            def generate(self, **params):
                entered.set()
                if not release.wait(5):
                    raise RuntimeError('TTS test blocked')
                return np.full(240, .1, dtype=np.float32), 24000
        with TestClient(create_app(Model, kaldi_factory=self.factory)) as client, ThreadPoolExecutor() as pool:
            future = pool.submit(client.post, '/tts', json=dict(voice=VOICES[0]['id'], text='hello', format='wav'))
            try:
                self.assertTrue(entered.wait(2))
                key = client.post('/kaldi/jobs?mode=score', content=b'ok').json()['id']
                self.assertEqual(self.wait(client, key)['status'], 'completed')
                self.assertFalse(future.done())
            finally:
                release.set()
            self.assertEqual(future.result(3).status_code, 200)
            job = client.post('/kaldi/jobs?mode=score', content=b'block').json()
            self.assertTrue(client.app.state.kaldi.engine.entered.wait(2))
            # Health/model-control requests stay responsive while Kaldi is blocked.
            self.assertEqual(client.get('/health').status_code, 200)
            self.assertEqual(client.post('/model/unload').status_code, 200)
            self.assertEqual(client.post('/kaldi/worker/unload').status_code, 409)
            client.delete(f"/kaldi/jobs/{job['id']}")
            self.assertEqual(self.wait(client, job['id'])['status'], 'cancelled')


class LiveEventTest(unittest.IsolatedAsyncioTestCase):
    async def test_replay_thread_fanout_filters_and_cleanup(self):
        hub = EventHub()
        first = hub.publish('one', source='kaldi')
        stream = hub.stream(source='kaldi')
        self.assertIn('one', await anext(stream))
        hub.publish('ignore', source='kokoro')
        await asyncio.to_thread(hub.publish, 'two', source='kaldi')
        self.assertIn('two', await anext(stream))
        await stream.aclose()
        self.assertEqual(len(hub.subscribers), 0)
        replay = hub.stream(after=first['id'])
        self.assertIn('ignore', await anext(replay))
        await replay.aclose()

    async def test_expired_cursor_and_restart_reset(self):
        hub = EventHub(capacity=2)
        for n in range(5): hub.publish(str(n))
        old = hub.stream(after=1)
        self.assertIn('event: gap', await anext(old))
        await old.aclose()
        restarted = hub.stream(after=100)
        self.assertIn('event: reset', await anext(restarted))
        self.assertIn('"id": 4', await anext(restarted))
        await restarted.aclose()

    async def test_shutdown_closes_stream_and_releases_subscriber(self):
        hub = EventHub()
        hub.publish('ready')
        stream = hub.stream()
        self.assertIn('ready', await anext(stream))
        hub.close()
        self.assertIn('event: shutdown', await anext(stream))
        with self.assertRaises(StopAsyncIteration):
            await anext(stream)
        self.assertEqual(len(hub.subscribers), 0)


class ModelLogTest(unittest.TestCase):
    def test_kokoro_child_stdout_is_forwarded_and_closed(self):
        messages = []
        model = ProcessModel(load_logging_model, log_callback=messages.append)
        try:
            model.generate(text='hello')
            deadline = time.monotonic() + 3
            while not any('Child generated audio' in message for message in messages):
                self.assertLess(time.monotonic(), deadline)
                time.sleep(.01)
        finally:
            model.close()
        self.assertTrue(any('Child loading model' in message for message in messages))
        self.assertFalse(model._log_thread.is_alive())


if __name__ == '__main__':
    unittest.main()
