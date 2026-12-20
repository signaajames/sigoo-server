"""Host hardware, tool, network, and systemd diagnostics without touching CUDA."""
import ipaddress
import os
from pathlib import Path
import platform
import shutil
import socket
import subprocess
import sys
import time

_GPU_CACHE = {'at': 0.0, 'value': None}
_GPU_TTL = 15.0
_SVC_CACHE = {'at': 0.0, 'value': None}
_SVC_TTL = 10.0


def _os_pretty_name():
    os_release = Path('/etc/os-release')
    if os_release.is_file():
        try:
            for line in os_release.read_text(errors='ignore').splitlines():
                if line.startswith('PRETTY_NAME='):
                    return line.split('=', 1)[1].strip().strip('"')
        except OSError:
            pass
    return f'{platform.system()} {platform.release()}'.strip()


def _memory_info():
    try:
        import psutil
        vm = psutil.virtual_memory()
        return {'total_bytes': int(vm.total), 'available_bytes': int(vm.available)}
    except Exception:
        pass
    meminfo = Path('/proc/meminfo')
    if meminfo.is_file():
        values = {}
        try:
            for line in meminfo.read_text().splitlines():
                parts = line.split()
                if len(parts) >= 2 and parts[0].rstrip(':') in ('MemTotal', 'MemAvailable'):
                    values[parts[0].rstrip(':')] = int(parts[1]) * 1024
            if 'MemTotal' in values:
                return {
                    'total_bytes': values['MemTotal'],
                    'available_bytes': values.get('MemAvailable', 0),
                }
        except (OSError, ValueError):
            pass
    return {'total_bytes': 0, 'available_bytes': 0}


def probe_gpu(force=False):
    """Inspect GPU availability via lightweight system tools (no torch/CUDA init)."""
    now = time.monotonic()
    if not force and _GPU_CACHE['value'] is not None and now - _GPU_CACHE['at'] < _GPU_TTL:
        return dict(_GPU_CACHE['value'])
    result = {
        'available': False,
        'vendor': 'cpu',
        'name': 'CPU only',
        'vram_total_bytes': 0,
        'vram_used_bytes': 0,
    }
    nvidia = shutil.which('nvidia-smi')
    if nvidia:
        try:
            proc = subprocess.run(
                [nvidia, '--query-gpu=name,memory.total,memory.used', '--format=csv,noheader,nounits'],
                capture_output=True, text=True, timeout=2, check=False,
            )
            if proc.returncode == 0 and proc.stdout.strip():
                line = proc.stdout.strip().splitlines()[0]
                parts = [part.strip() for part in line.split(',')]
                if len(parts) >= 3:
                    result = {
                        'available': True,
                        'vendor': 'nvidia',
                        'name': parts[0],
                        'vram_total_bytes': int(float(parts[1]) * 1024 * 1024),
                        'vram_used_bytes': int(float(parts[2]) * 1024 * 1024),
                    }
        except (OSError, ValueError, subprocess.TimeoutExpired):
            pass
    elif Path('/dev/kfd').exists() and shutil.which('rocm-smi'):
        result = {
            'available': True,
            'vendor': 'amd',
            'name': 'AMD ROCm GPU',
            'vram_total_bytes': 0,
            'vram_used_bytes': 0,
        }
    _GPU_CACHE['at'] = now
    _GPU_CACHE['value'] = result
    return dict(result)


def lan_ipv4_addresses():
    """Return usable non-loopback IPv4 addresses, primary route first."""
    found = []
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
            probe.connect(('192.0.2.1', 9))
            primary = probe.getsockname()[0]
        addr = ipaddress.ip_address(primary)
        if not addr.is_loopback and not addr.is_unspecified:
            found.append(primary)
    except OSError:
        pass
    try:
        import psutil
        for iface, entries in psutil.net_if_addrs().items():
            if iface.startswith(('lo', 'docker', 'br-', 'veth', 'virbr')):
                continue
            for entry in entries:
                if entry.family == socket.AF_INET and entry.address not in found:
                    try:
                        addr = ipaddress.ip_address(entry.address)
                        if not addr.is_loopback and not addr.is_link_local and not addr.is_unspecified:
                            found.append(entry.address)
                    except ValueError:
                        pass
    except Exception:
        pass
    return found


def systemd_service_status(force=False):
    """Check whether the systemd user service is installed and active."""
    now = time.monotonic()
    if not force and _SVC_CACHE['value'] is not None and now - _SVC_CACHE['at'] < _SVC_TTL:
        return dict(_SVC_CACHE['value'])
    if not shutil.which('systemctl'):
        result = {'supported': False, 'installed': False, 'active': False, 'enabled': False, 'unit': None}
        _SVC_CACHE.update(at=now, value=result)
        return dict(result)
    user_units = Path.home() / '.config/systemd/user'
    unit_name = None
    for candidate in ('sigoo-server.service', 'qwen-tts.service'):
        if (user_units / candidate).is_file():
            unit_name = candidate
            break
    if not unit_name:
        result = {'supported': True, 'installed': False, 'active': False, 'enabled': False, 'unit': None}
        _SVC_CACHE.update(at=now, value=result)
        return dict(result)
    active = False
    enabled = False
    try:
        active = subprocess.run(
            ['systemctl', '--user', 'is-active', '--quiet', unit_name],
            timeout=1.5, check=False,
        ).returncode == 0
        enabled = subprocess.run(
            ['systemctl', '--user', 'is-enabled', '--quiet', unit_name],
            timeout=1.5, check=False,
        ).returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        pass
    result = {
        'supported': True,
        'installed': True,
        'active': active,
        'enabled': enabled,
        'unit': unit_name,
    }
    _SVC_CACHE.update(at=now, value=result)
    return dict(result)


def collect_system_info(root: Path, request_url=None):
    disk = shutil.disk_usage(root)
    memory = _memory_info()
    gpu = probe_gpu()
    ips = lan_ipv4_addresses()
    port = request_url.port if request_url is not None else None
    scheme = request_url.scheme if request_url is not None else 'http'
    port_suffix = f':{port}' if port and not ((scheme == 'http' and port == 80) or (scheme == 'https' and port == 443)) else ''
    lan_urls = [f'{scheme}://{ip}{port_suffix}' for ip in ips]
    local_url = f'{scheme}://localhost{port_suffix}'
    tools = {
        name: bool(shutil.which(binary))
        for name, binary in [
            ('ffmpeg', 'ffmpeg'),
            ('espeak', 'espeak-ng'),
            ('git', 'git'),
            ('cmake', 'cmake'),
            ('ninja', 'ninja'),
            ('g++', 'g++'),
            ('uv', 'uv'),
        ]
    }
    if not tools['espeak']:
        tools['espeak'] = bool(shutil.which('espeak'))
    return {
        'platform': {
            'os': _os_pretty_name(),
            'kernel': platform.release(),
            'arch': platform.machine(),
            'hostname': socket.gethostname(),
        },
        'python': {
            'version': platform.python_version(),
            'executable': sys.executable,
            'in_venv': sys.prefix != sys.base_prefix,
        },
        'hardware': {
            'cpu_count': os.cpu_count() or 1,
            'ram_total_bytes': memory['total_bytes'],
            'ram_available_bytes': memory['available_bytes'],
            'disk_total_bytes': int(disk.total),
            'disk_free_bytes': int(disk.free),
            'gpu': gpu,
        },
        'tools': tools,
        'network': {
            'local_url': local_url,
            'lan_urls': lan_urls,
            'primary_lan_url': lan_urls[0] if lan_urls else None,
        },
        'service': systemd_service_status(),
    }
