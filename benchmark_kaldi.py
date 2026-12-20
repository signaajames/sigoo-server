#!/usr/bin/env python3
"""Compare the original subprocess scorer with the resident optimized scorer."""
import argparse
import json
from pathlib import Path
import subprocess
import tempfile
import time

from kaldi_assessment import PHRASE_BY_ID
from kaldi_service import KaldiService
from live_events import EventHub

ROOT = Path(__file__).resolve().parent
parser = argparse.ArgumentParser()
parser.add_argument('audio', type=Path)
parser.add_argument('--phrase', choices=PHRASE_BY_ID, default='hello')
parser.add_argument('--output', type=Path, default=ROOT / 'benchmarks/latest.json')
args = parser.parse_args()
phrase = PHRASE_BY_ID[args.phrase]
phones = ' '.join(p for s in phrase['syllables'] for p in s['phones'])
with tempfile.TemporaryDirectory(prefix='kaldi-baseline-') as temp:
    began = time.monotonic()
    subprocess.run(['/usr/bin/python3', str(ROOT.parent / 'kaldi-local/gop.py'),
                    str(args.audio.resolve()), phrase['chinese'], '--phones', phones, '--out', temp],
                   check=True, capture_output=True)
    baseline_seconds = time.monotonic() - began
    baseline = json.loads((Path(temp) / 'result.json').read_text())
service = KaldiService(EventHub())
records = []
try:
    for mode in ('score', 'score', 'score', 'both', 'both'):
        job = service.submit(args.audio.read_bytes(), mode, phrase)
        if not job.done.wait(90) or job.status != 'completed':
            raise RuntimeError(job.error or 'Benchmark timed out')
        for old, new in zip(baseline['phones'], job.result['phones'], strict=True):
            assert old['phone'] == new['phone']
            assert abs(old['gop'] - new['gop']) < 1e-4
            assert abs(old['sound_gop'] - new['sound_gop']) < 1e-4
        records.append(dict(mode=mode, timings=job.result['timings'], native=job.result['native'],
                            transcript=job.result.get('transcription')))
finally:
    service.close()
result = dict(audio=str(args.audio.resolve()), baseline_seconds=baseline_seconds, runs=records,
              warm_score_speedup=baseline_seconds / records[2]['timings']['analysis_seconds'],
              score_parity_tolerance=1e-4,
              note='One local audio clip; baseline wall time vs optimized analysis time, excluding HTTP upload and queue wait. Not a general benchmark.')
args.output.parent.mkdir(exist_ok=True, parents=True)
args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n')
print(json.dumps(result, ensure_ascii=False, indent=2))
