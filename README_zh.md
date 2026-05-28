# OpenCode BLE Buddy

中文 | [English](README.md)

通过 BLE 将 OpenCode 会话状态桥接到 ESP32 硬件（Movecall Moji 2.0 / ESP32-C5），实现桌面状态一览显示。

```
oc_buddy/
├── docs/
│   ├── opencode-ble-buddy.md     # 设计文档（从这里开始）
│   ├── bring-up-guide.md         # 真机联调指南
│   ├── debugging-notes.md        # 联调中发现的问题和修复记录
│   └── quick-iteration-flow.md   # 快速迭代开发流程
├── pc/                           # TypeScript 单仓：core + plugin
│   ├── packages/
│   ├── scripts/inject-events.ts  # 手动事件注入工具（无需 OpenCode）
│   └── README.md
└── firmware/                     # ESP32-C5 固件
    ├── main/buddy/               # 模块源码
    ├── scripts/                  # 跨平台构建脚本（.sh + .ps1）
    ├── xiaozhi-esp32/            # 上游项目 shallow clone
    └── README.md
```

## 首次联调

如果你手上有硬件，想从零开始搭建一个可工作的状态显示器，请按照 [`docs/bring-up-guide.md`](docs/bring-up-guide.md) 操作。文档覆盖了前置准备、编译、烧录、手机 BLE 验证、PC 端集成以及每一步的故障排查。

## 快速开始

### PC 端

```bash
cd pc
bun install
bun test                # 129 个测试
bun run build
```

作为 OpenCode 插件使用（在 `opencode.json` 中配置）：

```json
{ "plugin": ["@opencode-ble-buddy/plugin"] }
```

详见 `pc/README.md`。

### 固件端

```bash
cd firmware
./scripts/build.sh                       # bash（Linux/macOS/WSL）
# 或
.\scripts\build.ps1 -Action build        # PowerShell（ESP-IDF 环境）
```

脚本会自动注入 `CONFIG_BOARD_TYPE_MOVECALL_MOJI2_ESP32C5=y` 并执行 `idf.py build`。可用 `flash` / `monitor` / `menuconfig` 替换 action。

详见 `firmware/README.md`。

## 通信协议

兼容 [Claude Desktop Buddy BLE 协议](https://github.com/anthropics/claude-desktop-buddy/blob/master/REFERENCE.md)：

- 基于 BLE 的 Nordic UART Service（`6e400001-...`）
- 换行符分隔的 JSON，每行一条记录
- 设备广播名：`OpenCode-XXXX`（MAC 末两字节）

详细消息格式见 `docs/opencode-ble-buddy.md` §3.2 / §6。

## 文档索引

| 文档 | 用途 |
|------|------|
| `docs/bring-up-guide.md` | **真机联调从这里开始** — 完整联调清单 + 故障排查 |
| `docs/opencode-ble-buddy.md` | 顶层架构、设计决策、端到端时序 |
| `docs/debugging-notes.md` | 联调中遇到的问题和解决方案 |
| `docs/quick-iteration-flow.md` | 日常开发快速迭代流程 |
| `pc/README.md` | TypeScript 包、BLE 管理、测试 |
| `pc/scripts/inject-events.ts` | 不依赖 OpenCode 的事件注入 CLI 工具 |
| `firmware/README.md` | ESP-IDF 集成、构建脚本、运行时行为 |

## 硬件要求

- **设备端**：Movecall Moji 2.0（ESP32-C5，360×360 屏幕）
- **PC 端**：支持 BLE 5.0 的蓝牙适配器（CSR 4.0 不推荐，存在兼容性问题）
- **开发环境**：Bun 1.0+（PC 端）、ESP-IDF v5.3+（固件端）

## 许可证

MIT
