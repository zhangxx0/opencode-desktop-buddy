# @opencode-ble-buddy/plugin

OpenCode Plugin adapter for the BLE Buddy. Subscribes to OpenCode's event bus and forwards session state to a connected ESP32 buddy device over BLE NUS.

## Install

```bash
# In your OpenCode project
bun add @opencode-ble-buddy/plugin
```

## Usage

### As an OpenCode Plugin

Add to your `opencode.json`:

```json
{
  "plugin": ["@opencode-ble-buddy/plugin"]
}
```

The plugin is lazy: BLE scanning starts on the first OpenCode event, not at module load. If no buddy device is in range, the plugin keeps running silently and reconnects automatically when one appears.

### Programmatic Usage

If you need to inject configuration or share an existing `BleBuddyCore`:

```ts
import { createBleBuddyPlugin } from "@opencode-ble-buddy/plugin"
import { BleBuddyCore } from "@opencode-ble-buddy/core"

const core = new BleBuddyCore({
  deviceNamePrefix: "OpenCode-",
  reconnectMaxDelay: 60000,
})

const plugin = createBleBuddyPlugin({ core })

// Forward an OpenCode event manually
await plugin.event({ event: { type: "session.created", data: { id: "s1" } } })

// Inspect status
const status = await plugin.tool.ble_status.execute()
console.log(status)
```

## Tools Exposed

| Tool | Description |
|------|-------------|
| `ble_status` | Returns the connection state, device name, session count, and accumulated tokens as JSON. |
| `ble_push_character` | Pushes a character pack folder (a directory of files) to the connected device using the chunked `char_begin / file / chunk / file_end / char_end` protocol. Requires `path` argument. |

Example tool invocation in an OpenCode session:

> can you push my MojiBuddy character pack at `/Users/me/characters/MojiBuddy`?

OpenCode will call `ble_push_character` with that path; the plugin streams the folder over BLE and reports `Pushed N files (M bytes) successfully`.

## Event Handling

The plugin forwards every OpenCode event to the bundled `EventMapper`. Events the mapper does not recognize are logged once via `console.warn` (so you'll notice protocol drift) and silently dropped — no BLE writes, no exceptions. See `EventMapper.getUnknownEventTypes()` if you want to enumerate them in code.

Recognized events (full list in `core/event-mapper.ts`):

- `session.{created,updated,idle,deleted,error,completed}`
- `message.{created,updated}` (carries assistant text and `usage.output_tokens`)
- `tool.execute.{before,after,error}`
- `permission.{asked,replied,responded}`
- `step.{started,finished}` (depth tracking only)
- `heartbeat.keepalive`

## Configuration

`createBleBuddyPlugin(options)` accepts:

| Option | Type | Default | Notes |
|--------|------|---------|-------|
| `core` | `BleBuddyCore` | new instance | Inject your own core (testing, multi-device, or custom event mapper). |
| `config` | `BleBuddyConfig` | `{}` | Forwarded to the default `BleBuddyCore` constructor. Ignored when `core` is provided. |
| `autoStart` | `boolean` | `true` | Set `false` in tests to avoid kicking off real BLE scanning. |

## Testing

```bash
cd packages/plugin
bun test
```

The test suite (13 cases) uses a hand-rolled mock `BleBuddyCore` to verify:

- Lazy start (no scan until first event)
- `autoStart=false` short-circuits start
- Snapshots are forwarded to `sendHeartbeat`
- Unknown events do not produce BLE writes
- `ble_push_character` requires connection and surfaces errors verbatim
- Tool descriptors carry the documented `description` / `args` shape

## Troubleshooting

**Tools appear in OpenCode but BLE never connects.** Check the plugin's logs for `noble not available` — that means the host platform's BLE stack isn't installed. Linux needs `libbluetooth-dev`; macOS works out of the box; Windows uses WinRT bindings shipped with `@stoprocent/noble`.

**`ble_status` shows `disconnected` even after device boots.** The device advertises as `OpenCode-XXXX`. Verify the firmware has reached the post-Wi-Fi-config state where `buddy_service_init()` is called (see `firmware/README.md` § "Runtime Behavior").

**Some OpenCode event types log "unknown event type ..." warnings.** OpenCode added a new event type the mapper doesn't know yet. Open an issue or extend `EventMapper.buildHandlers()` in `core/`.

## See Also

- `../../README.md` — top-level project README
- `../core/` — protocol codec, event mapper, BLE manager
- `../../docs/opencode-ble-buddy.md` — full design document
