# 快速联调流程

> 日常开发中修改 PC 端或固件代码后，快速验证端到端效果的操作流程。

---

## PC 端修改

### 1. 构建插件

```powershell
cd D:\PersonProject\oc_buddy\pc
npx tsc -p packages/core/tsconfig.json
npx tsc -p packages/plugin/tsconfig.json
```

> 如果只改了 `core`，不需要重新编译 `plugin`（workspace junction 自动引用最新 dist）。

### 2. 重启 opencode + Moji2

1. **拔掉 Moji2 USB** 重新上电（或按 reset 键）
2. **重启 opencode**

> 必须重启 Moji2：`forceDisconnect` 可能无法真正断开 BLE 链路，设备仍认为已连接而不重新广播。

### 3. 观察设备

- 设备启动后显示 "SLEEPING"（未连接，红色圆点）
- opencode 启动后 ~10 秒内设备应变为 "IDLE"（绿色圆点）
- 发一条消息给 AI，设备变 "RUNNING"，msg 显示 "working..."
- AI 回复结束后，设备应自动变回 "IDLE"

### 4. 查看日志

```powershell
# 插件日志（PC 端）
Get-Content "$env:USERPROFILE\.local\share\opencode\ble-buddy.log" -Tail 30

# 检查心跳成功率
$content = Get-Content "$env:USERPROFILE\.local\share\opencode\ble-buddy.log"
($content | Where-Object { $_ -match "sendHeartbeat result: true" }).Count
($content | Where-Object { $_ -match "sendHeartbeat result: false" }).Count
```

### 5. 固件串口日志（可选）

```powershell
# 从 ESP-IDF PowerShell
cd D:\PersonProject\oc_buddy\firmware\xiaozhi-esp32
idf.py -p COM3 monitor
```

---

## 固件修改

### 1. 同步源码

```powershell
# 源码在 firmware/main/buddy/，构建前同步到 xiaozhi-esp32
Copy-Item D:\PersonProject\oc_buddy\firmware\main\buddy\* `
  D:\PersonProject\oc_buddy\firmware\xiaozhi-esp32\main\buddy\ -Recurse -Force
```

### 2. 编译烧录

```powershell
# ESP-IDF PowerShell
cd D:\PersonProject\oc_buddy\firmware
.\scripts\build.ps1 -Action build

# 烧录
cd xiaozhi-esp32
idf.py -p COM3 flash
```

### 3. 重启 opencode

固件烧录后设备会自动重启，重启 opencode 重新建立 BLE 连接。

---

## 常见问题快速排查

| 现象 | 排查 |
|------|------|
| 扫描不到设备 | 拔掉 Moji2 USB 重新上电；检查 Windows 蓝牙开关 |
| 连上后全部 status: 3 | 检查 `writeAsync` 是否用了 `false`（WriteWithResponse）|
| 设备显示 working 但不变 idle | 检查 `_doSend` 是否完整发送（无中途 break）|
| 多个 opencode 实例冲突 | 检查锁文件 `~/.local/share/opencode/ble-buddy.lock` |
| 数据到设备但不更新显示 | 固件串口看 `heartbeat:` 日志，确认 `running` 值 |

---

## 关键文件速查

| 文件 | 用途 |
|------|------|
| `pc/packages/core/src/ble-manager.ts` | BLE 连接管理、MTU 分片、写入模式 |
| `pc/packages/core/src/buddy-core.ts` | 心跳发送、`_lastSentJson` 去重 |
| `pc/packages/core/src/event-mapper.ts` | opencode 事件 → 心跳状态映射 |
| `pc/packages/plugin/src/index.ts` | 插件入口、文件锁、事件转发 |
| `firmware/main/buddy/ble_nus.cpp` | BLE NUS 服务、handle 管理 |
| `firmware/main/buddy/buddy_service.cpp` | 心跳处理、状态机、超时管理 |
| `firmware/main/buddy/json_line_parser.cpp` | JSON 行解析、状态推导 |
| `firmware/main/buddy/buddy_display.cpp` | LVGL 屏幕渲染 |
| `~/.local/share/opencode/ble-buddy.log` | 插件调试日志 |
| `~/.local/share/opencode/ble-buddy.lock` | 单实例锁文件 |

---

## Windows 环境注意事项

- **没有 bun**：用 `npx tsc -p ...` 替代 `bun run build`
- **PowerShell 执行策略**：`npx` 不能直接用，需 `& "C:\Program Files\nodejs\npx.cmd" tsc ...`
- **BLE 适配器卡死**：关闭再打开 Windows 蓝牙设置，或重启电脑
- **设备不重新广播**：必须物理断电重启 Moji2，不能只按 reset
