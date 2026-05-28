# OpenCode BLE Buddy — Firmware Module

Embedded module that runs on ESP32-C5 (Movecall Moji 2.0) and integrates into the [`xiaozhi-esp32`](https://github.com/78/xiaozhi-esp32) project. Receives session state over BLE NUS from a paired PC and renders it on a 360×360 LVGL overlay.

```
firmware/
├── main/buddy/                         # canonical source
│   ├── ble_nus.{h,cpp}                 # NimBLE GATT NUS service
│   ├── json_line_parser.{h,cpp}        # zero-cJSON line + field parser
│   ├── buddy_service.{h,cpp}           # state machine, sleep timer
│   └── buddy_display.{h,cpp}           # LVGL top-layer overlay
├── boards/movecall-moji2-esp32c5/      # board integration patch reference
├── scripts/
│   ├── build.sh                        # bash build helper
│   └── build.ps1                       # PowerShell build helper
└── xiaozhi-esp32/                      # shallow-cloned upstream, fully integrated
    └── main/
        ├── buddy/                      # copies of the canonical source
        ├── CMakeLists.txt              # patched to add buddy sources/include
        └── boards/movecall-moji2-esp32c5/movecall_moji2_esp32c5.cc  # patched
```

## Module Overview

### `ble_nus`

NimBLE GATT server exposing the Nordic UART Service. Uses ESP-IDF's `esp_nimble_init()` / `esp_nimble_enable()` wrappers to coexist with other ESP-IDF Bluetooth code. Looks up TX characteristic handle via `ble_gatts_find_chr()` on each send. RX characteristic supports both Write and WriteWithoutResponse (`BLE_GATT_CHR_F_WRITE | BLE_GATT_CHR_F_WRITE_NO_RSP`).

```c
void ble_nus_init(ble_nus_data_cb on_data,
                  ble_nus_connect_cb on_connect,
                  ble_nus_disconnect_cb on_disconnect);
bool ble_nus_send(const uint8_t* data, size_t len);
bool ble_nus_is_connected(void);
void ble_nus_deinit(void);
```

Device name: `OpenCode-XXXX` (last two MAC bytes).

### `json_line_parser`

Splits incoming bytes into newline-terminated lines, then extracts known fields with `strstr` + `atoi`. No cJSON, no malloc on the hot path. Buffer is fixed at `BUDDY_LINE_MAX = 512` bytes.

```c
void json_line_parser_init(void);
int  json_line_parser_feed(const char* data, size_t len);
bool json_line_parser_has_heartbeat(void);
buddy_heartbeat_t json_line_parser_get_heartbeat(void);
buddy_state_t buddy_derive_state(const buddy_heartbeat_t* hb);
```

### `buddy_service`

State machine and 1-second loop. Derives `buddy_state_t` from heartbeat counts, transitions to `BUDDY_STATE_SLEEPING` after 60 s of idle.

```c
void buddy_service_init(void);    // call AFTER LVGL is up
void buddy_service_loop(void);    // call every ~1 s
void buddy_service_deinit(void);
```

### `buddy_display`

LVGL UI rendered onto `lv_layer_top()`, so it overlays the existing chat UI without taking over the main screen. All LVGL calls are wrapped in `lvgl_port_lock()` / `_unlock()` for thread-safety with the BLE host task. Fonts: state label uses `lv_font_montserrat_28`, message label uses `lv_font_montserrat_20`, token label uses `LV_FONT_DEFAULT`. The montserrat fonts must be enabled in sdkconfig.

## Build

The buddy module is **only compiled when `CONFIG_BOARD_TYPE_MOVECALL_MOJI2_ESP32C5` is selected**. The CMake snippet in `xiaozhi-esp32/main/CMakeLists.txt`:

```cmake
if(CONFIG_BOARD_TYPE_MOVECALL_MOJI2_ESP32C5)
    file(GLOB BUDDY_SOURCES
        ${CMAKE_CURRENT_SOURCE_DIR}/buddy/*.cpp
        ${CMAKE_CURRENT_SOURCE_DIR}/buddy/*.cc
        ${CMAKE_CURRENT_SOURCE_DIR}/buddy/*.c
    )
    list(APPEND SOURCES ${BUDDY_SOURCES})
    list(APPEND INCLUDE_DIRS ${CMAKE_CURRENT_SOURCE_DIR}/buddy)
endif()
```

### Helper Scripts

```bash
# bash (Linux/macOS/WSL)
./scripts/build.sh                                                  # build only
./scripts/build.sh esp32c5 movecall-moji2-esp32c5 build
./scripts/build.sh esp32c5 movecall-moji2-esp32c5 flash
./scripts/build.sh esp32c5 movecall-moji2-esp32c5 menuconfig
```

```powershell
# PowerShell (Windows, run from ESP-IDF prompt)
.\scripts\build.ps1                                                 # build only
.\scripts\build.ps1 -Action flash -Port COM3
.\scripts\build.ps1 -Action menuconfig
```

The script:
1. Verifies `idf.py` is on `PATH`.
2. Runs `idf.py set-target esp32c5` if needed.
3. Injects `CONFIG_BOARD_TYPE_MOVECALL_MOJI2_ESP32C5=y` into `sdkconfig`.
4. Runs the chosen action.

### Manual Build

```bash
cd firmware/xiaozhi-esp32
idf.py set-target esp32c5
idf.py menuconfig          # Xiaozhi Assistant → Board Type → Movecall Moji2 ESP32-C5
idf.py build
idf.py -p /dev/ttyUSB0 flash monitor
```

## Runtime Behavior

```
boot
  ├─ board ctor       creates 1s esp_timer (does NOT init buddy yet)
  ├─ Application::Initialize  brings up LVGL, audio, network
  └─ Wi-Fi
        ├─ no creds → Blufi owns NimBLE → user provisions → Blufi.deinit()
        └─ have creds → directly connect

every 1 s, buddy_timer_cb checks DeviceState:
  if state ∈ {Starting, WifiConfiguring}:  skip (Blufi may still be active)
  else if not initialized:                  buddy_service_init()
  always:                                   buddy_service_loop()
```

This serial ownership model guarantees Blufi (Wi-Fi provisioning over BLE) and buddy (status display over BLE) never claim NimBLE simultaneously. See `../docs/opencode-ble-buddy.md` §5.1 for details.

## Memory Footprint

| Resource | Usage |
|----------|-------|
| Static RAM | line buffer 512 B + heartbeat struct ~600 B + display widgets ~2 KB |
| Heap | one mbuf per BLE frame, freed in NimBLE callback |
| Flash | ~30 KB additional code (NimBLE NUS + LVGL widgets + parser) |

No PSRAM dependency. ESP32-C5 internal SRAM is sufficient.

## Customization

| Want to | Change |
|---------|--------|
| Different advertising name | `s_device_name` snprintf in `ble_nus.cpp::ble_on_sync` |
| Longer line buffer | `BUDDY_LINE_MAX` in `json_line_parser.h` |
| Sleep timeout other than 60 s | `SLEEP_TIMEOUT_SEC` in `buddy_service.cpp` |
| Different colors/layout | `buddy_display.cpp` (uses `lv_layer_top()`) |
| Disable on other boards | nothing to do — module is gated on `CONFIG_BOARD_TYPE_MOVECALL_MOJI2_ESP32C5` |

## Known Limitations

- **No physical-button approval flow yet.** Moji 2.0 only has a BOOT button which is already used for Wi-Fi config / chat toggle.
- **Single concurrent peer.** NimBLE is configured for one connection; multiple PC clients are not supported.
- **No OTA channel.** Firmware updates still go through the regular xiaozhi-esp32 mechanism.

See `../docs/opencode-ble-buddy.md` §10 for the full follow-up list.

## See Also

- `../docs/bring-up-guide.md` — **start here for real-hardware bring-up** (firmware + PC)
- `../docs/opencode-ble-buddy.md` — top-level design doc
- `../pc/README.md` — PC-side adapter docs
- xiaozhi-esp32 upstream: <https://github.com/78/xiaozhi-esp32>
