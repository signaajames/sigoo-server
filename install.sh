#!/usr/bin/env bash
set -euo pipefail

# Sigoo Server bootstrap installer for Linux (Arch, Debian/Ubuntu, Fedora, openSUSE, NixOS) and macOS.
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
PORT=1111
BACKEND="auto"
INSTALL_SERVICE="ask"
START_SERVER=1
AUTO_YES=0

usage() {
  cat <<EOF
Usage: ./install.sh [options]

Options:
  --cuda            Force NVIDIA CUDA PyTorch wheels
  --rocm            Force AMD ROCm PyTorch wheels
  --cpu             Force CPU-only PyTorch wheels
  --port PORT       Server port (default: 1111)
  --service         Install and enable systemd user service automatically
  --no-service      Skip systemd user service setup
  --no-start        Do not launch the server after installation
  -y, --yes         Non-interactive mode (accept defaults)
  -h, --help        Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --cuda) BACKEND="cuda"; shift ;;
    --rocm) BACKEND="rocm"; shift ;;
    --cpu) BACKEND="cpu"; shift ;;
    --port) PORT="${2:?missing port}"; shift 2 ;;
    --service) INSTALL_SERVICE="yes"; shift ;;
    --no-service) INSTALL_SERVICE="no"; shift ;;
    --no-start) START_SERVER=0; shift ;;
    -y|--yes) AUTO_YES=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage; exit 1 ;;
  esac
done

bold() { printf '\033[1m%s\033[0m\n' "$*"; }
info() { printf '\033[36m▸\033[0m %s\n' "$*"; }
ok()   { printf '\033[32m✓\033[0m %s\n' "$*"; }
warn() { printf '\033[33m!\033[0m %s\n' "$*"; }
err()  { printf '\033[31m✗\033[0m %s\n' "$*" >&2; }

bold "Sigoo Server · Installer"
echo

# 1. Detect package manager & system packages
PKG_CMD=""
if command -v pacman >/dev/null 2>&1; then
  PKG_CMD="sudo pacman -S --needed python ffmpeg espeak-ng git cmake ninja gcc openblas lapack"
elif command -v apt-get >/dev/null 2>&1; then
  PKG_CMD="sudo apt-get update && sudo apt-get install -y python3 python3-venv python3-dev ffmpeg espeak-ng git cmake ninja-build g++ libopenblas-dev liblapack-dev"
elif command -v dnf >/dev/null 2>&1; then
  PKG_CMD="sudo dnf install -y python3 python3-devel ffmpeg espeak-ng git cmake ninja-build gcc-c++ openblas-devel lapack-devel"
elif command -v zypper >/dev/null 2>&1; then
  PKG_CMD="sudo zypper install -y python3 python3-devel ffmpeg espeak-ng git cmake ninja gcc-c++ openblas-devel lapack-devel"
elif command -v brew >/dev/null 2>&1; then
  PKG_CMD="brew install python ffmpeg espeak-ng cmake ninja openblas"
fi

# Find a suitable Python (3.10–3.13 preferred for PyTorch wheels)
PYTHON_BIN=""
for candidate in python3.12 python3.11 python3.13 python3.10 python3; do
  if command -v "$candidate" >/dev/null 2>&1; then
    ver="$("$candidate" -c 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}")' 2>/dev/null || true)"
    if [[ "$ver" =~ ^3\.(10|11|12|13)$ ]]; then
      PYTHON_BIN="$(command -v "$candidate")"
      break
    fi
  fi
done

if [[ -z "$PYTHON_BIN" ]]; then
  if command -v python3 >/dev/null 2>&1; then
    PYTHON_BIN="$(command -v python3)"
    warn "Using $PYTHON_BIN ($("$PYTHON_BIN" --version 2>&1)). Python 3.10–3.12 is recommended for PyTorch wheels."
  else
    err "Python 3 not found."
    [[ -n "$PKG_CMD" ]] && echo "Install prerequisites with: $PKG_CMD"
    exit 1
  fi
fi
ok "Python: $PYTHON_BIN ($("$PYTHON_BIN" --version 2>&1))"

MISSING_SYS=()
command -v ffmpeg >/dev/null 2>&1 || MISSING_SYS+=("ffmpeg")
if ! command -v espeak-ng >/dev/null 2>&1 && ! command -v espeak >/dev/null 2>&1; then
  MISSING_SYS+=("espeak-ng")
fi

if [[ ${#MISSING_SYS[@]} -gt 0 ]]; then
  warn "Missing recommended system tools: ${MISSING_SYS[*]}"
  if [[ -n "$PKG_CMD" ]]; then
    echo "  Suggested command: $PKG_CMD"
    if [[ "$AUTO_YES" -eq 0 && -t 0 ]]; then
      read -r -p "Run system package install now? [y/N] " ans
      if [[ "$ans" =~ ^[Yy]$ ]]; then
        eval "$PKG_CMD"
      fi
    fi
  fi
else
  ok "System tools: ffmpeg & espeak available"
fi

# 2. Detect GPU / compute backend
if [[ "$BACKEND" == "auto" ]]; then
  if command -v nvidia-smi >/dev/null 2>&1 && nvidia-smi -L >/dev/null 2>&1; then
    BACKEND="cuda"
  elif [[ -e /dev/kfd ]]; then
    BACKEND="rocm"
  else
    BACKEND="cpu"
  fi
fi
ok "Compute backend: $BACKEND"

# 3. Create virtual environment
VENV="$ROOT/.venv"
if [[ ! -x "$VENV/bin/python" ]]; then
  info "Creating virtual environment in .venv..."
  if command -v uv >/dev/null 2>&1; then
    uv venv --python "$PYTHON_BIN" "$VENV"
  else
    "$PYTHON_BIN" -m venv "$VENV"
  fi
else
  ok "Using existing virtual environment (.venv)"
fi

pip_install() {
  if command -v uv >/dev/null 2>&1; then
    uv pip install --python "$VENV/bin/python" "$@"
  else
    "$VENV/bin/python" -m pip install --upgrade "$@"
  fi
}

# 4. Install PyTorch if not already present (or if backend forced)
if ! "$VENV/bin/python" -c "import torch" >/dev/null 2>&1; then
  info "Installing PyTorch ($BACKEND)..."
  case "$BACKEND" in
    cuda)
      pip_install torch torchaudio --index-url https://download.pytorch.org/whl/cu126 || pip_install torch torchaudio
      ;;
    rocm)
      pip_install torch torchaudio --index-url https://download.pytorch.org/whl/rocm6.2 || pip_install torch torchaudio
      ;;
    cpu)
      pip_install torch torchaudio --index-url https://download.pytorch.org/whl/cpu
      ;;
  esac
else
  ok "PyTorch already installed in .venv"
fi

# 5. Install Python dependencies
info "Installing Sigoo Server Python dependencies..."
pip_install -r "$ROOT/requirements.txt"
ok "Python dependencies installed"

chmod +x "$ROOT/sigoo-server" "$ROOT/install.sh"

# 6. Optional systemd user service
if command -v systemctl >/dev/null 2>&1 && [[ "$(uname -s)" == "Linux" ]]; then
  if [[ "$INSTALL_SERVICE" == "ask" && "$AUTO_YES" -eq 0 && -t 0 ]]; then
    read -r -p "Install & enable systemd background service (starts automatically on boot)? [Y/n] " svc_ans
    if [[ -z "$svc_ans" || "$svc_ans" =~ ^[Yy]$ ]]; then
      INSTALL_SERVICE="yes"
    else
      INSTALL_SERVICE="no"
    fi
  elif [[ "$INSTALL_SERVICE" == "ask" && "$AUTO_YES" -eq 1 ]]; then
    INSTALL_SERVICE="yes"
  fi

  if [[ "$INSTALL_SERVICE" == "yes" ]]; then
    "$ROOT/sigoo-server" install-service --port "$PORT"
    START_SERVER=0
  fi
fi

# 7. Print connection info & optionally launch
LAN_IP="$("$VENV/bin/python" -c "import system_info; ips=system_info.lan_ipv4_addresses(); print(ips[0] if ips else '')" 2>/dev/null || true)"

echo
bold "Sigoo Server is ready!"
echo "  Dashboard (local):  http://localhost:${PORT}"
[[ -n "$LAN_IP" ]] && echo "  Dashboard (LAN):    http://${LAN_IP}:${PORT}"
echo "  OpenAPI docs:       http://localhost:${PORT}/docs"
echo
echo "Next steps:"
echo "  1. Open http://localhost:${PORT}/models and click Download on the models you want."
echo "  2. In Sigoo, go to Settings → Speech → Server URL and paste your server URL."
echo

if [[ "$START_SERVER" -eq 1 ]]; then
  info "Starting Sigoo Server on port ${PORT} (Ctrl+C to stop)..."
  exec "$VENV/bin/python" "$ROOT/server.py" --port "$PORT"
fi
