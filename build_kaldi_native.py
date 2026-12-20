#!/usr/bin/env python3
"""Build the resident Kaldi worker against a local or sibling Kaldi CPU build."""
import os
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parent


def find_kaldi_root():
    if os.environ.get('KALDI_ROOT'):
        return Path(os.environ['KALDI_ROOT']).resolve()
    for candidate in (ROOT / 'vendor/kaldi', ROOT.parent / 'kaldi'):
        if (candidate / 'build/src').is_dir():
            return candidate.resolve()
    return (ROOT / 'vendor/kaldi').resolve()


KALDI = find_kaldi_root()
libraries = ['nnet3', 'chain', 'feat', 'decoder', 'lat', 'hmm', 'tree', 'fstext',
             'gmm', 'transform', 'cudamatrix', 'util', 'matrix', 'base']
out = ROOT / 'build'
out.mkdir(exist_ok=True)
paths = [KALDI / 'build/src' / name for name in libraries]
paths.append(KALDI / 'build/_deps/openfst-build/src/lib')
subprocess.run(['g++', '-O3', '-DNDEBUG', '-std=c++14', '-Wno-template-body',
    '-DHAVE_CLAPACK=1', '-DKALDI_NO_PORTAUDIO=1',
    f'-I{KALDI}/src', f'-I{KALDI}/tools/CLAPACK',
    f'-I{KALDI}/build/_deps/openfst-src/src/include', str(ROOT / 'kaldi_native.cc'),
    '-o', str(out / 'kaldi-native'),
    *[f'-L{path}' for path in paths],
    f'-Wl,-rpath,{":".join(map(str, paths))}',
    *[f'-lkaldi-{name}' for name in libraries], '-lfst', '-lblas', '-llapack', '-ldl', '-pthread'], check=True)
print(out / 'kaldi-native')
