"""Resident native inference and detailed, reproducible Kaldi assessment outputs."""
import json
import os
from pathlib import Path
import queue
import re
import signal
import struct
import subprocess
import threading
import time

import numpy as np
import soundfile as sf

from kaldi_assessment import InputError, summarize

ROOT = Path(__file__).resolve().parent


def resolve_kaldi_root():
    if os.environ.get('KALDI_ROOT'):
        return Path(os.environ['KALDI_ROOT']).resolve()
    for candidate in (ROOT / 'vendor/kaldi', ROOT.parent / 'kaldi'):
        if (candidate / 'build/src').is_dir() or (candidate / 'CMakeLists.txt').is_file():
            return candidate.resolve()
    return (ROOT / 'vendor/kaldi').resolve()


def resolve_model_dir():
    if os.environ.get('KALDI_MANDARIN_MODEL'):
        return Path(os.environ['KALDI_MANDARIN_MODEL']).resolve()
    candidates = (
        ROOT / 'models/kaldi/aidatatang_asr/exp/chain/tdnn_1a_sp',
        ROOT.parent / 'kaldi-local/models/aidatatang_asr/exp/chain/tdnn_1a_sp',
    )
    for candidate in candidates:
        if (candidate / 'final.mdl').is_file():
            return candidate.resolve()
    return candidates[0].resolve()


def resolve_mfcc_config(model_dir=None):
    model = Path(model_dir) if model_dir else resolve_model_dir()
    return model.parents[2] / 'conf/mfcc_hires.conf'


KALDI = resolve_kaldi_root()
MODEL = resolve_model_dir()
MFCC_CONFIG = resolve_mfcc_config(MODEL)
WARNING = ('Experimental chain-model GOP, not calibrated against human Mandarin ratings. '
           'Scores are not percentages or reliable pronunciation/tone grades. '
           'Tone labels do not measure a pitch contour.')


class Cancelled(Exception):
    pass


def matrix_data(path):
    """Read the native worker's uncompressed single-record FM/DM Kaldi archive."""
    raw = Path(path).read_bytes()
    position = raw.index(b'\0B') + 2
    token = raw[position:position + 3]
    if token not in (b'FM ', b'DM '):
        raise ValueError('Expected an uncompressed float matrix')
    position += 3
    if raw[position] != 4 or raw[position + 5] != 4:
        raise ValueError('Invalid matrix dimensions')
    rows = struct.unpack_from('<i', raw, position + 1)[0]
    cols = struct.unpack_from('<i', raw, position + 6)[0]
    result = np.frombuffer(raw, dtype='<f4' if token == b'FM ' else '<f8', offset=position + 10)
    if rows <= 0 or cols <= 0 or result.size != rows * cols:
        raise ValueError('Invalid matrix size')
    return result.reshape(rows, cols)


def stop_process(process):
    if process and process.poll() is None:
        try:
            os.killpg(process.pid, signal.SIGTERM)
            process.wait(timeout=2)
        except subprocess.TimeoutExpired:
            os.killpg(process.pid, signal.SIGKILL)
            process.wait(timeout=2)
        except ProcessLookupError:
            pass


class NativeWorker:
    def __init__(self, emit):
        self.emit = emit
        self.process = None
        self.messages = None
        self.callback = None
        self.loads = 0

    def close(self):
        process, self.process = self.process, None
        stop_process(process)
        if process:
            for stream in (process.stdin, process.stdout, process.stderr):
                if stream:
                    stream.close()

    def wait(self, cancel, timeout):
        deadline = time.monotonic() + timeout
        while True:
            if cancel.is_set():
                self.close()
                raise Cancelled('Analysis cancelled')
            if time.monotonic() >= deadline:
                self.close()
                raise InputError('Kaldi timed out; try a shorter recording.')
            try:
                line = self.messages.get(timeout=.1)
                if line is None:
                    self.close()
                    raise RuntimeError('Kaldi native worker exited; the next job will start a fresh worker.')
                return line
            except queue.Empty:
                continue

    def infer(self, wav, folder, mode, cancel, log):
        self.callback = log
        cold = self.process is None or self.process.poll() is not None
        try:
            if cold:
                self.close()
                log('Loading resident CPU model; Kokoro’s GPU worker is independent.')
                env = dict(os.environ, OPENBLAS_NUM_THREADS='1', OMP_NUM_THREADS='1')
                optimized_blas = ROOT / 'vendor/openblas/usr/lib/libopenblas.so'
                if optimized_blas.is_file():
                    # Override BLAS only in this CPU child; never alter host libraries or Kokoro.
                    env['LD_PRELOAD'] = str(optimized_blas)
                    log('Using project-local OpenBLAS (one CPU thread).')
                model_dir = resolve_model_dir()
                mfcc_config = resolve_mfcc_config(model_dir)
                self.process = subprocess.Popen(
                    [str(ROOT / 'build/kaldi-native'), f'--config={mfcc_config}', str(model_dir)],
                    stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                    text=True, bufsize=1, start_new_session=True, env=env)
                messages = self.messages = queue.Queue()
                process = self.process
                def stdout():
                    for line in process.stdout:
                        messages.put(line.rstrip())
                    messages.put(None)
                def stderr():
                    for line in process.stderr:
                        callback = self.callback or self.emit
                        callback(line.rstrip())
                threading.Thread(target=stdout, daemon=True, name='kaldi-protocol').start()
                threading.Thread(target=stderr, daemon=True, name='kaldi-native-logs').start()
                if self.wait(cancel, 60) != 'READY':
                    self.close()
                    raise RuntimeError('Kaldi failed to initialize')
                self.loads += 1
                log('Resident Kaldi model ready.')
            try:
                self.process.stdin.write(f'{wav}\t{folder}\t{mode}\n')
                self.process.stdin.flush()
            except OSError:
                self.close()
                raise RuntimeError('Kaldi worker stopped unexpectedly') from None
            response = self.wait(cancel, 90).split('\t')
            if response[0] != 'DONE' or len(response) < 6:
                self.close()
                raise InputError('Kaldi could not process that recording; see the job log.')
            return dict(cold_start=cold, model_loads=self.loads, worker_pid=self.process.pid,
                        math_backend='OpenBLAS' if (ROOT / 'vendor/openblas/usr/lib/libopenblas.so').is_file() else 'system BLAS',
                        input_frames=int(response[1]), output_frames=int(response[2]),
                        feature_seconds=float(response[3]), inference_seconds=float(response[4]),
                        decode_seconds=float(response[5]))
        finally:
            self.callback = None


class KaldiEngine:
    def __init__(self, emit):
        self.native = NativeWorker(emit)
        self.phone_ids = None
        self.symbol_lock = threading.Lock()

    def ready(self):
        kaldi_root = resolve_kaldi_root()
        model_dir = resolve_model_dir()
        mfcc_config = resolve_mfcc_config(model_dir)
        required = [ROOT / 'build/kaldi-native', model_dir / 'final.mdl', mfcc_config,
                    model_dir / 'tree', model_dir / 'phones.txt', model_dir / 'graph/HCLG.fst',
                    model_dir / 'graph/words.txt', model_dir / 'graph/phones/disambig.int']
        required.extend(kaldi_root / 'build/src/bin' / name for name in (
            'compile-train-graphs-without-lexicon', 'align-compiled-mapped', 'ali-to-phones', 'compute-gop'))
        return all(path.is_file() for path in required)

    def reset_symbols(self):
        with self.symbol_lock:
            self.phone_ids = None

    def close(self):
        self.native.close()

    def load_symbols(self):
        with self.symbol_lock:
            self._load_symbols()

    def _load_symbols(self):
        if self.phone_ids is not None:
            return
        model_dir = resolve_model_dir()
        def load(path):
            return {name: int(number) for name, number in
                    (line.rsplit(maxsplit=1) for line in path.read_text().splitlines())}
        self.phone_ids = load(model_dir / 'phones.txt')
        self.phone_names = {v: k for k, v in self.phone_ids.items()}
        self.words = {v: k for k, v in load(model_dir / 'graph/words.txt').items()}
        self.base_ids = {'<eps>': 0}
        self.base_map = {}
        for number, name in sorted(self.phone_names.items()):
            base = re.sub(r'_[0-4]$', '', name)
            self.base_ids.setdefault(base, len(self.base_ids))
            self.base_map[number] = self.base_ids[base]

    def execute(self, job, progress):
        started = time.monotonic()
        self.load_symbols()
        folder, cancel = job.folder, job.cancel
        stages, commands = {}, []
        log_path = folder / 'kaldi.log'
        log_lock = threading.Lock()
        def log(message):
            with log_lock:
                with log_path.open('a') as stream:
                    stream.write(message + '\n')
            progress(message)
        kaldi_root = resolve_kaldi_root()
        model_dir = resolve_model_dir()
        def run(name, *args, timeout=25):
            if cancel.is_set():
                raise Cancelled('Analysis cancelled')
            found = list((kaldi_root / 'build/src').glob(f'*/{name}'))
            binary = str(found[0]) if found else name
            command = [binary, *map(str, args)]
            began = time.monotonic()
            log(f'[{name}] Starting')
            process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                text=True, start_new_session=True, env=dict(os.environ, OPENBLAS_NUM_THREADS='1', OMP_NUM_THREADS='1'))
            def pump():
                for line in process.stdout:
                    log(line.rstrip())
            reader = threading.Thread(target=pump, daemon=True)
            reader.start()
            try:
                while process.poll() is None:
                    if cancel.is_set():
                        raise Cancelled('Analysis cancelled')
                    if time.monotonic() - began > timeout:
                        raise InputError(f'{name} timed out')
                    try:
                        process.wait(timeout=.02)
                    except subprocess.TimeoutExpired:
                        pass
                if process.returncode:
                    raise InputError(f'{name} failed; inspect the full job log.')
            finally:
                stop_process(process)
                reader.join(timeout=3)
                process.stdout.close()
                elapsed = time.monotonic() - began
                stages[name] = round(stages.get(name, 0) + elapsed, 4)
                commands.append(dict(command=command, seconds=round(elapsed, 4), returncode=process.returncode))
                (folder / 'commands.json').write_text(json.dumps(commands, ensure_ascii=False, indent=2))
        progress('Converting uploaded audio to 16 kHz mono PCM.', stage='audio')
        run('ffmpeg', '-nostdin', '-v', 'error', '-y', '-i', folder / 'input.audio', '-t', '19',
            '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', folder / 'audio.wav', timeout=15)
        audio, sample_rate = sf.read(folder / 'audio.wav', dtype='float32')
        duration = len(audio) / sample_rate
        if duration < .45 or duration > 18:
            raise InputError('Record between 0.45 and 18 seconds, including the whole phrase.')
        rms = float(np.sqrt(np.mean(audio ** 2)))
        peak = float(np.max(np.abs(audio)))
        active = float(np.mean(np.abs(audio) > 150 / 32768))
        clipping = float(np.mean(np.abs(audio) >= 32700 / 32768))
        quality = dict(rms=rms, rms_dbfs=round(20 * np.log10(max(rms, 1e-10)), 2),
                       peak=peak, active_sample_fraction=active, clipped_sample_fraction=clipping)
        if rms < .0015 or peak < .012 or active < .006:
            raise InputError('I could barely hear that. Move closer to the microphone and try again.')
        progress('Running the shared neural network.', stage='inference')
        native_started = time.monotonic()
        native = self.native.infer(folder / 'audio.wav', folder, job.mode, cancel, log)
        stages['native_total'] = round(time.monotonic() - native_started, 4)
        result = dict(experimental=True, warning=WARNING, mode=job.mode,
                      duration_seconds=round(duration, 4), audio_quality=quality,
                      audio_note='The recording clipped; move farther from the microphone.' if clipping > .01
                          else 'The recording is quiet; moving closer may help.' if rms < .008 else None,
                      native=native, model=dict(name='DataTang Mandarin TDNN chain',
                          directory=str(model_dir), sample_rate=16000, feature_dim=40,
                          frame_shift_seconds=.01, output_frame_shift_seconds=.03,
                          frame_subsampling_factor=3, inference='Resident CPU; both heads in one computation'))
        if job.mode != 'score':
            ids = list(map(int, (folder / 'word-ids.txt').read_text().split()[1:]))
            words = [self.words[number] for number in ids]
            result['transcription'] = dict(text=''.join(words), words=words, word_ids=ids,
                                           constrained_to_expected_phrase=False)
            (folder / 'transcript.txt').write_text(''.join(words) + '\n')
        if job.mode != 'transcribe':
            phrase = job.reference
            expected = [p for syllable in phrase['syllables'] for p in syllable['phones']]
            invalid = [p for p in expected if p not in self.phone_ids or self.phone_ids[p] in (0, 1, 2)]
            if invalid:
                raise InputError(f'Unsupported reference phones: {invalid}')
            (folder / 'reference.json').write_text(json.dumps(phrase, ensure_ascii=False, indent=2))
            (folder / 'word-reference.txt').write_text('recording 1\n')
            (folder / 'phone-reference.txt').write_text('recording.0 ' + ' '.join(str(self.phone_ids[p]) for p in expected) + '\n')
            for filename, mapping in [('phone-map.txt', {i: i for i in self.phone_names}),
                                       ('sound-phone-map.txt', self.base_map)]:
                (folder / filename).write_text(''.join(f'{i} {mapping[i]}\n' for i in sorted(mapping) if i))
            progress('Aligning the expected phones to your recording.', stage='alignment')
            run('compile-train-graphs-without-lexicon',
                f'--read-disambig-syms={model_dir}/graph/phones/disambig.int', model_dir / 'tree', model_dir / 'final.mdl',
                f'ark:{folder}/word-reference.txt', f'ark:{folder}/phone-reference.txt', f'ark:{folder}/graphs.ark')
            run('align-compiled-mapped', '--transition-scale=0', '--self-loop-scale=0', '--acoustic-scale=1',
                '--beam=30', '--retry-beam=100', model_dir / 'final.mdl', f'ark:{folder}/graphs.ark',
                f'ark:{folder}/chain.ark', f'ark,t:{folder}/alignment.txt')
            run('ali-to-phones', '--per-frame=true', model_dir / 'final.mdl', f'ark:{folder}/alignment.txt',
                f'ark,t:{folder}/phone-alignment.txt')
            run('ali-to-phones', '--ctm-output=true', '--frame-shift=0.03', model_dir / 'final.mdl',
                f'ark:{folder}/alignment.txt', folder / 'phones.ctm')
            progress('Computing tone-sensitive and tone-merged GOP.', stage='gop')
            for mapping, output, feature in [('phone-map.txt', 'gop.txt', 'phone-features.txt'),
                                              ('sound-phone-map.txt', 'sound-gop.txt', 'sound-features.txt')]:
                run('compute-gop', f'--phone-map={folder}/{mapping}', '--skip-phones-string=0:1:2',
                    model_dir / 'final.mdl', f'ark:{folder}/alignment.txt', f'ark:{folder}/phone-alignment.txt',
                    f'ark:{folder}/xent.ark', f'ark,t:{folder}/{output}', f'ark,t:{folder}/{feature}')
            segments = []
            for line in (folder / 'phones.ctm').read_text().splitlines():
                _, _, start, length, phone = line.split()
                if int(phone) not in (0, 1, 2):
                    segments.append(dict(phone=self.phone_names[int(phone)], phone_id=int(phone),
                                         start_seconds=float(start), duration_seconds=float(length)))
            def scores(filename):
                return [(int(p), float(s)) for p, s in re.findall(r'\[\s*(\d+)\s+([^\s\]]+)\s*\]',
                                                               (folder / filename).read_text())]
            gop, sounds = scores('gop.txt'), scores('sound-gop.txt')
            rows = re.findall(r'(\S+)\s+\[([^\]]+)\]', (folder / 'phone-features.txt').read_text())
            if not (len(segments) == len(expected) == len(gop) == len(sounds) == len(rows)):
                raise InputError('The phone alignment was incomplete; try the entire phrase again.')
            full_features = []
            for index, (segment, (phone_id, gop_score), (base_id, sound_score), (key, values)) in enumerate(zip(segments, gop, sounds, rows)):
                if segment['phone'] != expected[index] or phone_id != segment['phone_id'] or base_id != self.base_map[phone_id]:
                    raise InputError('The alignment did not match the supplied reference.')
                vector = np.fromstring(values, sep=' ')
                count = (len(vector) - 1) // 2
                lpp = vector[1:count + 1]
                candidates = [i for i in range(count) if i not in (0, 1, 2)]
                ranked = sorted(candidates, key=lambda i: lpp[i], reverse=True)
                base = re.sub(r'_[0-4]$', '', segment['phone'])
                tones = [i for i in candidates if re.sub(r'_[0-4]$', '', self.phone_names[i]) == base]
                segment.update(gop=gop_score, sound_gop=sound_score, tone_gop=None,
                               top_acoustic_phones=[self.phone_names[i] for i in ranked[:5]],
                               acoustic_alternatives=[dict(phone=self.phone_names[i], log_posterior=float(lpp[i]),
                                   log_posterior_gap=float(lpp[phone_id] - lpp[i])) for i in ranked[:5]])
                if '_' in segment['phone'] and tones:
                    best = max(tones, key=lambda i: lpp[i])
                    segment.update(tone_gop=float(lpp[phone_id] - lpp[best]), preferred_tone_phone=self.phone_names[best])
                full_features.append(dict(segment=index, key=key, phone_ids=list(range(count)),
                    log_phone_posteriors=[float(v) if np.isfinite(v) else None for v in lpp],
                    log_posterior_ratios=[float(v) if np.isfinite(v) else None for v in vector[count + 1:]]))
            if not all(np.isfinite(s['gop']) and np.isfinite(s['sound_gop']) and (s['tone_gop'] is None or np.isfinite(s['tone_gop'])) for s in segments):
                raise InputError('The model produced an unusable score; try a clearer recording.')
            result.update(summarize(dict(phones=segments, duration_seconds=duration), phrase))
            result.update(phones=segments, expected_text=phrase['chinese'], reference=phrase,
                          phone_features=full_features, phone_symbols=self.phone_names,
                          sound_phone_symbols={v: k for k, v in self.base_ids.items()},
                          transition_alignment=list(map(int, (folder / 'alignment.txt').read_text().split()[1:])),
                          frame_phone_alignment=list(map(int, (folder / 'phone-alignment.txt').read_text().split()[1:])))
        result['timings'] = dict(stages=stages, analysis_seconds=round(time.monotonic() - started, 4))
        result['timings']['real_time_factor'] = round(result['timings']['analysis_seconds'] / duration, 4)
        result['matrices'] = {
            'features': dict(rows=native['input_frames'], columns=40, value_type='MFCC', frame_shift_seconds=.01),
            'chain': dict(rows=native['output_frames'], columns=4416, value_type='chain logits', frame_shift_seconds=.03),
            'xent': dict(rows=native['output_frames'], columns=4416, value_type='log-softmax', frame_shift_seconds=.03)}
        log('Analysis finished. Raw neural outputs, scores, alignments, references, commands, and logs are retained for download.')
        return result
