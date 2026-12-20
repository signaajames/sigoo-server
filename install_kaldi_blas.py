#!/usr/bin/env python3
"""Fetch a checksum-pinned Arch x86_64 OpenBLAS runtime locally, without root."""
import hashlib
from pathlib import Path
import subprocess
import tempfile
import urllib.request
import urllib.error

ROOT = Path(__file__).resolve().parent
URL = 'https://fastly.mirror.pkgbuild.com/extra/os/x86_64/openblas-0.3.34-1-x86_64.pkg.tar.zst'
SHA256 = '854099273915eadb8d5e94e88104c4a14fe26a275ecd71d4590cdbc8545765a3'
# SHA-256 matches this host's signed pacman extra database, openblas 0.3.34-1.
# This package is for this Arch Linux host; other hosts should use a compatible runtime.
with tempfile.TemporaryDirectory(prefix='kaldi-blas-') as temporary:
    archive = Path(temporary) / 'openblas.pkg.tar.zst'
    try:
        urllib.request.urlretrieve(URL, archive)
    except urllib.error.HTTPError:
        urllib.request.urlretrieve('https://archive.archlinux.org/packages/o/openblas/' + URL.rsplit('/', 1)[1], archive)
    if hashlib.sha256(archive.read_bytes()).hexdigest() != SHA256:
        raise SystemExit('OpenBLAS package checksum mismatch')
    target = ROOT / 'vendor/openblas'
    target.mkdir(parents=True, exist_ok=True)
    subprocess.run(['bsdtar', '-xf', str(archive), '-C', str(target), 'usr/lib', 'usr/share/licenses'], check=True)
print(ROOT / 'vendor/openblas/usr/lib/libopenblas.so')
