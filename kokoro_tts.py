"""Kokoro-82M-v1.1-zh speech backend, served from the local checkpoint only."""
import logging
from pathlib import Path

import numpy as np

log = logging.getLogger('kokoro-tts')

ROOT = Path(__file__).resolve().parent
MODEL_DIR = ROOT / 'model-kokoro-zh'
VOICES_DIR = MODEL_DIR / 'voices'
REPO_ID = 'hexgrad/Kokoro-82M-v1.1-zh'
CHECKPOINT = 'kokoro-v1_1-zh.pth'
SAMPLE_RATE = 24000

# Kokoro rushes once a phoneme sequence gets long; the model authors slow it
# down beyond ~100 tokens. Same idea here, scaled by the requested speed.
RUSH_THRESHOLD = 100

# Voice pack prefixes: z* speak Chinese (and mixed English), a*/b* are English.
FAMILIES = {
    'zf': ('z', 'Chinese, female'),
    'zm': ('z', 'Chinese, male'),
    'af': ('a', 'English (US), female'),
    'bf': ('b', 'English (UK), female'),
}


def voice_info(voice_id):
    """Describe a voice pack from its name, or raise ValueError if unknown."""
    family = FAMILIES.get(voice_id.split('_', 1)[0])
    if family is None or not (VOICES_DIR / f'{voice_id}.pt').exists():
        raise ValueError(f'Unknown voice: {voice_id}')
    lang_code, description = family
    return dict(name=voice_id, id=voice_id, description=description, lang_code=lang_code)


def voice_infos():
    """Every downloaded voice pack, grouped by family id order."""
    if not VOICES_DIR.is_dir():
        raise RuntimeError(f'Missing local voice packs: {VOICES_DIR}')
    voices = []
    for path in sorted(VOICES_DIR.glob('*.pt')):
        try:
            voices.append(voice_info(path.stem))
        except ValueError:
            log.warning('Skipping unrecognized voice pack: %s', path.name)
    if not voices:
        raise RuntimeError(f'No usable voice packs in {VOICES_DIR}')
    voices.sort(key=lambda voice: (voice['lang_code'] != 'z', voice['id']))
    return voices


class KokoroSpeech:
    """One loaded Kokoro model plus a pipeline per language family."""

    def __init__(self, device=None):
        import torch
        from kokoro import KModel

        if not (MODEL_DIR / 'config.json').exists() or not (MODEL_DIR / CHECKPOINT).exists():
            raise RuntimeError(f'Missing local checkpoint: {MODEL_DIR}/{CHECKPOINT}')
        if device is None:
            device = 'cuda:0' if torch.cuda.is_available() else 'cpu'
        self.device = device
        self.model = KModel(
            repo_id=REPO_ID,
            config=str(MODEL_DIR / 'config.json'),
            model=str(MODEL_DIR / CHECKPOINT),
        ).to(device).eval()
        self.pipelines = {}
        self._english = None
        log.info('Kokoro loaded on %s', device)

    def _english_g2p(self):
        """English G2P used for Latin words inside Chinese text."""
        if self._english is None:
            from misaki import en, espeak
            try:
                fallback = espeak.EspeakFallback(british=False)
            except Exception as exc:
                # Without espeak, out-of-dictionary words are dropped, not guessed.
                log.warning('espeak fallback unavailable: %s', exc)
                fallback = None
            self._english = en.G2P(trf=False, british=False, fallback=fallback, unk='')
        return self._english

    def english_phonemes(self, text):
        _, tokens = self._english_g2p()(text)
        return ''.join(token.phonemes + (' ' if token.whitespace else '') for token in tokens).strip()

    def _pipeline(self, lang_code):
        pipeline = self.pipelines.get(lang_code)
        if pipeline is None:
            from kokoro import KPipeline
            pipeline = KPipeline(
                lang_code=lang_code, repo_id=REPO_ID, model=self.model, device=self.device,
                en_callable=self.english_phonemes if lang_code == 'z' else None,
            )
            self.pipelines[lang_code] = pipeline
        return pipeline

    @staticmethod
    def speed_schedule(speed):
        def schedule(length):
            if length <= RUSH_THRESHOLD:
                return speed
            return speed * max(.8, 1 - (length - RUSH_THRESHOLD) / 700)
        return schedule

    def generate(self, voice, text, speed=1.0):
        """Return (waveform float32 mono, sample_rate) for one request."""
        info = voice_info(voice)
        pipeline = self._pipeline(info['lang_code'])
        chunks, paragraph = [], None
        for result in pipeline(text, voice=str(VOICES_DIR / f'{voice}.pt'),
                               speed=self.speed_schedule(speed)):
            audio = result.audio.detach().float().cpu().numpy()
            if paragraph is not None and result.text_index != paragraph:
                # Keep a short pause between paragraphs instead of gluing them.
                chunks.append(np.zeros(round(.3 * SAMPLE_RATE), dtype=np.float32))
            paragraph = result.text_index
            chunks.append(audio)
        if not chunks:
            raise RuntimeError('Text produced no speech; use letters, numbers, or Chinese characters')
        return np.concatenate(chunks), SAMPLE_RATE
