"""Small, atomic settings store. None disables a model's idle unload timer."""
import json
from pathlib import Path
import threading


class RuntimeSettings:
    def __init__(self, path=None, kokoro_idle_seconds=1800, kaldi_idle_seconds=300, translation_idle_seconds=1800):
        self.path = Path(path) if path else None
        self.lock = threading.RLock()
        self.values = dict(kokoro_idle_seconds=kokoro_idle_seconds, kaldi_idle_seconds=kaldi_idle_seconds,
                           translation_idle_seconds=translation_idle_seconds)
        if self.path and self.path.exists():
            stored = json.loads(self.path.read_text())
            if not isinstance(stored, dict):
                raise ValueError('Settings must be a JSON object')
            for name, value in stored.items():
                if name not in self.values or (value is not None and (type(value) not in (int, float) or not 1 <= value <= 604800)):
                    raise ValueError(f'Invalid runtime setting: {name}')
            self.values.update(stored)

    def snapshot(self):
        with self.lock:
            return self.values.copy()

    def update(self, changes):
        with self.lock:
            updated = {**self.values, **changes}
            if self.path:
                temporary = self.path.with_name(self.path.name + '.tmp')
                temporary.write_text(json.dumps(updated, indent=2) + '\n')
                temporary.replace(self.path)
            self.values = updated
            return updated.copy()
