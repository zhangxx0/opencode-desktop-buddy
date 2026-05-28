#!/usr/bin/env bash
# Build the xiaozhi-esp32 firmware with OpenCode BLE Buddy module enabled.
#
# Usage:
#   ./scripts/build.sh [target] [board] [action]
#
# Defaults:
#   target  = esp32c5
#   board   = movecall-moji2-esp32c5
#   action  = build           (one of: build, flash, monitor, fullclean, menuconfig)
#
# Requirements:
#   - ESP-IDF v5.3+ activated (`. $IDF_PATH/export.sh` already sourced).
#
# Examples:
#   ./scripts/build.sh
#   ./scripts/build.sh esp32c5 movecall-moji2-esp32c5 build
#   ./scripts/build.sh esp32c5 movecall-moji2-esp32c5 flash

set -euo pipefail

TARGET="${1:-esp32c5}"
BOARD="${2:-movecall-moji2-esp32c5}"
ACTION="${3:-build}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FIRMWARE_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
PROJECT_DIR="$FIRMWARE_DIR/xiaozhi-esp32"

if [ ! -d "$PROJECT_DIR" ]; then
  echo "[build] error: $PROJECT_DIR not found" >&2
  echo "[build] run 'git clone --depth 1 https://github.com/78/xiaozhi-esp32.git $PROJECT_DIR' first" >&2
  exit 1
fi

if ! command -v idf.py >/dev/null 2>&1; then
  echo "[build] error: idf.py not on PATH" >&2
  echo "[build] activate ESP-IDF: source \$IDF_PATH/export.sh" >&2
  exit 1
fi

echo "[build] target=$TARGET board=$BOARD action=$ACTION"
echo "[build] project=$PROJECT_DIR"

cd "$PROJECT_DIR"

# Set target if differs from current sdkconfig
if [ ! -f "sdkconfig" ] || ! grep -q "CONFIG_IDF_TARGET=\"$TARGET\"" sdkconfig 2>/dev/null; then
  echo "[build] setting target to $TARGET"
  idf.py set-target "$TARGET"
fi

# Inject board selection into sdkconfig (Kconfig variable)
case "$BOARD" in
  movecall-moji2-esp32c5)
    BOARD_KCONFIG="CONFIG_BOARD_TYPE_MOVECALL_MOJI2_ESP32C5"
    ;;
  *)
    echo "[build] warning: unknown board '$BOARD', skipping board injection"
    BOARD_KCONFIG=""
    ;;
esac

if [ -n "$BOARD_KCONFIG" ]; then
  if ! grep -q "${BOARD_KCONFIG}=y" sdkconfig 2>/dev/null; then
    echo "[build] enabling $BOARD_KCONFIG in sdkconfig"
    sed -i.bak -E "s/^# (CONFIG_BOARD_TYPE_[A-Z0-9_]+) is not set/# \\1 is not set/" sdkconfig || true
    echo "${BOARD_KCONFIG}=y" >> sdkconfig
  fi
fi

case "$ACTION" in
  build)      idf.py build ;;
  flash)      idf.py flash ;;
  monitor)    idf.py monitor ;;
  fullclean)  idf.py fullclean ;;
  menuconfig) idf.py menuconfig ;;
  *)
    echo "[build] error: unknown action '$ACTION'" >&2
    echo "[build] valid: build | flash | monitor | fullclean | menuconfig" >&2
    exit 1
    ;;
esac

echo "[build] done"
