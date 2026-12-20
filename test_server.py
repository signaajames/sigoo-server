"""Exercise queue ordering, capacity, and failure recovery without loading the GPU."""
from concurrent.futures import ThreadPoolExecutor
import threading
import time
import unittest
import weakref

from fastapi.testclient import TestClient
import numpy as np

from server import VOICES, create_app
from model_worker import ProcessModel

CHINESE_VOICES = [voice['id'] for voice in VOICES if voice['lang_code'] == 'z']
assert len(CHINESE_VOICES) >= 3, 'Expected Chinese voice packs in model-kokoro-zh/voices'


class WorkerStub:
    def generate(self, **params):
        if params['text'] == 'fail':
            raise RuntimeError('Intentional worker failure')
        return np.full(240, .1, dtype=np.float32), 24000


def load_worker_stub():
    return WorkerStub()


def fail_worker_load():
    raise RuntimeError('Intentional startup failure')


class WorkerTest(unittest.TestCase):
    def test_process_lifecycle_and_crash_recovery(self):
        worker = ProcessModel(load_worker_stub)
        child = worker.process
        try:
            wave, sr = worker.generate(text='hello')
            self.assertEqual(sr, 24000)
            self.assertEqual(len(wave), 240)
            child.kill()
            child.join(5)
            with self.assertRaises((RuntimeError, BrokenPipeError, ConnectionResetError)):
                worker.generate(text='after crash')
        finally:
            worker.close()
        self.assertFalse(child.is_alive())
        worker.close()  # Cleanup is safe to repeat.
        # A subsequent load has its own new process.
        replacement = ProcessModel(load_worker_stub)
        try:
            self.assertNotEqual(replacement.process.pid, child.pid)
            self.assertEqual(replacement.generate(text='retry')[1], 24000)
            with self.assertRaises(RuntimeError):
                replacement.generate(text='fail')
        finally:
            replacement.close()
        self.assertFalse(replacement.process.is_alive())

    def test_startup_failure_is_reported_and_reaped(self):
        import multiprocessing
        before = {child.pid for child in multiprocessing.active_children()}
        with self.assertRaisesRegex(RuntimeError, 'failed to load'):
            ProcessModel(fail_worker_load)
        self.assertEqual({child.pid for child in multiprocessing.active_children()}, before)


class SpeechTest(unittest.TestCase):
    def test_request_passes_speed_and_returns_audio(self):
        calls = []

        class Model:
            def generate(self, **params):
                calls.append(params)
                return np.full(round(.88 * 24000), .1, dtype=np.float32), 24000

        with TestClient(create_app(Model)) as client:
            response = client.post('/tts', json=dict(voice=CHINESE_VOICES[0], text='你好',
                                                     speed=1.25, format='wav'))
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.headers['X-Audio-Duration'], '0.880')
            self.assertEqual(calls, [dict(voice=CHINESE_VOICES[0], text='你好', speed=1.25)])
            status = client.get('/health').json()
            self.assertEqual(status['completed_requests'], 1)
            self.assertEqual(status['failed_requests'], 0)
            self.assertEqual(status['recent_requests'][0]['audio_seconds'], .88)
            self.assertEqual(status['recent_requests'][0]['text'], '你好')

    def test_legacy_instructions_and_language_are_accepted_and_ignored(self):
        calls = []

        class Model:
            def generate(self, **params):
                calls.append(params)
                return np.full(240, .1, dtype=np.float32), 24000

        with TestClient(create_app(Model)) as client:
            response = client.post('/tts', json=dict(
                voice=CHINESE_VOICES[0], text='你好', instructions='Whisper it.', language='Chinese',
                format='wav'))
            self.assertEqual(response.status_code, 200)
            self.assertEqual(calls, [dict(voice=CHINESE_VOICES[0], text='你好', speed=1.0)])
            entry = client.get('/health').json()['recent_requests'][0]
            self.assertNotIn('instructions', entry)

    def test_unknown_voice_and_out_of_range_speed_are_rejected(self):
        class Model:
            def generate(self, **params):
                raise AssertionError('Must not generate')

        with TestClient(create_app(Model)) as client:
            self.assertEqual(client.post('/tts', json=dict(voice='Uncle Fu', text='hi')).status_code, 422)
            self.assertEqual(client.post('/tts', json=dict(voice=CHINESE_VOICES[0], text='hi',
                                                           speed=3)).status_code, 422)
            self.assertEqual(client.post('/tts', json=dict(voice=CHINESE_VOICES[0], text='  ')).status_code, 422)

    def test_silent_audio_fails_instead_of_being_served(self):
        class Model:
            def generate(self, **params):
                return np.zeros(2400, dtype=np.float32), 24000

        with TestClient(create_app(Model)) as client:
            with self.assertLogs('kokoro-server', level='ERROR'):
                response = client.post('/tts', json=dict(voice=CHINESE_VOICES[0], text='你好', format='wav'))
            self.assertEqual(response.status_code, 500)
            status = client.get('/health').json()
            self.assertEqual(status['failed_requests'], 1)
            self.assertFalse(status['model_loaded'])
            self.assertIn('silent', status['errors'][0]['message'])


class QueueTest(unittest.TestCase):
    def test_model_controls_wait_for_active_speech_and_record_activity(self):
        entered, release = threading.Event(), threading.Event()
        loaded = []

        class Model:
            closed = False
            def __init__(self):
                loaded.append(self)
            def generate(self, **params):
                if params['text'] == 'blocked':
                    entered.set()
                    if not release.wait(5):
                        raise RuntimeError('Test timed out')
                self.assert_open()
                return np.full(240, .1, dtype=np.float32), 24000
            def assert_open(self):
                if self.closed:
                    raise RuntimeError('Closed during generation')
            def close(self):
                self.closed = True

        with TestClient(create_app(Model)) as client, ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(client.post('/model/load').status_code, 200)
            self.assertEqual(client.post('/model/load').status_code, 200)
            self.assertEqual(len(loaded), 1)
            pending = pool.submit(client.post, '/tts', json=dict(voice=CHINESE_VOICES[0],
                                                                 text='blocked', format='wav'))
            try:
                self.assertTrue(entered.wait(5))
                unloading = pool.submit(client.post, '/model/unload')
                deadline = time.monotonic() + 5
                while client.get('/health').json()['queued'] != 1:
                    self.assertLess(time.monotonic(), deadline)
                    time.sleep(.01)
                self.assertFalse(loaded[0].closed)
            finally:
                release.set()
            self.assertEqual(pending.result(5).status_code, 200)
            self.assertEqual(unloading.result(5).status_code, 200)
            self.assertTrue(loaded[0].closed)
            status = client.get('/health').json()
            self.assertFalse(status['model_loaded'])
            self.assertEqual(status['completed_requests'], 1)
            self.assertEqual(status['recent_requests'][0]['kind'], 'unload')
            self.assertIsNone(status['recent_requests'][0]['text'])
            self.assertEqual(status['errors'], [])
            self.assertEqual(client.post('/model/load').status_code, 200)
            self.assertEqual(len(loaded), 2)
            self.assertEqual(client.post('/model/unload').status_code, 200)
            self.assertEqual(client.post('/model/unload').status_code, 200)

    def test_failed_load_is_logged_and_can_be_retried(self):
        attempts = []
        def loader():
            attempts.append(True)
            if len(attempts) == 1:
                raise RuntimeError('Checkpoint unavailable')
            return WorkerStub()
        with TestClient(create_app(loader)) as client:
            with self.assertLogs('kokoro-server', level='ERROR'):
                self.assertEqual(client.post('/model/load').status_code, 500)
            status = client.get('/health').json()
            self.assertFalse(status['model_loaded'])
            self.assertFalse(status['busy'])
            self.assertIn('Checkpoint unavailable', status['errors'][0]['message'])
            self.assertEqual(status['recent_requests'][0]['status'], 'failed')
            self.assertEqual(client.post('/model/load').status_code, 200)
            self.assertTrue(client.get('/health').json()['model_loaded'])

    def test_idle_unload_reload_and_active_request_protection(self):
        instances = []
        entered = threading.Event()
        release = threading.Event()

        class Model:
            def generate(self, **params):
                if params['text'] == 'blocked':
                    entered.set()
                    if not release.wait(5):
                        raise RuntimeError('Test timed out')
                return np.full(240, .1, dtype=np.float32), 24000

        def load():
            model = Model()
            instances.append(weakref.ref(model))
            return model

        def wait_for_unload(client):
            deadline = time.monotonic() + 5
            while time.monotonic() < deadline:
                if not client.get('/health').json()['model_loaded']:
                    return
                time.sleep(.01)
            self.fail('Model did not unload')

        with TestClient(create_app(load, idle_timeout=.15)) as client:
            initial = client.get('/health').json()
            self.assertFalse(initial['model_loaded'])
            self.assertEqual(initial['model_state'], 'sleeping')
            self.assertIsNone(initial['idle_remaining_seconds'])
            self.assertEqual(client.get('/').status_code, 200)
            self.assertIn('Sigoo Speech Server', client.get('/dashboard').text)
            self.assertEqual(instances, [])  # Health checks do not load the model.

            def send(text):
                return client.post('/tts', json=dict(text=text, voice=CHINESE_VOICES[1], format='wav'))

            self.assertEqual(send('hello').status_code, 200)
            warm = client.get('/health').json()
            self.assertTrue(warm['model_loaded'])
            self.assertEqual(warm['model_state'], 'ready')
            self.assertGreater(warm['idle_remaining_seconds'], 0)
            self.assertLessEqual(warm['idle_remaining_seconds'], .15)
            wait_for_unload(client)  # Polling health must not keep it alive.
            self.assertIsNone(instances[0]())
            with ThreadPoolExecutor(max_workers=1) as worker:
                future = worker.submit(send, 'blocked')
                try:
                    self.assertTrue(entered.wait(5))
                    time.sleep(.3)  # A running request lasts longer than the idle timeout.
                    self.assertTrue(client.get('/health').json()['model_loaded'])
                    self.assertEqual(len(instances), 2)
                finally:
                    release.set()
                self.assertEqual(future.result(5).status_code, 200)
            self.assertEqual(send('reuse loaded model').status_code, 200)
            self.assertEqual(len(instances), 2)
            wait_for_unload(client)
            self.assertIsNone(instances[1]())
            self.assertEqual(send('reload again').status_code, 200)
            self.assertEqual(len(instances), 3)
        self.assertIsNone(instances[2]())  # Shutdown also releases the model.

    def test_fifo_capacity_and_failure_recovery(self):
        entered = threading.Event()
        release = threading.Event()
        order = []

        class Model:
            def generate(self, **params):
                text = params['text']
                order.append(text)
                if text == 'first':
                    entered.set()
                    if not release.wait(10):
                        raise RuntimeError('Test timed out')
                if text == 'fail':
                    raise RuntimeError('Intentional generation failure')
                return np.full(240, .1, dtype=np.float32), 24000

        with TestClient(create_app(Model)) as client, ThreadPoolExecutor(max_workers=5) as workers:
            def send(text, voice):
                return client.post('/tts', json=dict(text=text, voice=voice, format='wav'))

            def wait_for_count(count):
                deadline = time.monotonic() + 5
                while time.monotonic() < deadline:
                    if client.get('/health').json()['queued'] == count:
                        return
                    time.sleep(.01)
                self.fail(f'Queue did not reach {count}')

            first, second, third = CHINESE_VOICES[:3]
            futures = [workers.submit(send, 'first', first)]
            try:
                self.assertTrue(entered.wait(5))
                for count, (text, voice) in enumerate([
                    ('second', second), ('fail', third),
                    ('fourth', first), ('fifth', second)], 1):
                    futures.append(workers.submit(send, text, voice))
                    wait_for_count(count)
                status = client.get('/health').json()
                self.assertEqual(status['model_state'], 'generating')
                self.assertIsNone(status['idle_remaining_seconds'])
                self.assertEqual([r['voice'] for r in status['requests']],
                                 [first, second, third, first, second])
                self.assertNotIn('text', status['requests'][0])
                full = send('overflow', first)
                self.assertEqual(full.status_code, 503)
                self.assertEqual(full.headers['Retry-After'], '10')
            finally:
                release.set()
            self.assertEqual([f.result(10).status_code for f in futures], [200, 200, 500, 200, 200])
            self.assertEqual(order, ['first', 'second', 'fail', 'fourth', 'fifth'])
            self.assertEqual(client.get('/health').json()['queued'], 0)
            final = client.get('/health').json()
            self.assertFalse(final['busy'])
            self.assertEqual(final['requests'], [])
            self.assertEqual(final['completed_requests'], 4)
            self.assertEqual(final['failed_requests'], 1)
            self.assertEqual(send('after', third).status_code, 200)
            history = client.get('/health').json()['recent_requests']
            self.assertEqual(history[0]['text'], 'after')
            by_text = {item['text']: item for item in history if item['text']}
            self.assertEqual(by_text['fail']['status'], 'failed')  # Failures keep their input too.


if __name__ == '__main__':
    unittest.main()
