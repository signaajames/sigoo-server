"""Local NLLB-200 (distilled 600M) text translation, run inside a ProcessModel worker."""
import json
from pathlib import Path
import re
import time

ROOT = Path(__file__).resolve().parent
MODEL_DIR = ROOT / 'model-nllb-600m'
REPO_ID = 'facebook/nllb-200-distilled-600M'
MAX_CHARACTERS = 2000
BATCH_SIZE = 16

# Friendly names for the languages most likely to be used here. Every other
# NLLB-200 code (all 202 of them) is still accepted by the API.
COMMON_LANGUAGES = {
    'zho_Hans': 'Chinese (Simplified)', 'zho_Hant': 'Chinese (Traditional)', 'yue_Hant': 'Cantonese',
    'eng_Latn': 'English', 'jpn_Jpan': 'Japanese', 'kor_Hang': 'Korean', 'spa_Latn': 'Spanish',
    'fra_Latn': 'French', 'deu_Latn': 'German', 'ita_Latn': 'Italian', 'por_Latn': 'Portuguese',
    'rus_Cyrl': 'Russian', 'ukr_Cyrl': 'Ukrainian', 'pol_Latn': 'Polish', 'nld_Latn': 'Dutch',
    'swe_Latn': 'Swedish', 'tur_Latn': 'Turkish', 'arb_Arab': 'Arabic', 'heb_Hebr': 'Hebrew',
    'hin_Deva': 'Hindi', 'ben_Beng': 'Bengali', 'urd_Arab': 'Urdu', 'pes_Arab': 'Persian',
    'vie_Latn': 'Vietnamese', 'tha_Thai': 'Thai', 'ind_Latn': 'Indonesian', 'zsm_Latn': 'Malay',
    'tgl_Latn': 'Tagalog', 'ell_Grek': 'Greek', 'ces_Latn': 'Czech', 'ron_Latn': 'Romanian',
    'hun_Latn': 'Hungarian', 'fin_Latn': 'Finnish', 'dan_Latn': 'Danish', 'nob_Latn': 'Norwegian',
}
# Scripts written without spaces between sentences.
UNSPACED = ('zho_', 'yue_', 'jpn_', 'tha_', 'mya_', 'khm_', 'lao_', 'bod_')


_LANG_CACHE = {'path': None, 'mtime': None, 'codes': []}


def language_codes():
    """Read the codes from the tokenizer files without importing transformers."""
    path = MODEL_DIR / 'special_tokens_map.json'
    try:
        mtime = path.stat().st_mtime_ns
    except OSError:
        _LANG_CACHE.update(path=path, mtime=None, codes=[])
        return []
    if _LANG_CACHE['path'] == path and _LANG_CACHE['mtime'] == mtime:
        return list(_LANG_CACHE['codes'])
    try:
        special = json.loads(path.read_text())
    except (OSError, ValueError):
        return []
    tokens = special.get('additional_special_tokens', [])
    codes = sorted({token if isinstance(token, str) else token.get('content') for token in tokens} - {None})
    _LANG_CACHE.update(path=path, mtime=mtime, codes=codes)
    return list(codes)


def languages():
    codes = language_codes()
    common = [dict(code=code, name=name) for code, name in COMMON_LANGUAGES.items() if code in codes]
    others = [dict(code=code, name=code) for code in codes if code not in COMMON_LANGUAGES]
    return common + others


# Break after CJK sentence punctuation (plus closing quotes), or after Latin
# .!?; followed by whitespace. Commas never split.
_BOUNDARY = re.compile(r'(?<=[。！？；…][”’」』）)])|(?<=[。！？；])(?![”’」』）)。！？；…])|(?<=[.!?;][\"\')\]])\s+|(?<=[.!?;])\s+')


def split_text(text):
    """Split into paragraphs of sentences; NLLB is trained on single sentences."""
    return [[part.strip() for part in _BOUNDARY.split(line) if part and part.strip()]
            for line in text.splitlines()]


_FULL_WIDTH = str.maketrans({',': '，', '.': '。', '!': '！', '?': '？', ':': '：', ';': '；'})
_CJK = r'[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]'
_ASCII_AFTER_CJK = re.compile(rf'(?<={_CJK})[,.!?:;](?=\s*(?:{_CJK}|$))\s*')


def full_width_punctuation(text):
    """NLLB writes ASCII punctuation in Chinese/Japanese; use full-width marks after CJK text."""
    return _ASCII_AFTER_CJK.sub(lambda match: match.group().strip().translate(_FULL_WIDTH), text)


class Translator:
    def __init__(self, model_dir=MODEL_DIR):
        import torch
        from transformers import AutoModelForSeq2SeqLM, AutoTokenizer
        if not (Path(model_dir) / 'config.json').exists():
            raise RuntimeError(f'Missing local checkpoint: {Path(model_dir).name}/')
        self.device = 'cuda:0' if torch.cuda.is_available() else 'cpu'
        dtype = torch.float16 if self.device.startswith('cuda') else torch.float32
        started = time.monotonic()
        self.tokenizer = AutoTokenizer.from_pretrained(model_dir)
        self.model = AutoModelForSeq2SeqLM.from_pretrained(model_dir, dtype=dtype).to(self.device).eval()
        print(f'NLLB-200 loaded on {self.device} ({dtype}) in {time.monotonic() - started:.1f}s', flush=True)

    def _translate(self, sentences, source, target, beams):
        self.tokenizer.src_lang = source
        output = []
        for start in range(0, len(sentences), BATCH_SIZE):
            batch = sentences[start:start + BATCH_SIZE]
            inputs = self.tokenizer(batch, return_tensors='pt', padding=True, truncation=True, max_length=400).to(self.device)
            longest = int(inputs['attention_mask'].sum(1).max())
            generated = self.model.generate(
                **inputs, forced_bos_token_id=self.tokenizer.convert_tokens_to_ids(target),
                num_beams=beams, max_new_tokens=min(512, longest * 3 + 16))
            output += self.tokenizer.batch_decode(generated, skip_special_tokens=True)
        return output

    def generate(self, text, source, target, beams=4):
        started = time.monotonic()
        paragraphs = split_text(text)
        sentences = [sentence for paragraph in paragraphs for sentence in paragraph]
        translated = iter(self._translate(sentences, source, target, beams)) if sentences else iter(())
        joiner = '' if target.startswith(UNSPACED) else ' '
        segments, lines = [], []
        for paragraph in paragraphs:
            parts = []
            for sentence in paragraph:
                result = next(translated).strip()
                if target.startswith(('zho_', 'yue_', 'jpn_')):
                    result = full_width_punctuation(result)
                segments.append(dict(source=sentence, translation=result))
                parts.append(result)
            lines.append(joiner.join(parts))
        return dict(translation='\n'.join(lines).strip(), segments=segments, device=self.device,
                    elapsed_seconds=round(time.monotonic() - started, 3))


def load_translator():
    return Translator()
