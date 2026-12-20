"""Tests for setup/model manager routes, overview aggregation, self-test, and safe path rules."""
from pathlib import Path
import tempfile
import threading
import time
import unittest

from fastapi.testclient import TestClient

from kaldi_service import KaldiService
from model_manager import ModelManager, _is_within
from server import create_app
from test_kaldi import StubEngine


class ModelManagerTest(unittest.TestCase):
    def kaldi_factory(self, hub):
        return KaldiService(hub, engine_factory=StubEngine)

    def test_setup_status_overview_and_selftest(self):
        with TestClient(create_app(kaldi_factory=self.kaldi_factory)) as client:
            setup = client.get('/setup/status')
            self.assertEqual(setup.status_code, 200)
            body = setup.json()
            ids = [c['id'] for c in body['components']]
            self.assertEqual(ids, ['kokoro', 'nllb', 'kaldi_model', 'kaldi_engine'])
            self.assertIn('hardware', body['system'])
            self.assertIn('capabilities', body)

            overview = client.get('/api/overview')
            self.assertEqual(overview.status_code, 200)
            ov = overview.json()
            self.assertIn('kokoro', ov)
            self.assertIn('kaldi', ov)
            self.assertIn('translation', ov)
            self.assertIn('settings', ov)
            self.assertIn('setup', ov)

            selftest = client.post('/setup/self-test')
            self.assertEqual(selftest.status_code, 200)
            st = selftest.json()
            self.assertTrue(any(c['id'] == 'server' and c['ok'] for c in st['checks']))

            self.assertEqual(client.post('/setup/components/nonexistent/verify').status_code, 404)
            for cid in ids:
                v = client.post(f'/setup/components/{cid}/verify')
                self.assertEqual(v.status_code, 200, cid)
                vbody = v.json()
                self.assertEqual(vbody['id'], cid)
                self.assertIn('checked_files', vbody)
                self.assertIn('summary', vbody)
            # Verify must stay read-only and never trigger an install task.
            after = client.get('/setup/status').json()['components']
            self.assertTrue(all(c['task']['state'] == 'idle' for c in after))

    def test_install_progress_cancel_and_unknown_component(self):
        started = threading.Event()
        release = threading.Event()

        def fake_installer(component_id, cancel, report):
            report(progress=25, stage='Downloading test payload…', downloaded_bytes=1024, total_bytes=4096)
            started.set()
            while not release.is_set():
                if cancel.is_set():
                    return
                time.sleep(0.02)
            report(progress=100, stage='Done')

        def setup_factory(hub, root, on_change, before_remove):
            return ModelManager(
                hub, root, on_change=on_change, before_remove=before_remove,
                installers={'kokoro': fake_installer},
            )

        with TestClient(create_app(kaldi_factory=self.kaldi_factory, setup_factory=setup_factory)) as client:
            self.assertEqual(client.post('/setup/components/nonexistent/install').status_code, 404)

            resp = client.post('/setup/components/kokoro/install')
            self.assertEqual(resp.status_code, 202)
            self.assertTrue(started.wait(3))

            # Cancel while running
            cancel = client.post('/setup/components/kokoro/cancel')
            self.assertEqual(cancel.status_code, 200)
            self.assertTrue(cancel.json()['cancelled'])

            deadline = time.monotonic() + 3
            while True:
                comp = next(c for c in client.get('/setup/status').json()['components'] if c['id'] == 'kokoro')
                if comp['task']['state'] == 'cancelled':
                    break
                self.assertLess(time.monotonic(), deadline)
                time.sleep(0.02)

            # Complete normally
            release.set()
            resp2 = client.post('/setup/components/kokoro/install')
            self.assertEqual(resp2.status_code, 202)
            deadline = time.monotonic() + 3
            while True:
                comp = next(c for c in client.get('/setup/status').json()['components'] if c['id'] == 'kokoro')
                if comp['task']['state'] == 'completed':
                    break
                self.assertLess(time.monotonic(), deadline)
                time.sleep(0.02)

    def test_spa_routes_and_assets_served(self):
        with TestClient(create_app(kaldi_factory=self.kaldi_factory)) as client:
            for route in ('/', '/dashboard', '/models', '/setup', '/kokoro', '/speech', '/kaldi', '/translation'):
                r = client.get(route)
                self.assertEqual(r.status_code, 200, route)
                self.assertIn('Sigoo Server', r.text, route)
            for asset in ('/web/styles.css', '/web/app.js', '/web/effects.js', '/web/logs.js',
                          '/web/fonts/inter-tight-latin.woff2', '/kaldi/assets/audio/hello.wav'):
                self.assertEqual(client.get(asset).status_code, 200, asset)

    def test_path_containment_helper(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / 'repo'
            root.mkdir()
            inside = root / 'models/kaldi'
            outside = Path(tmp) / 'outside'
            self.assertTrue(_is_within(inside, root))
            self.assertFalse(_is_within(outside, root))


if __name__ == '__main__':
    unittest.main()
