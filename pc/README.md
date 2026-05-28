# OpenCode BLE Buddy — PC Side

TypeScript monorepo that bridges OpenCode session events to ESP32 hardware running the OpenCode BLE Buddy firmware. Compatible with the Claude Desktop Buddy NUS protocol (Nordic UART Service + JSON-over-newline).

```
pc/
├── packages/
│   ├── core/         # protocol, BLE manager, event mapping, orchestrator
│   └── plugin/       # OpenCode Plugin adapter
└── docs/superpowers/ # detailed spec & implementation plan
```

## Quick Start

```bash
cd pc
bun install
bun test          # 129 tests across 8 files
bun run build     # builds dist/ for all packages
```

## Packages

### `@opencode-ble-buddy/core`

Pure logic, no OpenCode coupling. Useful if you want to embed BLE Buddy into other tools.

| Export | Purpose |
|--------|---------|
| `BleBuddyCore` | top-level orchestrator |
| `BleManager` | noble-based scan / connect / auto-reconnect |
| `BackoffScheduler` | exponential backoff for retries (testable, injectable timers) |
| `EventMapper` | OpenCode event → `BuddyHeartbeat` |
| `encodeHeartbeat` / `encodeCommand` / `encodeTimeSync` | protocol codec |
| `createLineDecoder` | streaming JSON-line decoder, returns array per chunk |
| `FolderPusher` | workspace metadata push |

```ts
import { BleBuddyCore } from "@opencode-ble-buddy/core"

const buddy = new BleBuddyCore({ deviceNamePrefix: "OpenCode-" })
await buddy.start()
buddy.onSessionEvent({ type: "session.created", session: {...} })
```

### `@opencode-ble-buddy/plugin`

Drop-in OpenCode Plugin. Subscribes to OpenCode's event bus and forwards to a `BleBuddyCore` instance.

```ts
import { plugin } from "@opencode-ble-buddy/plugin"
// register in opencode config
```

## Wire Protocol

All messages are JSON, one per line, terminated with `\n`.

### PC → Device

**Heartbeat** (every ~10s while connected, and on each event change):

```json
{"total":3,"running":1,"waiting":0,"msg":"Bash: rm -rf /tmp","entries":["12:01 git push","12:00 npm test"],"tokens":540,"tokens_today":1200}
```

> Note: `entries` is sent by PC (≤ 5 items × 50 chars) but firmware does not currently parse it — `entry_count` is always 0 on device side.

**Permission request**:

```json
{"total":1,"running":0,"waiting":1,"msg":"approve: Bash","tokens":0,"tokens_today":0,"prompt":{"id":"req_abc","tool":"Bash","hint":"rm -rf /tmp"}}
```

**Time sync** (on connect):

```json
{"time":[1731600000,28800]}
```

### Device → PC

**Status query response**:

```json
{"ack":"status","ok":true,"data":{"name":"MojiBuddy","sec":false}}
```

**Approval response** (future):

```json
{"cmd":"permission.respond","id":"req_abc","ok":true}
```

## Configuration

```ts
type BleBuddyConfig = {
  deviceNamePrefix?: string  // default "OpenCode-"
  autoReconnect?: boolean    // default true
  reconnectMaxDelay?: number // default 30000 ms (cap on exponential backoff)
  heartbeatInterval?: number // default 10000 ms
}
```

## BLE Connection Details

| Item | UUID |
|------|------|
| NUS Service | `6e400001-b5a3-f393-e0a9-e50e24dcca9e` |
| RX (PC→Device, write) | `6e400002-b5a3-f393-e0a9-e50e24dcca9e` |
| TX (Device→PC, notify) | `6e400003-b5a3-f393-e0a9-e50e24dcca9e` |

Device advertises as `OpenCode-XXXX` (last 2 bytes of MAC, hex).

### Write Behavior

- Uses **WriteWithResponse** (`writeAsync(data, false)`) for reliability on Windows.
- Data is chunked into **200-byte** segments with **50ms** inter-chunk delay.
- After **5 consecutive write failures**, the connection is force-disconnected and reconnect is scheduled.
- A "send latest only" queue coalesces rapid heartbeat updates — never interrupts a mid-send chunk sequence.

## Testing

`bun test` runs suites across all packages:

| Suite | Coverage |
|-------|----------|
| `protocol-codec.test.ts` | encode / decode / streaming line decoder |
| `event-mapper.test.ts` | OpenCode events → `BuddyHeartbeat` |
| `integration.test.ts` | end-to-end pipeline + BLE MTU fragmentation |
| `backoff-scheduler.test.ts` | exponential backoff, reset, cancel, factor variants |
| `ble-manager.test.ts` | scan, connect, reconnect, chunked write, failure handling |
| `buddy-core.test.ts` | orchestrator, dedup, heartbeat timer |
| `folder-push.test.ts` | folder push protocol, chunking, size limits |
| `plugin.test.ts` | plugin singleton, lock file, event forwarding |

The `BackoffScheduler` accepts injectable timer functions, which lets the tests advance virtual time without `setTimeout` flakes.

## Troubleshooting

**`noble not available, BLE disabled`** — install platform-specific dependencies:
- macOS: nothing extra
- Linux: `sudo apt install libbluetooth-dev`
- Windows: requires WinRT bindings (already in `@stoprocent/noble`)

**`NUS service not found`** — verify the device firmware exposes the right UUIDs (see `firmware/xiaozhi-esp32/main/buddy/ble_nus.cpp`).

**Lines getting dropped** — confirm you're on a build that includes the multi-line decoder fix (see `protocol-codec.ts::createLineDecoder` returning `Array<...>`).

For systematic real-hardware troubleshooting, follow [`docs/bring-up-guide.md`](../docs/bring-up-guide.md) end to end.

## Manual Event Injection

To verify the pipeline against a real device **without running OpenCode**, use the bundled CLI:

```bash
bun run scripts/inject-events.ts demo       # 17s scripted demo
bun run scripts/inject-events.ts running    # send a single running session
bun run scripts/inject-events.ts approve    # trigger a permission.asked
bun run scripts/inject-events.ts idle       # transition to idle
bun run scripts/inject-events.ts error      # show an error message
```

Set `BUDDY_DEVICE_PREFIX=...` to override the BLE name prefix when scanning.

## See Also

- `../docs/bring-up-guide.md` — **start here for real hardware**
- `../docs/opencode-ble-buddy.md` — full design document
- `docs/superpowers/specs/2026-05-14-opencode-ble-buddy-design.md` — initial design
- `docs/superpowers/plans/2026-05-14-opencode-ble-buddy-pc.md` — implementation plan
