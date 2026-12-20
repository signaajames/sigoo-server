"""Translation queue, validation, idle unload, worker recovery and dashboard routes, without the real model."""
from concurrent.futures import ThreadPoolExecutor
import threading
import time
import unittest

from fastapi.testclient import TestClient

from server import create_app
from kaldi_service import KaldiService
from model_worker import ProcessModel
from test_kaldi import StubEngine
import translation
from translation import full_width_punctuation, split_text
from translation_service import TranslationService


class TranslatorStub:
    calls = []

    def generate(self, text, source, target, beams):
        TranslatorStub.calls.append(dict(text=text, source=source, target=target, beams=beams))
        if text == 'fail':
            raise RuntimeError('Intentional translation failure')
        segments = [dict(source=s, translation=f'<{s}>') for p in split_text(text) for s in p]
        return dict(translation=' '.join(s['translation'] for s in segments), segments=segments,
                    device='cpu', elapsed_seconds=.01)

    def close(self):
        pass


def load_translator_stub():
    return TranslatorStub()


def kaldi_factory(hub):
    return KaldiService(hub, engine_factory=StubEngine)


def app_with(loader=TranslatorStub, **kwargs):
    factory = lambda hub, idle_seconds: TranslationService(hub, model_loader=loader, idle_seconds=kwargs.get('idle', idle_seconds))
    return create_app(kaldi_factory=kaldi_factory, translation_factory=factory)


class SplitTest(unittest.TestCase):
    def test_sentences_and_paragraphs(self):
        self.assertEqual(split_text('你好！今天天气很好。他说：“我不知道。”然后走了\n\nHi there. Fine'),
                         [['你好！', '今天天气很好。', '他说：“我不知道。”', '然后走了'], [], ['Hi there.', 'Fine']])
        self.assertEqual(split_text('3.14 is pi, 你好，世界'), [['3.14 is pi, 你好，世界']])

    def test_full_width_punctuation(self):
        self.assertEqual(full_width_punctuation('我正在学习中文.这很难, 但很有趣!'), '我正在学习中文。这很难，但很有趣！')
        self.assertEqual(full_width_punctuation('版本3.14, 用Python.'), '版本3.14, 用Python.')


@unittest.skipUnless(translation.language_codes(), 'NLLB tokenizer files not downloaded')
class TranslationApiTest(unittest.TestCase):
    def test_translate_defaults_and_validation(self):
        TranslatorStub.calls.clear()
        with TestClient(app_with()) as client:
            response = client.post('/translate', json=dict(text='  你好。再见。 '))
            self.assertEqual(response.status_code, 200, response.text)
            data = response.json()
            self.assertEqual((data['source'], data['target']), ('zho_Hans', 'eng_Latn'))
            self.assertEqual(len(data['segments']), 2)
            self.assertEqual(TranslatorStub.calls[-1], dict(text='你好。再见。', source='zho_Hans', target='eng_Latn', beams=4))
            # Case-insensitive codes; unknown codes, blank text, too-long text and bad beams are rejected.
            self.assertEqual(client.post('/translate', json=dict(text='hi', source='ENG_latn', target='zho_hans')).json()['target'], 'zho_Hans')
            for body in [dict(text='hi', target='klingon'), dict(text='   '), dict(text='x' * 2001), dict(text='hi', beams=0)]:
                self.assertEqual(client.post('/translate', json=body).status_code, 422, body)
            languages = client.get('/translate/languages').json()
            self.assertEqual(languages['languages'][0], dict(code='zho_Hans', name='Chinese (Simplified)'))
            self.assertGreater(len(languages['languages']), 200)
            health = client.get('/translate/health').json()
            self.assertTrue(health['model_loaded'])
            self.assertEqual(health['completed_requests'], 2)
            self.assertEqual(health['recent_requests'][-1]['translation'], '<你好。> <再见。>')
            self.assertIn('Translate', client.get('/translation').text)
            self.assertEqual(client.get('/web/app.js').status_code, 200)

    def test_failure_unloads_and_next_request_recovers(self):
        with TestClient(app_with()) as client:
            self.assertEqual(client.post('/translate', json=dict(text='fail')).status_code, 500)
            health = client.get('/translate/health').json()
            self.assertFalse(health['model_loaded'])
            self.assertIn('Intentional translation failure', health['errors'][0]['message'])
            self.assertEqual(client.post('/translate', json=dict(text='ok')).status_code, 200)

    def test_load_unload_and_idle_timeout(self):
        with TestClient(app_with()) as client:
            self.assertEqual(client.post('/translate/model/load').json(), {'model_loaded': True})
            self.assertEqual(client.post('/translate/model/unload').json(), {'model_loaded': False})
            client.patch('/settings', json=dict(translation_idle_seconds=1))
            client.post('/translate/model/load')
            deadline = time.monotonic() + 3
            while client.get('/translate/health').json()['model_loaded']:
                self.assertLess(time.monotonic(), deadline)
                time.sleep(.02)

    def test_fifo_queue_and_capacity(self):
        entered, release = threading.Event(), threading.Event()
        order = []

        class Slow(TranslatorStub):
            def generate(self, text, **kwargs):
                entered.set()
                release.wait(5)
                order.append(text)
                return super().generate(text, **kwargs)

        with TestClient(app_with(Slow)) as client, ThreadPoolExecutor(12) as pool:
            first = pool.submit(client.post, '/translate', json=dict(text='a'))
            self.assertTrue(entered.wait(3))
            rest = []
            for text in 'bcdefgh':
                rest.append(pool.submit(client.post, '/translate', json=dict(text=text)))
                deadline = time.monotonic() + 2
                while client.get('/translate/health').json()['queued'] < len(rest):
                    self.assertLess(time.monotonic(), deadline)
                    time.sleep(.01)
            self.assertEqual(client.post('/translate', json=dict(text='overflow')).status_code, 503)
            release.set()
            self.assertEqual([f.result(5).status_code for f in [first] + rest], [200] * 8)
            self.assertEqual(order, list('abcdefgh'))


class WorkerTest(unittest.TestCase):
    def test_process_worker_returns_structured_output(self):
        worker = ProcessModel(load_translator_stub, name='translation')
        try:
            result = worker.generate(text='你好。', source='zho_Hans', target='eng_Latn', beams=1)
            self.assertEqual(result['translation'], '<你好。>')
            self.assertEqual(worker.process.name, 'translation-model')
        finally:
            worker.close()


if __name__ == '__main__':
    unittest.main()
