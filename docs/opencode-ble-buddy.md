# OpenCode BLE Buddy 设计与实施文档

> 把 OpenCode 会话状态实时映射到 ESP32 硬件（Moji 2.0 / ESP32-C5）的小屏幕，通过 BLE 提供"会话陪伴"体验。

---

## 1. 项目目标

- 让用户在写代码、跑长任务、等审批时，能瞄一眼桌面摆件就知道 OpenCode 正在做什么。
- 兼容 Claude Desktop Buddy 的 NUS BLE 协议（Nordic UART Service + JSON-over-newline），可与现有 Buddy 生态互通。
- 双适配层：既能作为 OpenCode Plugin 直接接入，也能以 MCP Server 方式零修改接入任意 OpenCode 实例（MCP Server 适配层已移除，待后续重新实现）。
- ESP32 固件直接集成进现有 `xiaozhi-esp32`，复用其音频、显示、Wi-Fi 配网能力。

---

## 2. 顶层架构

```
+----------------+        SSE / Plugin Hook         +----------------+
|   OpenCode     | ───────────────────────────────▶ | PC 适配层       |
|  (sessions)    |                                  |  (TS, Node)    |
+----------------+                                  +-------┬--------+
                                                            │ event-mapper
                                                            ▼
                                                     buddy-core
                                                            │ protocol-codec
                                                            ▼
                                                     ble-manager (noble)
                                                            │ BLE NUS
                                                            ▼
+--------------------------------------------------------------------+
|                ESP32-C5 (Moji 2.0) firmware                        |
|   ┌──────────────┐ ┌──────────────┐ ┌──────────────────────────┐    |
|   │  ble_nus     │ │ json_line_   │ │  buddy_service           │    |
|   │  (NimBLE)    │→│   parser     │→│  (state machine + loop)  │    |
|   └──────────────┘ └──────────────┘ └─────────────┬────────────┘    |
|                                                   ▼                 |
|                                          buddy_display (LVGL)       |
|                                          (top layer overlay)        |
+--------------------------------------------------------------------+
```

### 模块职责

| 层 | 模块 | 职责 |
|----|------|------|
| PC | `@opencode-ble-buddy/core` | 协议编解码、事件映射、BLE 管理、心跳调度 |
| PC | `@opencode-ble-buddy/plugin` | OpenCode Plugin 适配，订阅 OpenCode 事件 |
| 固件 | `ble_nus` | NimBLE GATT 服务，实现 Nordic UART RX/TX |
| 固件 | `json_line_parser` | 行分割 + 轻量 JSON 字段抽取（无 cJSON 依赖） |
| 固件 | `buddy_service` | 状态机、空闲定时器、命令应答 |
| 固件 | `buddy_display` | LVGL 顶层覆盖图层，渲染状态、消息、tokens |

---

## 3. PC 端设计

### 3.1 包结构

```
pc/
├── packages/
│   ├── core/         # 类型、协议、BLE 管理、buddy-core 编排
│   │   └── src/
│   │       ├── types.ts             # BleBuddyConfig / BuddyHeartbeat / NUS_CONFIG
│   │       ├── protocol-codec.ts    # encode/decode JSON-line
│   │       ├── event-mapper.ts      # OpenCode 事件 → BuddyHeartbeat
│   │       ├── ble-manager.ts       # noble 扫描/连接/重连
│   │       ├── folder-push.ts       # 工作区/文件夹信息推送
│   │       └── buddy-core.ts        # 编排上述模块
│   └── plugin/       # OpenCode Plugin 适配
└── docs/superpowers/ # 设计与实施计划
```

### 3.2 协议编解码（`protocol-codec.ts`）

向 ESP32 发送：每行一个 JSON 对象，`\n` 结尾。

```ts
encodeHeartbeat(hb)       // {"total":3,"running":1,"waiting":0,"msg":"...","tokens":..,"prompt":{...}}\n
encodeTurnEvent(role, …)  // {"evt":"turn","role":"assistant","content":[...]}\n （单条 ≤ 4096 字节）
encodeCommand(cmd, data)  // {"cmd":"name","name":"MojiBuddy"}\n
encodeTimeSync()          // {"time":[unix_ts, tz_offset_seconds]}\n
```

接收：`createLineDecoder()` 维护跨包缓冲，**返回数组**——单个 BLE notification 可能携带多条完整行，必须循环消费。

### 3.3 事件映射（`event-mapper.ts`）

OpenCode 事件 → `BuddyHeartbeat`：

| OpenCode 事件 | 心跳变化 |
|--------------|---------|
| `session.created` | `total += 1`, `running = 1` |
| `session.idle` | `running = 0`，`msg = "idle"` |
| `message.part.updated` | 追加到 `entries[]`（≤ 5 条 × 50 字符） |
| `tool.execute.before` | `msg = tool name`，记录 hint（≤ 60 字符） |
| `permission.asked` | `waiting = 1`, `prompt = { id, tool, hint }` |
| `permission.replied` / `permission.responded` | `waiting = 0`, 清空 `prompt` |

### 3.4 BLE 管理（`ble-manager.ts`）

- 基于 `@stoprocent/noble`。
- 按设备名前缀 `OpenCode-` 自动发现配对。
- 自动重连，指数退避（1s → 2s → 4s …，上限默认 30 s）。
- TX 通道（设备 → PC）订阅 notify，接收行解码逐条派发。
- RX 通道（PC → 设备）`writeAsync(..., false)` 走 write-with-response，确保 Windows 下连续写入稳定。
- 写入分片：每片 200 字节，片间延迟 50ms，连续 5 次失败自动断开重连。

---

## 4. 固件端设计

### 4.1 文件清单

```
firmware/xiaozhi-esp32/main/buddy/
├── ble_nus.{h,cpp}           # NimBLE GATT 实现 NUS
├── json_line_parser.{h,cpp}  # 行解析 + 字段抽取
├── buddy_service.{h,cpp}     # 状态机 + loop()
└── buddy_display.{h,cpp}     # LVGL 顶层覆盖
```

### 4.2 BLE NUS（`ble_nus.cpp`）

- 服务 UUID: `6e400001-b5a3-f393-e0a9-e50e24dcca9e`
- RX (PC→Device, write): `...0002...`
- TX (Device→PC, notify): `...0003...`
- 设备名 `OpenCode-XXXX`（取 MAC 末两字节）
- 关键点：
  - 每次 `ble_nus_send` 通过 `ble_gatts_find_chr()` 查找 TX handle（未做注册阶段缓存）。
  - 用 ESP-IDF 包装 `esp_nimble_init()` / `esp_nimble_enable()` 而不是裸 `nimble_port_init()`，与 ESP-IDF Bluetooth 控制器兼容。
  - 广播地址类型由 `ble_hs_id_infer_auto()` 推断，不写死 `BLE_OWN_ADDR_PUBLIC`。
  - RX 特征同时支持 `BLE_GATT_CHR_F_WRITE` 和 `BLE_GATT_CHR_F_WRITE_NO_RSP`（PC 端当前使用 WriteWithResponse）。

### 4.3 JSON 行解析（`json_line_parser.cpp`）

- 不引入 cJSON，纯 `strstr` + `atoi`，避免堆压力。
- 缓冲区 `BUDDY_LINE_MAX = 512`，按 `\n` 切分。
- 心跳/命令分别存到全局 `s_heartbeat / s_command`，外部用 `has_*` 取一次清空标志。

### 4.4 buddy_service 状态机

```
状态: IDLE | THINKING | RUNNING | WAITING | COMPLETED | SLEEPING

派生规则 (buddy_derive_state):
  total == 0           → SLEEPING
  waiting > 0          → WAITING
  running > 0          → RUNNING
  否则                  → IDLE

注意：THINKING 和 COMPLETED 在枚举中存在但不会被 buddy_derive_state 派生。
SLEEPING 通过 buddy_service_loop 中的 60 秒空闲超时设置。

空闲超时:
  60 秒持续 IDLE/COMPLETED → SLEEPING
BLE 无数据超时:
  120 秒无数据 → 强制断开连接
```

### 4.5 LVGL 显示（`buddy_display.cpp`）

- 用 `lv_layer_top()` 顶层覆盖，**不占据主屏**，避免和 xiaozhi-esp32 的 LcdDisplay 抢资源。
- 字体使用：状态标签 `lv_font_montserrat_28`，消息标签 `lv_font_montserrat_20`，token 标签 `LV_FONT_DEFAULT`。
- 所有 LVGL 调用包裹在 `lvgl_port_lock(100)` / `lvgl_port_unlock()` 之间，BLE host task 调用安全。
- 状态颜色：IDLE `#4CAF50`(绿)、THINKING `#FFC107`(琥珀)、RUNNING `#2196F3`(蓝)、WAITING `#FF9800`(橙)、COMPLETED `#8BC34A`(浅绿)、SLEEPING `#607D8B`(蓝灰)。
- 连接指示器：已连接 `#4CAF50`(绿点)、已断开 `#F44336`(红点)。

---

## 5. 关键设计决策

### 5.1 Buddy 与 Blufi 的 NimBLE 互斥（方案 A：时序协调）

**问题**：`xiaozhi-esp32` 的 Wi-Fi 配网模块 Blufi 也使用 NimBLE，与 buddy 同时启动会冲突。

**方案**：**串行占用，按设备状态切换**。

```
[boot] → kDeviceStateStarting
   ├─ 无 Wi-Fi 凭据 → WifiConfiguring → Blufi 占 NimBLE
   │     └─ 配网完成 → NetworkEvent::Connected
   │           └─ Blufi.deinit() 释放 NimBLE
   │                 └─ 状态离开 Starting/WifiConfiguring
   │                       └─ buddy_timer_cb 检测到 → buddy_service_init()
   └─ 有 Wi-Fi 凭据 → 直接 Connecting → Idle → buddy 启动
```

实现位于 `movecall_moji2_esp32c5.cc::buddy_timer_cb`：每秒检查 `Application::GetDeviceState()`，仅当状态离开配网期才启动 buddy。

### 5.2 LVGL 延迟初始化

板级构造函数运行时 LVGL 还未初始化（要等 `Application::Initialize()` 调用 `display->SetupUI()`）。`buddy_display_init()` 不在 ctor 调，而是在第一次 BLE 数据/连接时通过 `s_display_inited` 标志懒加载。

### 5.3 行解码必须返回数组

单条 BLE notification 可能含多条 JSON（合并发送场景）。早期实现只返回首行导致后续行滞留缓冲，被下次到达的数据覆盖才解析，会丢消息。修正后 `createLineDecoder` 在循环中消费所有完整行。

### 5.4 显示用顶层 layer 而非主屏

`lv_obj_create(lv_scr_act())` 会和 xiaozhi 的 chat UI 抢主屏。改用 `lv_layer_top()`，buddy 信息浮在最上层，不影响下层界面。

---

## 6. 端到端时序

```
PC Side                                    Device Side
─────────────────                          ──────────────────
boot
  ├─ noble init
  └─ scan "OpenCode-"
                                           boot
                                             ├─ board ctor  → 仅创建 1s 定时器
                                             ├─ Application::Initialize  → LVGL 就绪
                                             ├─ Wi-Fi 接入
                                             └─ 状态离开 WifiConfiguring
                                                   └─ buddy_timer_cb
                                                         └─ buddy_service_init()
                                                               ├─ json_line_parser_init()
                                                               └─ ble_nus_init()
                                                                     └─ 广播 OpenCode-XXXX
discover OpenCode-XXXX
connect / subscribe TX
                                           BLE_GAP_EVENT_CONNECT
                                             └─ on_ble_connect()
                                                   ├─ ensure_display_inited()
                                                   └─ 显示连接圆点变绿
PC: send {"time":[...]}\n
                                           json_line_parser_feed()
                                             └─ time 行被忽略（v1 不处理）
PC: send {"cmd":"status"}\n
                                           parse_command → strcmp("status")
                                                 └─ ble_nus_send ack
PC: 订阅 OpenCode 事件
PC: encodeHeartbeat → ble write
                                           parse_heartbeat → buddy_display_update
                                                 └─ LVGL 更新状态文字 / token / msg
…
PC stop
                                           BLE_GAP_EVENT_DISCONNECT
                                             └─ on_ble_disconnect → 圆点变红
                                                   重新广播
```

---

## 7. 仓库结构

```
oc_buddy/
├── docs/
│   └── opencode-ble-buddy.md         # 本文件
├── pc/
│   ├── packages/
│   │   ├── core/
│   │   └── plugin/
│   └── docs/superpowers/             # 详细 spec 与 plan
└── firmware/
    ├── main/buddy/                   # 模块原始位置（备份/参考）
    ├── boards/movecall-moji2-esp32c5/  # 集成补丁（参考）
    └── xiaozhi-esp32/                # shallow clone，已落地集成
        ├── main/CMakeLists.txt       # 已添加 buddy 源 + include
        ├── main/buddy/               # 实际编译入口
        └── main/boards/movecall-moji2-esp32c5/movecall_moji2_esp32c5.cc
                                      # 已加 InitializeBuddy + 1s timer
```

---

## 8. 执行方法

### 8.1 PC 端开发

```bash
cd pc
bun install
bun test                 # 129 tests，覆盖 codec/event-mapper/backoff/folder-push/integration/ble-manager/buddy-core/plugin
bun run build            # 三个包的 dist/
```

### 8.1.1 作为 OpenCode Plugin 使用

```ts
import { plugin } from "@opencode-ble-buddy/plugin"
// 在 OpenCode 配置中注册
```

### 8.1.2 作为 MCP Server 使用（已移除）

> MCP Server 适配层因联调中发现事件字段映射 bug 已暂时移除，待后续重新实现。

### 8.2 固件端编译

```bash
cd firmware/xiaozhi-esp32
idf.py set-target esp32c5
idf.py build
idf.py -p COM3 flash monitor
```

板型选择：在 `idf.py menuconfig` 下选 `Xiaozhi Assistant → Board Type → Movecall Moji2 ESP32-C5`。

### 8.3 联调步骤

> **完整真机联调指南见 [`bring-up-guide.md`](bring-up-guide.md)**——包含前置准备、串口排查、BLE 层独立验证、PC 权限设置、不依赖 OpenCode 的事件注入工具、故障判定矩阵和 checklist。下面是浓缩版 happy path。

1. 烧录固件到 Moji 2.0，串口看到 `Buddy service ready, advertising as OpenCode-XXXX`。
2. PC 端启动 plugin 或 mcp-server，noble 扫描应自动发现并连接。
3. 设备屏幕右上角圆点由红变绿即代表连接成功。
4. 在 OpenCode 里发起一次会话，状态文字应跟随 `IDLE → RUN → DONE` 变化。

如果想跳过 OpenCode 直接验证管道，跑 `bun run pc/scripts/inject-events.ts demo` 即可注入一段预设事件流。

---

## 9. 已修复 Bug 索引

| 类别 | 数量 | 代表 |
|------|------|------|
| 编译错误 | 4 | `addr_type` 未定义、`std::min` 缺 include、`ble_hs_id_copy` 不存在、`ble_gap_adv_start` 多参 |
| 功能性错误 | 3 | RX/TX handle 永远为 0、行解码丢消息、display init 时序错 |
| 资源 / 安全 | 3 | LVGL 跨线程未加锁、字体未启用导致链接失败、buddy 与 Blufi NimBLE 冲突 |
| 性能 | 1 | 每次 send 都查 chr handle（已知，暂未优化） |

详见 `pc/docs/superpowers/plans/` 与本仓库 git 历史。

---

## 10. 后续工作

- [ ] 在带 ESP-IDF 的环境跑 `idf.py build` 验证固件编译
- [ ] 增加电池电量推送到屏幕
- [ ] 支持物理按键审批确认（**需要多按键硬件后实现**；Moji 2.0 仅有 BOOT 键已分配给 Wi-Fi 配网 / 语音对话 / press-to-talk，没有空闲手势可分配，且单按键设备误触风险高）
- [ ] 支持多 OpenCode 会话切换显示
- [ ] PC 端发现多个设备时的选择策略（目前是首个匹配）
- [ ] 增加 OTA 升级通道（复用 NUS 还是另开 GATT）
