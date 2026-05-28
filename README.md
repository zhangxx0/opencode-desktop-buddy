# OpenCode BLE Buddy

[中文](README_zh.md) | English

Bridge OpenCode session state to ESP32 hardware (Movecall Moji 2.0 / ESP32-C5) over BLE for an at-a-glance status display.

```
oc_buddy/
├── docs/
│   ├── opencode-ble-buddy.md     # design doc (start here)
│   ├── bring-up-guide.md         # step-by-step real-hardware bring-up
│   ├── debugging-notes.md        # known issues and fixes from real-hardware debugging
│   └── quick-iteration-flow.md   # fast dev iteration workflow
├── pc/                           # TypeScript monorepo: core + plugin
│   ├── packages/
│   ├── scripts/inject-events.ts  # manual event injector (no OpenCode needed)
│   └── README.md
└── firmware/                     # ESP32-C5 firmware
    ├── main/buddy/               # canonical module source
    ├── scripts/                  # cross-platform build helpers (.sh + .ps1)
    ├── xiaozhi-esp32/            # shallow-cloned upstream, fully integrated
    └── README.md
```

## First-Time Bring-Up

If you have hardware in hand and want to go from zero to a working status display, follow [`docs/bring-up-guide.md`](docs/bring-up-guide.md). It covers prerequisites, build, flash, BLE verification with a phone, and end-to-end OpenCode integration with troubleshooting at each step.

## Quick Start

### PC

```bash
cd pc
bun install
bun test                # 129 tests
bun run build
```

Use as an OpenCode plugin (in `opencode.json`):

```json
{ "plugin": ["@opencode-ble-buddy/plugin"] }
```

See `pc/README.md` for the full PC docs.

### Firmware

```bash
cd firmware
./scripts/build.sh                       # bash
# or
.\scripts\build.ps1 -Action build        # PowerShell, run from ESP-IDF prompt
```

The script auto-injects `CONFIG_BOARD_TYPE_MOVECALL_MOJI2_ESP32C5=y` and runs `idf.py build`. Use `flash` / `monitor` / `menuconfig` for other actions.

See `firmware/README.md` for module-level docs.

## Wire Protocol

Compatible with [Claude Desktop Buddy BLE Protocol](https://github.com/anthropics/claude-desktop-buddy/blob/master/REFERENCE.md):

- Nordic UART Service (`6e400001-...`) over BLE.
- Newline-terminated JSON, one record per line.
- Device advertises as `OpenCode-XXXX`.

Detailed message formats in `docs/opencode-ble-buddy.md` §3.2 / §6.

## Documentation Map

| Document | Purpose |
|----------|---------|
| `docs/bring-up-guide.md` | **Start here for real hardware** — full bring-up checklist with troubleshooting |
| `docs/opencode-ble-buddy.md` | Top-level architecture, design decisions, end-to-end timing |
| `pc/README.md` | TypeScript packages, BLE management, testing |
| `pc/scripts/inject-events.ts` | CLI tool to inject mock OpenCode events without running OpenCode |
| `pc/docs/superpowers/specs/2026-05-14-opencode-ble-buddy-design.md` | Original design spec |
| `pc/docs/superpowers/plans/2026-05-14-opencode-ble-buddy-pc.md` | Implementation plan with code samples |
| `firmware/README.md` | ESP-IDF integration, build scripts, runtime behavior |

## License

MIT
