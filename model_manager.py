"""One-click model and native component installer with live progress via SSE."""
from datetime import datetime, timezone
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
import urllib.request

import kaldi_engine
import kokoro_tts
import translation

KALDI_MODEL_URL = 'https://kaldi-asr.org/models/10/0010_aidatatang_asr.tar.gz'
KALDI_GIT_URL = 'https://github.com/kaldi-asr/kaldi.git'
KALDI_COMMIT = 'e02e35f0254bb033fab73d1df99fc34123e31d56'
KALDI_TARGETS = [
    'online2-wav-nnet3-latgen-faster', 'lattice-best-path', 'lattice-to-ctm-conf',
    'compute-mfcc-feats', 'compute-kaldi-pitch-feats', 'compute-gop', 'nnet3-compute',
    'nnet3-copy', 'nnet3-am-copy', 'nnet3-am-info', 'compile-train-graphs-without-lexicon',
    'align-compiled-mapped', 'ali-to-phones', 'copy-matrix',
]


class InstallCancelled(Exception):
    pass


def _dir_size_bytes(path: Path) -> int:
    if not path.exists():
        return 0
    if path.is_file():
        try:
            return path.stat().st_size
        except OSError:
            return 0
    total = 0
    for item in path.rglob('*'):
        if item.is_file() and not item.is_symlink():
            try:
                total += item.stat().st_size
            except OSError:
                pass
    return total


def _is_within(path: Path, parent: Path) -> bool:
    try:
        path.resolve().relative_to(parent.resolve())
        return True
    except ValueError:
        return False


def _safe_extract_tar(tar: tarfile.TarFile, dest: Path, cancel: threading.Event):
    base = dest.resolve()
    members = tar.getmembers()
    for index, member in enumerate(members):
        if cancel.is_set():
            raise InstallCancelled('Installation cancelled')
        target = (dest / member.name).resolve()
        if not _is_within(target, base) and target != base:
            raise RuntimeError(f'Unsafe archive member path: {member.name}')
        if member.issym() or member.islnk():
            link_target = (target.parent / member.linkname).resolve()
            if not _is_within(link_target, base) and link_target != base:
                raise RuntimeError(f'Unsafe archive symlink: {member.name}')
        tar.extract(member, dest)
        if index % 50 == 0 and cancel.is_set():
            raise InstallCancelled('Installation cancelled')


def _find_library(names):
    search_dirs = [
        Path('/usr/lib'),
        Path('/usr/lib64'),
        Path('/usr/lib/x86_64-linux-gnu'),
        Path('/usr/lib/aarch64-linux-gnu'),
        Path('/usr/local/lib'),
    ]
    for directory in search_dirs:
        if not directory.is_dir():
            continue
        for name in names:
            candidate = directory / name
            if candidate.exists():
                return str(candidate)
    return None


class ModelManager:
    """Manages installation, verification, and removal of Sigoo Server components."""

    def __init__(self, hub, root: Path, *, on_change=None, before_remove=None, installers=None):
        self.hub = hub
        self.root = Path(root).resolve()
        self.on_change = on_change
        self.before_remove = before_remove
        self.installers = installers or {}
        self.lock = threading.RLock()
        self.tasks = {}
        self.active_cancel = {}
        self.active_threads = {}
        self.removing = set()
        self.stopped = False

    def _publish(self, message, component_id=None, level='INFO', kind='setup', **data):
        self.hub.publish(
            message,
            source='setup',
            level=level,
            kind=kind,
            component_id=component_id,
            **data,
        )

    def _update_task(self, component_id, **fields):
        with self.lock:
            task = self.tasks.setdefault(component_id, {
                'state': 'idle',
                'progress': None,
                'stage': '',
                'downloaded_bytes': 0,
                'total_bytes': 0,
                'error': None,
                'updated_at': None,
            })
            task.update(fields)
            task['updated_at'] = datetime.now(timezone.utc).isoformat()
            snapshot = dict(task)
        self._publish(
            fields.get('stage') or f'{component_id}: {snapshot["state"]}',
            component_id=component_id,
            state=snapshot['state'],
            progress=snapshot['progress'],
            level='ERROR' if snapshot['state'] == 'failed' else 'INFO',
        )
        return snapshot

    def _kokoro_status(self):
        model_dir = kokoro_tts.MODEL_DIR
        checkpoint = model_dir / kokoro_tts.CHECKPOINT
        config = model_dir / 'config.json'
        voices_dir = kokoro_tts.VOICES_DIR
        voices = list(voices_dir.glob('*.pt')) if voices_dir.is_dir() else []
        installed = checkpoint.is_file() and config.is_file() and len(voices) > 0
        return {
            'id': 'kokoro',
            'name': 'Kokoro-82M',
            'category': 'speech',
            'kind': 'model',
            'sigoo_feature': 'Word & sentence pronunciation (/tts)',
            'description': 'Chinese and English neural speech synthesis with 103 built-in voices.',
            'source': 'hexgrad/Kokoro-82M-v1.1-zh',
            'license': 'Apache 2.0',
            'estimated_bytes': 385 * 1024 * 1024,
            'installed': installed,
            'disk_bytes': _dir_size_bytes(model_dir) if model_dir.exists() else 0,
            'path': str(model_dir),
            'external': not _is_within(model_dir, self.root),
            'removable': _is_within(model_dir, self.root) and model_dir.exists(),
            'storage_label': 'Local' if _is_within(model_dir, self.root) else 'Shared',
            'removable_note': None if _is_within(model_dir, self.root) else 'Stored outside this server directory. Remove it manually from its folder if needed.',
            'details': f'{len(voices)} voices' if installed else 'Not downloaded',
            'requirements': [],
        }

    def _nllb_status(self):
        model_dir = translation.MODEL_DIR
        has_weights = (model_dir / 'pytorch_model.bin').is_file() or (model_dir / 'model.safetensors').is_file()
        installed = (model_dir / 'config.json').is_file() and (model_dir / 'special_tokens_map.json').is_file() and has_weights
        langs = len(translation.language_codes()) if installed else 0
        return {
            'id': 'nllb',
            'name': 'NLLB-200',
            'category': 'translation',
            'kind': 'model',
            'sigoo_feature': 'Offline fallback translation (/translate)',
            'description': 'Offline neural translation across 202 languages.',
            'source': 'facebook/nllb-200-distilled-600M',
            'license': 'CC-BY-NC 4.0',
            'estimated_bytes': 2460 * 1024 * 1024,
            'installed': installed,
            'disk_bytes': _dir_size_bytes(model_dir) if model_dir.exists() else 0,
            'path': str(model_dir),
            'external': not _is_within(model_dir, self.root),
            'removable': _is_within(model_dir, self.root) and model_dir.exists(),
            'storage_label': 'Local' if _is_within(model_dir, self.root) else 'Shared',
            'removable_note': None if _is_within(model_dir, self.root) else 'Stored outside this server directory. Remove it manually from its folder if needed.',
            'details': f'{langs} languages' if installed else 'Not downloaded',
            'requirements': [],
        }

    def _kaldi_model_status(self):
        model_dir = kaldi_engine.resolve_model_dir()
        mfcc_conf = model_dir.parents[2] / 'conf/mfcc_hires.conf' if len(model_dir.parents) >= 3 else Path('/nonexistent')
        required = [
            model_dir / 'final.mdl', mfcc_conf, model_dir / 'tree',
            model_dir / 'phones.txt', model_dir / 'graph/HCLG.fst',
            model_dir / 'graph/words.txt', model_dir / 'graph/phones/disambig.int',
        ]
        installed = all(p.is_file() for p in required)
        managed_root = self.root / 'models/kaldi/aidatatang_asr'
        disk_target = model_dir.parents[2] if installed and len(model_dir.parents) >= 3 else managed_root
        external = installed and not _is_within(disk_target, self.root)
        details = 'Scoring & search' if installed else 'Not downloaded'
        removable_note = (
            'Stored outside this server folder to share disk space. Delete it from its folder if you want to remove it.'
            if external else None
        )
        return {
            'id': 'kaldi_model',
            'name': 'Mandarin Acoustic Model',
            'category': 'kaldi',
            'kind': 'model',
            'sigoo_feature': 'Speaking practice & voice search (/kaldi/score)',
            'description': 'Mandarin acoustic model for pronunciation scoring and local voice search.',
            'source': 'kaldi-asr.org/models/m10',
            'license': 'Apache 2.0',
            'estimated_bytes': 245 * 1024 * 1024,
            'installed': installed,
            'disk_bytes': _dir_size_bytes(disk_target) if disk_target.exists() else 0,
            'path': str(disk_target if installed else managed_root),
            'external': external,
            'removable': (not external) and managed_root.exists(),
            'storage_label': 'Shared' if external else 'Local',
            'removable_note': removable_note,
            'details': details,
            'requirements': [],
        }

    def _kaldi_engine_status(self):
        kaldi_root = kaldi_engine.resolve_kaldi_root()
        native_bin = self.root / 'build/kaldi-native'
        cli_bins = [
            kaldi_root / 'build/src/bin' / name
            for name in ('compile-train-graphs-without-lexicon', 'align-compiled-mapped', 'ali-to-phones', 'compute-gop')
        ]
        installed = native_bin.is_file() and all(p.is_file() for p in cli_bins)
        missing_tools = [t for t in ('git', 'cmake', 'ninja', 'g++') if not shutil.which(t)]
        external = kaldi_root.exists() and not _is_within(kaldi_root, self.root)
        has_blas = (self.root / 'vendor/openblas/usr/lib/libopenblas.so').is_file()
        blas_label = 'OpenBLAS' if has_blas else 'system BLAS'
        if installed:
            details = 'Shared build' if external else 'Local CPU'
        elif missing_tools:
            details = f'Needs: {", ".join(missing_tools)}'
        else:
            details = 'Ready to build (5–15 min once)'
        removable_note = (
            f'Runs on {blas_label}. Removing deletes only the server binary; your shared Kaldi checkout stays untouched.'
            if external else f'Runs locally on {blas_label}.'
        )
        return {
            'id': 'kaldi_engine',
            'name': 'Kaldi CPU Engine',
            'category': 'kaldi',
            'kind': 'build',
            'sigoo_feature': 'Resident inference worker for Kaldi',
            'description': 'Runs pronunciation scoring and voice search locally on CPU.',
            'source': 'github.com/kaldi-asr/kaldi',
            'license': 'Apache 2.0',
            'estimated_bytes': 120 * 1024 * 1024,
            'installed': installed,
            'disk_bytes': _dir_size_bytes(native_bin) + (_dir_size_bytes(self.root / 'vendor/kaldi') if (self.root / 'vendor/kaldi').exists() else 0),
            'path': str(native_bin),
            'external': external,
            'removable': native_bin.exists() or (self.root / 'vendor/kaldi').exists(),
            'storage_label': 'Shared toolchain' if external else 'Local',
            'removable_note': removable_note,
            'details': details,
            'requirements': missing_tools,
        }

    def components(self):
        builders = [
            self._kokoro_status,
            self._nllb_status,
            self._kaldi_model_status,
            self._kaldi_engine_status,
        ]
        items = []
        with self.lock:
            for build in builders:
                info = build()
                task = self.tasks.get(info['id'])
                if task:
                    info['task'] = dict(task)
                else:
                    info['task'] = {
                        'state': 'idle',
                        'progress': 100 if info['installed'] else 0,
                        'stage': '',
                        'downloaded_bytes': 0,
                        'total_bytes': 0,
                        'error': None,
                        'updated_at': None,
                    }
                items.append(info)
        return items

    def get_component(self, component_id):
        for item in self.components():
            if item['id'] == component_id:
                return item
        return None

    def verify_component(self, component_id: str):
        """Read-only file integrity check. Never downloads or modifies disk."""
        info = self.get_component(component_id)
        if info is None:
            raise KeyError(f'Unknown component: {component_id}')

        def nonempty(path: Path) -> bool:
            try:
                return path.is_file() and path.stat().st_size > 0
            except OSError:
                return False

        checked = 0
        missing = []

        if component_id == 'kokoro':
            model_dir = kokoro_tts.MODEL_DIR
            for rel in (kokoro_tts.CHECKPOINT, 'config.json'):
                if nonempty(model_dir / rel):
                    checked += 1
                else:
                    missing.append(rel)
            voices = [p for p in kokoro_tts.VOICES_DIR.glob('*.pt') if nonempty(p)] if kokoro_tts.VOICES_DIR.is_dir() else []
            if voices:
                checked += len(voices)
            else:
                missing.append('voices/*.pt')
        elif component_id == 'nllb':
            model_dir = translation.MODEL_DIR
            for rel in ('config.json', 'special_tokens_map.json'):
                if nonempty(model_dir / rel):
                    checked += 1
                else:
                    missing.append(rel)
            if nonempty(model_dir / 'pytorch_model.bin') or nonempty(model_dir / 'model.safetensors'):
                checked += 1
            else:
                missing.append('model weights')
            for rel in ('tokenizer.json', 'sentencepiece.bpe.model', 'tokenizer_config.json'):
                if nonempty(model_dir / rel):
                    checked += 1
                else:
                    missing.append(rel)
        elif component_id == 'kaldi_model':
            model_dir = kaldi_engine.resolve_model_dir()
            mfcc_conf = model_dir.parents[2] / 'conf/mfcc_hires.conf' if len(model_dir.parents) >= 3 else Path('/nonexistent')
            checks = [
                ('final.mdl', model_dir / 'final.mdl'),
                ('conf/mfcc_hires.conf', mfcc_conf),
                ('tree', model_dir / 'tree'),
                ('phones.txt', model_dir / 'phones.txt'),
                ('graph/HCLG.fst', model_dir / 'graph/HCLG.fst'),
                ('graph/words.txt', model_dir / 'graph/words.txt'),
                ('graph/phones/disambig.int', model_dir / 'graph/phones/disambig.int'),
            ]
            for label, path in checks:
                if nonempty(path):
                    checked += 1
                else:
                    missing.append(label)
        elif component_id == 'kaldi_engine':
            kaldi_root = kaldi_engine.resolve_kaldi_root()
            checks = [('kaldi-native', self.root / 'build/kaldi-native')]
            for name in ('compile-train-graphs-without-lexicon', 'align-compiled-mapped', 'ali-to-phones', 'compute-gop'):
                checks.append((name, kaldi_root / 'build/src/bin' / name))
            for label, path in checks:
                if nonempty(path):
                    checked += 1
                else:
                    missing.append(label)

        ok = len(missing) == 0 and checked > 0
        summary = (
            f'{info["name"]}: {checked} files intact'
            if ok
            else f'{info["name"]}: missing {", ".join(missing[:3])}'
        )
        return {
            'id': component_id,
            'name': info['name'],
            'ok': ok,
            'external': info['external'],
            'checked_files': checked,
            'missing_files': missing,
            'summary': summary,
        }

    def start_install(self, component_id: str):
        info = self.get_component(component_id)
        if info is None:
            raise KeyError(f'Unknown component: {component_id}')
        with self.lock:
            if self.stopped:
                raise RuntimeError('Server is shutting down')
            if component_id in self.removing:
                raise RuntimeError('Wait for component removal to finish')
            current = self.tasks.get(component_id)
            if current and current.get('state') in ('downloading', 'building', 'extracting'):
                return dict(current)
            cancel = threading.Event()
            self.active_cancel[component_id] = cancel
            initial_state = 'building' if info['kind'] == 'build' else 'downloading'
            self._update_task(
                component_id,
                state=initial_state,
                progress=0,
                stage='Starting…',
                downloaded_bytes=0,
                total_bytes=info['estimated_bytes'],
                error=None,
            )
            thread = threading.Thread(
                target=self._run_install,
                args=(component_id, cancel),
                daemon=True,
                name=f'setup-{component_id}',
            )
            self.active_threads[component_id] = thread
            thread.start()
            return dict(self.tasks[component_id])

    def cancel_install(self, component_id: str):
        with self.lock:
            cancel = self.active_cancel.get(component_id)
            if not cancel:
                return False
            cancel.set()
            self._update_task(component_id, stage='Cancelling…')
            return True

    def remove_component(self, component_id: str):
        info = self.get_component(component_id)
        if info is None:
            raise KeyError(f'Unknown component: {component_id}')
        with self.lock:
            current = self.tasks.get(component_id)
            if current and current.get('state') in ('downloading', 'building', 'extracting'):
                raise RuntimeError('Wait for or cancel the active installation first')
            if component_id in self.removing:
                raise RuntimeError('Removal is already in progress')
            if info['external'] and component_id != 'kaldi_engine':
                raise RuntimeError('Cannot delete external model directory outside this repository')
            self.removing.add(component_id)
        try:
            if self.before_remove:
                self.before_remove(component_id)
            if component_id == 'kokoro':
                target = kokoro_tts.MODEL_DIR
                if _is_within(target, self.root) and target.exists():
                    shutil.rmtree(target)
            elif component_id == 'nllb':
                target = translation.MODEL_DIR
                if _is_within(target, self.root) and target.exists():
                    shutil.rmtree(target)
            elif component_id == 'kaldi_model':
                target = self.root / 'models/kaldi'
                if _is_within(target, self.root) and target.exists():
                    shutil.rmtree(target)
            elif component_id == 'kaldi_engine':
                for path in (self.root / 'build/kaldi-native', self.root / 'vendor/kaldi'):
                    if _is_within(path, self.root) and path.exists():
                        if path.is_dir():
                            shutil.rmtree(path)
                        else:
                            path.unlink()
            self._update_task(component_id, state='idle', progress=0, stage='Removed', error=None, downloaded_bytes=0)
            if self.on_change:
                self.on_change(component_id)
            return self.get_component(component_id)
        finally:
            with self.lock:
                self.removing.discard(component_id)

    def _run_install(self, component_id: str, cancel: threading.Event):
        try:
            custom = self.installers.get(component_id)
            if custom is not None:
                custom(component_id, cancel, self._progress_cb(component_id))
            elif component_id == 'kokoro':
                self._download_hf(
                    component_id,
                    repo_id=kokoro_tts.REPO_ID,
                    local_dir=kokoro_tts.MODEL_DIR,
                    allow_patterns=['*.json', '*.pth', 'voices/*.pt'],
                    cancel=cancel,
                )
            elif component_id == 'nllb':
                self._download_hf(
                    component_id,
                    repo_id=translation.REPO_ID,
                    local_dir=translation.MODEL_DIR,
                    allow_patterns=[
                        'config.json', 'generation_config.json', 'pytorch_model.bin',
                        'sentencepiece.bpe.model', 'special_tokens_map.json',
                        'tokenizer.json', 'tokenizer_config.json',
                    ],
                    cancel=cancel,
                )
            elif component_id == 'kaldi_model':
                self._download_kaldi_model(cancel)
            elif component_id == 'kaldi_engine':
                self._build_kaldi_engine(cancel)
            if cancel.is_set():
                raise InstallCancelled('Installation cancelled')
            if self.on_change:
                self.on_change(component_id)
            self._update_task(component_id, state='completed', progress=100, stage='Installed and ready', error=None)
        except InstallCancelled as exc:
            self._update_task(component_id, state='cancelled', stage=str(exc), error=None)
        except Exception as exc:
            self._update_task(component_id, state='failed', stage='Installation failed', error=str(exc)[:600])
        finally:
            with self.lock:
                self.active_cancel.pop(component_id, None)
                self.active_threads.pop(component_id, None)

    def _progress_cb(self, component_id):
        def report(progress=None, stage='', downloaded_bytes=None, total_bytes=None, state=None):
            fields = {}
            if progress is not None:
                fields['progress'] = max(0, min(100, round(progress, 1)))
            if stage:
                fields['stage'] = stage
            if downloaded_bytes is not None:
                fields['downloaded_bytes'] = int(downloaded_bytes)
            if total_bytes is not None:
                fields['total_bytes'] = int(total_bytes)
            if state:
                fields['state'] = state
            self._update_task(component_id, **fields)
        return report

    def _download_hf(self, component_id: str, *, repo_id: str, local_dir: Path, allow_patterns: list[str], cancel: threading.Event):
        from fnmatch import fnmatch
        from huggingface_hub import HfApi, hf_hub_download

        report = self._progress_cb(component_id)
        report(progress=1, stage=f'Fetching file list from {repo_id}…')
        api = HfApi()
        info = api.repo_info(repo_id=repo_id, files_metadata=True)
        files = []
        for sibling in info.siblings or []:
            name = sibling.rfilename
            if any(fnmatch(name, pattern) for pattern in allow_patterns):
                files.append((name, int(sibling.size or 0)))
        if not files:
            raise RuntimeError(f'No matching files found in {repo_id}')
        total_bytes = sum(size for _, size in files) or 1
        downloaded = 0
        local_dir.mkdir(parents=True, exist_ok=True)
        last_emit = 0.0

        for idx, (filename, size) in enumerate(files, start=1):
            if cancel.is_set():
                raise InstallCancelled('Download cancelled')
            target = local_dir / filename
            if target.is_file() and size > 0 and target.stat().st_size == size:
                downloaded += size
                report(progress=(downloaded / total_bytes) * 100, stage=f'Verified {filename} ({idx}/{len(files)})',
                       downloaded_bytes=downloaded, total_bytes=total_bytes)
                continue

            # Monitor file growth during large file downloads.
            stop_watch = threading.Event()
            def watch_file(file_path=target, base_done=downloaded, file_size=size, name=filename, i=idx):
                nonlocal last_emit
                while not stop_watch.wait(0.8):
                    if cancel.is_set():
                        return
                    partial = 0
                    if file_path.is_file():
                        try:
                            partial = file_path.stat().st_size
                        except OSError:
                            pass
                    # Check incomplete cache files under local_dir/.cache/huggingface/download
                    cache_dir = local_dir / '.cache/huggingface/download'
                    if partial == 0 and cache_dir.is_dir():
                        try:
                            for candidate in cache_dir.rglob('*.incomplete'):
                                partial = max(partial, candidate.stat().st_size)
                        except OSError:
                            pass
                    current = min(total_bytes, base_done + min(partial, file_size or partial))
                    now = time.monotonic()
                    if now - last_emit >= 0.75:
                        last_emit = now
                        pct = (current / total_bytes) * 100
                        report(progress=pct, stage=f'Downloading {name} ({i}/{len(files)})',
                               downloaded_bytes=current, total_bytes=total_bytes)

            watcher = threading.Thread(target=watch_file, daemon=True)
            watcher.start()
            try:
                report(progress=(downloaded / total_bytes) * 100, stage=f'Downloading {filename} ({idx}/{len(files)})',
                       downloaded_bytes=downloaded, total_bytes=total_bytes)
                hf_hub_download(repo_id=repo_id, filename=filename, local_dir=str(local_dir))
            finally:
                stop_watch.set()
                watcher.join(timeout=2)
            actual_size = target.stat().st_size if target.is_file() else size
            downloaded += size or actual_size
            report(progress=min(99.5, (downloaded / total_bytes) * 100),
                   stage=f'Downloaded {filename} ({idx}/{len(files)})',
                   downloaded_bytes=min(downloaded, total_bytes), total_bytes=total_bytes)

    def _download_kaldi_model(self, cancel: threading.Event):
        report = self._progress_cb('kaldi_model')
        target_parent = self.root / 'models/kaldi'
        target_parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix='sigoo-kaldi-dl-', dir=target_parent) as tmp:
            archive = Path(tmp) / 'aidatatang_asr.tar.gz'
            report(progress=1, stage='Connecting to kaldi-asr.org…')
            req = urllib.request.Request(KALDI_MODEL_URL, headers={'User-Agent': 'sigoo-server/1.0'})
            with urllib.request.urlopen(req, timeout=60) as resp, archive.open('wb') as out:
                total = int(resp.headers.get('Content-Length') or 245 * 1024 * 1024)
                done = 0
                last_emit = 0.0
                while True:
                    if cancel.is_set():
                        raise InstallCancelled('Download cancelled')
                    chunk = resp.read(256 * 1024)
                    if not chunk:
                        break
                    out.write(chunk)
                    done += len(chunk)
                    now = time.monotonic()
                    if now - last_emit >= 0.5:
                        last_emit = now
                        pct = min(85.0, (done / max(total, 1)) * 85.0)
                        report(progress=pct, stage=f'Downloading Mandarin model ({done / 1048576:.1f} MB)…',
                               downloaded_bytes=done, total_bytes=total)
            report(state='extracting', progress=88, stage='Extracting acoustic model archive…',
                   downloaded_bytes=done, total_bytes=done)
            extract_dir = Path(tmp) / 'extracted'
            extract_dir.mkdir()
            with tarfile.open(archive, 'r:gz') as tar:
                _safe_extract_tar(tar, extract_dir, cancel)
            # Archive extracts as aidatatang_asr/ or directly containing exp/
            source_dir = extract_dir / 'aidatatang_asr' if (extract_dir / 'aidatatang_asr').is_dir() else extract_dir
            final_dir = target_parent / 'aidatatang_asr'
            if final_dir.exists():
                shutil.rmtree(final_dir)
            shutil.move(str(source_dir), str(final_dir))
            report(progress=98, stage='Verifying extracted Kaldi model files…')

    def _run_cmd(self, cmd, *, cwd=None, cancel: threading.Event, component_id: str, stage: str):
        self._publish(f'$ {" ".join(map(str, cmd))}', component_id=component_id, kind='log')
        proc = subprocess.Popen(
            list(map(str, cmd)),
            cwd=str(cwd) if cwd else None,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            start_new_session=True,
        )
        lines = []
        try:
            while True:
                if cancel.is_set():
                    try:
                        os.killpg(proc.pid, signal.SIGTERM)
                    except ProcessLookupError:
                        pass
                    try:
                        proc.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        try:
                            os.killpg(proc.pid, signal.SIGKILL)
                        except ProcessLookupError:
                            pass
                        proc.wait(timeout=3)
                    raise InstallCancelled('Build cancelled')
                line = proc.stdout.readline()
                if line:
                    text = line.rstrip()
                    if text:
                        lines.append(text)
                        if len(lines) > 40:
                            lines.pop(0)
                        self._publish(text, component_id=component_id, kind='log')
                elif proc.poll() is not None:
                    break
            if proc.returncode != 0:
                tail = ' | '.join(lines[-4:]) if lines else f'exit code {proc.returncode}'
                raise RuntimeError(f'{stage} failed: {tail}')
        finally:
            if proc.poll() is None:
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                proc.wait(timeout=3)
            if proc.stdout:
                proc.stdout.close()

    def _build_kaldi_engine(self, cancel: threading.Event):
        report = self._progress_cb('kaldi_engine')
        missing = [t for t in ('git', 'cmake', 'ninja', 'g++') if not shutil.which(t)]
        if missing:
            raise RuntimeError(f'Install build prerequisites first: {", ".join(missing)}')
        blas = _find_library(['libopenblas.so', 'libopenblas.so.0', 'libblas.so', 'libblas.so.3'])
        lapack = _find_library(['liblapack.so', 'liblapack.so.3', 'libopenblas.so', 'libopenblas.so.0'])
        if not blas or not lapack:
            raise RuntimeError('System BLAS/LAPACK shared libraries not found. Install openblas or blas + lapack.')

        kaldi_root = kaldi_engine.resolve_kaldi_root()
        if not (kaldi_root / 'CMakeLists.txt').is_file():
            kaldi_root = self.root / 'vendor/kaldi'
            kaldi_root.parent.mkdir(parents=True, exist_ok=True)
            if not (kaldi_root / '.git').exists():
                report(progress=8, stage='Cloning Kaldi source (pinned commit)…')
                self._run_cmd(['git', 'init', str(kaldi_root)], cancel=cancel, component_id='kaldi_engine', stage='git init')
                self._run_cmd(['git', '-C', str(kaldi_root), 'remote', 'add', 'origin', KALDI_GIT_URL],
                              cancel=cancel, component_id='kaldi_engine', stage='git remote')
                self._run_cmd(['git', '-C', str(kaldi_root), 'fetch', '--depth', '1', 'origin', KALDI_COMMIT],
                              cancel=cancel, component_id='kaldi_engine', stage='git fetch')
                self._run_cmd(['git', '-C', str(kaldi_root), 'checkout', 'FETCH_HEAD'],
                              cancel=cancel, component_id='kaldi_engine', stage='git checkout')

        build_dir = kaldi_root / 'build'
        report(progress=25, stage='Configuring Kaldi CMake build…')
        self._run_cmd([
            'cmake', '-S', kaldi_root, '-B', build_dir, '-G', 'Ninja',
            '-DCMAKE_POLICY_VERSION_MINIMUM=3.5',
            '-DCMAKE_BUILD_TYPE=Release',
            '-DKALDI_BUILD_TEST=OFF',
            '-DCMAKE_CXX_FLAGS=-Wno-template-body',
            f'-DBLAS_LIBRARIES={blas}',
            f'-DLAPACK_LIBRARIES={lapack}',
            '-DCMAKE_DISABLE_FIND_PACKAGE_CUDA=ON',
            '-DCMAKE_DISABLE_FIND_PACKAGE_CUDAToolkit=ON',
        ], cancel=cancel, component_id='kaldi_engine', stage='CMake configure')

        jobs = max(1, min(os.cpu_count() or 2, 4))
        report(progress=40, stage=f'Compiling Kaldi CPU tools ({jobs} jobs)…')
        self._run_cmd([
            'cmake', '--build', build_dir, '--target', *KALDI_TARGETS, '-j', str(jobs),
        ], cancel=cancel, component_id='kaldi_engine', stage='Kaldi build')

        report(progress=85, stage='Compiling resident kaldi-native worker…')
        env = dict(os.environ, KALDI_ROOT=str(kaldi_root))
        proc = subprocess.run(
            [sys.executable, str(self.root / 'build_kaldi_native.py')],
            env=env, capture_output=True, text=True, check=False,
        )
        if proc.returncode != 0:
            raise RuntimeError(f'kaldi-native compilation failed: {(proc.stderr or proc.stdout).strip()[-400:]}')
        report(progress=98, stage='Verifying Kaldi engine…')

    def close(self):
        with self.lock:
            self.stopped = True
            for cancel in self.active_cancel.values():
                cancel.set()
            threads = list(self.active_threads.values())
        for thread in threads:
            thread.join(timeout=5)
