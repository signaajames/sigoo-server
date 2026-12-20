"""Persistent idle timers, live changes, disabled timers, and active request safety."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import tempfile
import threading
import time
from types import SimpleNamespace
import unittest

from fastapi.testclient import TestClient
import numpy as np

from server import create_app, VOICES
from kaldi_service import KaldiService
from test_kaldi import StubEngine


class SettingsTest(unittest.TestCase):
    def factory(self, hub):
        return KaldiService(hub, engine_factory=StubEngine)

    def test_persistence_partial_updates_and_validation(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'settings.json'
            with TestClient(create_app(settings_path=path, kaldi_factory=self.factory)) as client:
                self.assertEqual(client.get('/settings').json(), dict(kokoro_idle_seconds=1800, kaldi_idle_seconds=300, translation_idle_seconds=1800))
                result = client.patch('/settings', json=dict(kokoro_idle_seconds=90)).json()
                self.assertEqual(result, dict(kokoro_idle_seconds=90, kaldi_idle_seconds=300, translation_idle_seconds=1800))
                client.patch('/settings', json=dict(kaldi_idle_seconds=None))
                self.assertEqual(client.get('/health').json()['idle_timeout_seconds'], 90)
                self.assertIsNone(client.get('/kaldi/health').json()['idle_timeout_seconds'])
                for change in [dict(kaldi_idle_seconds=0), dict(kokoro_idle_seconds=-1),
                               dict(kokoro_idle_seconds=604801), dict(kaldi_idle_seconds='10'),
                               dict(kaldi_idle_seconds=True), dict(unknown=1)]:
                    self.assertEqual(client.patch('/settings', json=change).status_code, 422, change)
            with TestClient(create_app(settings_path=path, kaldi_factory=self.factory)) as restarted:
                self.assertEqual(restarted.get('/settings').json(), dict(kokoro_idle_seconds=90, kaldi_idle_seconds=None, translation_idle_seconds=1800))

    def test_disable_then_enable_without_resetting_idle_time(self):
        class Model:
            def close(self): pass
        with TestClient(create_app(Model, kaldi_factory=self.factory)) as client:
            client.patch('/settings', json=dict(kokoro_idle_seconds=None))
            client.post('/model/load')
            time.sleep(1.1)
            self.assertTrue(client.get('/health').json()['model_loaded'])
            self.assertIsNone(client.get('/health').json()['idle_remaining_seconds'])
            client.patch('/settings', json=dict(kokoro_idle_seconds=1))
            deadline = time.monotonic() + 2
            while client.get('/health').json()['model_loaded']:
                self.assertLess(time.monotonic(), deadline)
                time.sleep(.01)

    def test_active_speech_protected_when_timer_changes(self):
        entered, release = threading.Event(), threading.Event()
        class Model:
            closed = False
            def generate(self, **kwargs):
                entered.set()
                if not release.wait(5): raise RuntimeError('Test timed out')
                if self.closed: raise RuntimeError('Closed active model')
                return np.full(240, .1, dtype=np.float32), 24000
            def close(self): self.closed = True
        with TestClient(create_app(Model, kaldi_factory=self.factory)) as client, ThreadPoolExecutor() as pool:
            pending = pool.submit(client.post, '/tts', json=dict(voice=VOICES[0]['id'], text='hello', format='wav'))
            try:
                self.assertTrue(entered.wait(2))
                client.patch('/settings', json=dict(kokoro_idle_seconds=1))
                time.sleep(1.1)
                self.assertTrue(client.get('/health').json()['model_loaded'])
            finally:
                release.set()
            self.assertEqual(pending.result(3).status_code, 200)

    def test_kaldi_timer_changes_apply_to_idle_worker(self):
        with TestClient(create_app(kaldi_factory=self.factory)) as client:
            service = client.app.state.kaldi
            client.patch('/settings', json=dict(kaldi_idle_seconds=None))
            service.engine.native.process = SimpleNamespace(pid=1, poll=lambda: None)
            service.last_used -= 100
            time.sleep(1.1)
            self.assertFalse(service.engine.closed)
            client.patch('/settings', json=dict(kaldi_idle_seconds=1))
            deadline = time.monotonic() + 2
            while not service.engine.closed:
                self.assertLess(time.monotonic(), deadline)
                time.sleep(.01)

    def test_failed_persistence_does_not_change_runtime(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'missing/settings.json'
            with TestClient(create_app(settings_path=path, kaldi_factory=self.factory)) as client:
                with self.assertLogs('kokoro-server', level='ERROR'):
                    self.assertEqual(client.patch('/settings', json=dict(kokoro_idle_seconds=10)).status_code, 500)
                self.assertEqual(client.get('/settings').json()['kokoro_idle_seconds'], 1800)
                self.assertEqual(client.get('/health').json()['idle_timeout_seconds'], 1800)


if __name__ == '__main__':
    unittest.main()
