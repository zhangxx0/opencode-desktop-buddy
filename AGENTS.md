# AGENTS.md

## Project Overview

OpenCode BLE Buddy — bridges OpenCode session state to ESP32 hardware (Movecall Moji 2.0 / ESP32-C5) over BLE for an at-a-glance status display. Two independent codebases in one repo.

## Repository Layout

- `pc/` — TypeScript monorepo (Bun + npm workspaces)
- `firmware/` — ESP-IDF C++ firmware (ESP32-C5 target)
- `docs/` — design docs and bring-up guide

## PC Side (`pc/`)

### Build & Test

```bash
cd pc
bun install
bun test            # 129+ tests across core + plugin
bun run build       # tsc for all workspace packages
```

- Runtime: **Bun** (not Node). Tests use `bun test`, not Jest/Vitest.
- No separate lint or typecheck commands configured; `bun run build` (tsc) covers type checking.

### Packages

| Package | Purpose |
|---------|---------|
| `@opencode-ble-buddy/core` | Protocol codecs, BLE manager, event mapping, orchestrator. Pure logic, no OpenCode coupling. |
| `@opencode-ble-buddy/plugin` | OpenCode Plugin adapter (`@opencode-ai/plugin`). |

- Workspace packages reference each other via `"*"` version (e.g. plugin depends on `@opencode-ble-buddy/core: *`).
- All packages use `"type": "module"` (ESM) and `moduleResolution: "bundler"`.

### Tests

- Test files live in `src/__tests__/` within each package.
- `BackoffScheduler` tests use injectable timer functions to avoid `setTimeout` flakes.
- `integration.test.ts` covers end-to-end pipeline including BLE MTU fragmentation.
- BLE tests mock `noble` — no real hardware needed.

### Manual Event Injection

```bash
bun run scripts/inject-events.ts demo      # 17s scripted demo against real device
bun run scripts/inject-events.ts running    # single running session
```

Set `BUDDY_DEVICE_PREFIX=...` to override BLE scan filter.

## Firmware Side (`firmware/`)

### Build

```bash
cd firmware
./scripts/build.sh                              # bash (Linux/macOS/WSL)
.\scripts\build.ps1 -Action build               # PowerShell (from ESP-IDF prompt)
```

The script auto-injects `CONFIG_BOARD_TYPE_MOVECALL_MOJI2_ESP32C5=y` into sdkconfig.

- **Requires `idf.py` on PATH** (ESP-IDF environment).
- Target is **ESP32-C5 only**; `idf.py set-target esp32c5` is run automatically.
- No automated tests for firmware.

### Architecture

- `firmware/main/buddy/` — canonical source (8 files). Copied into `firmware/xiaozhi-esp32/main/buddy/` for build.
- `firmware/xiaozhi-esp32/` — shallow-cloned upstream project (has its own `.git`).
- The buddy module is **gated on `CONFIG_BOARD_TYPE_MOVECALL_MOJI2_ESP32C5`** in CMake — it compiles only for this board.
- NimBLE ownership is serial: Blufi (Wi-Fi provisioning over BLE) runs first, then deinits; buddy BLE service initializes after. They must never run simultaneously.

### Key Firmware Details

- No cJSON dependency — `json_line_parser` uses `strstr` + `atoi` on a fixed 512-byte buffer.
- LVGL overlay uses `lv_layer_top()` to avoid taking over the main screen.
- All LVGL calls wrapped in `lvgl_port_lock()`/`_unlock()` for thread safety with the BLE host task.
- Fonts: state label uses `lv_font_montserrat_28`, message label uses `lv_font_montserrat_20`, token label uses `LV_FONT_DEFAULT`. These montserrat fonts must be enabled in sdkconfig.

## Wire Protocol

- Nordic UART Service (`6e400001-b5a3-f393-e0a9-e50e24dcca9e`).
- Newline-terminated JSON, one record per line.
- Device advertises as `OpenCode-XXXX` (last 2 MAC bytes hex).
- Compatible with Claude Desktop Buddy BLE protocol.

## Key Docs

- `docs/bring-up-guide.md` — real hardware bring-up (start here)
- `docs/opencode-ble-buddy.md` — architecture and design decisions
- `pc/README.md` — PC packages, testing, troubleshooting
- `firmware/README.md` — firmware module docs, build, runtime behavior
