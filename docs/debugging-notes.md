# BLE Buddy 调试笔记

> 记录从固件烧录到端到端链路打通的完整调试过程，涵盖 PC 端（TypeScript/noble）和固件端（ESP-IDF/NimBLE）的所有问题及解决方案。

## 概览

目标：OpenCode 编辑器插件通过 BLE NUS 协议将 AI 会话状态（working/idle/error 等）实时推送到 Moji 2.0（ESP32-C5）设备屏幕显示。

最终结果：**working ↔ idle 双向状态切换稳定工作**。

---

## 问题 1：固件 BLE 写入句柄始终为 0

### 现象

- PC 端 `writeAsync` Promise resolve 成功，但设备屏幕始终显示 "zzz"，无任何状态变化
- Chrome Web Bluetooth 同样报告写入成功但设备无反应
- 固件 `nus_char_access` 回调从未被触发

### 根因

`ble_nus.cpp` 中 `s_rx_handle` 和 `s_tx_handle` **始终为 0**。

```cpp
// 错误做法：ble_gatts_add_svcs 之后立即查找，handles 尚未生效
ble_gatts_add_svcs(&gatt_svcs);
ble_gatts_find_chr(...)  // 返回 0
```

NimBLE 的 service 注册是延迟生效的，`ble_gatts_add_svcs` 只是注册定义，**handles 要等到 BLE 协议栈同步后才分配**。

### 解决方案

将 `ble_gatts_find_chr` 调用移到 `ble_on_sync` 回调中：

```cpp
static void ble_on_sync(void) {
    // ...
    ble_gatts_find_chr(&nus_svc_uuid, &nus_rx_uuid, NULL, &s_rx_handle);
    ble_gatts_find_chr(&nus_svc_uuid, &nus_tx_uuid, NULL, &s_tx_handle);
    ESP_LOGI("BleNus", "NUS handles: RX=%d TX=%d", s_rx_handle, s_tx_handle);
    // RX=16, TX=18 ✓
}
```

### 文件

- `firmware/main/buddy/ble_nus.cpp`

---

## 问题 2：opencode 多实例 BLE 连接冲突

### 现象

- opencode 每个会话创建 **7 个插件实例**，各自在独立 V8 上下文中运行
- 多个实例同时启动 BLE 扫描和连接，导致写入冲突和连接不稳定
- `globalThis` 和模块级变量在实例间不共享

### 根因

opencode 插件架构：每个工具调用/事件处理可能在独立的 V8 isolate 中执行。7 个实例同时尝试连接同一个 BLE 设备。

### 解决方案

**原子文件锁** — 用 `openSync(path, "wx")` 的排他创建实现单实例控制：

```typescript
function tryAcquireLock(): boolean {
  try {
    const fd = openSync(LOCK_PATH, "wx")  // 排他创建
    writeSync(fd, INSTANCE_ID)
    closeSync(fd)
    return true
  } catch {
    // 检查是否过期锁（30秒）
    if (Date.now() - statSync(LOCK_PATH).mtimeMs > 30000) {
      unlinkSync(LOCK_PATH)
      // 重试获取...
    }
    return false
  }
}
```

非锁持有者实例跳过所有 BLE 操作（`isLockHolder` flag）。

### 文件

- `pc/packages/plugin/src/index.ts`
- 锁文件路径：`~/.local/share/opencode/ble-buddy.lock`

---

## 问题 3：Windows NobleWinrt WriteWithoutResponse 全部 status: 3

### 现象

- `writeAsync(data, true)` (WriteWithoutResponse) 第一次小包（28 字节）成功
- 第二次写入（286+ 字节）返回 `Error: status: 3`
- 之后所有写入（包括小包）持续 status: 3
- BLE 链路层连接仍然 active（设备显示 "connected"），无 disconnected 事件

### 排查过程

1. **独立测试脚本** `test-ble-raw.mjs` 能成功写入 → 排除固件问题
2. **Chrome Web Bluetooth** 写入成功 → 确认固件 OK
3. **小包成功大包失败** → 怀疑 MTU 分片问题
4. 添加 200 字节分片后，**第一个包成功，后续包仍失败** → 不是纯 MTU 问题
5. 发现 WriteWithoutResponse 在 Windows BLE 栈上**连续写入不可靠**

### 根因

NobleWinrt（Windows RT BLE 绑定）的 `writeAsync(data, true)` (WriteWithoutResponse) 在连续写入场景下不稳定：
- 第一次写入可能成功
- 后续写入返回 status: 3（`GATT_COMMUNICATION_FAIL`）
- 一旦失败，后续所有写入持续失败
- BLE 链路层连接不会断开，导致无法触发重连

### 之前的错误结论

> "writeAsync(data, false) (WriteWithResponse) 会导致 BLE 断连"

这个结论是**错误的**。当时断连的真正原因是固件 handle 为 0（问题 1），写入操作落到了无效 handle 上。

### 解决方案

改用 **WriteWithResponse** (`writeAsync(data, false)`)：

```typescript
await this.rxCharacteristic.writeAsync(chunk, false)  // WriteWithResponse
```

配合 **200 字节分片** 避免超 MTU：

```typescript
private static readonly CHUNK_SIZE = 200

for (let offset = 0; offset < buf.length; offset += CHUNK_SIZE) {
  const chunk = buf.subarray(offset, Math.min(offset + CHUNK_SIZE, buf.length))
  await this.rxCharacteristic.writeAsync(chunk, false)
  if (offset + CHUNK_SIZE < buf.length) {
    await new Promise(r => setTimeout(r, 50))  // 片间 50ms 间隔
  }
}
```

**验证结果：48 次心跳全部成功，0 失败，0 断连。**

### 文件

- `pc/packages/core/src/ble-manager.ts`

---

## 问题 4：连续失败后连接进入僵死状态

### 现象

- WriteWithoutResponse 失败后，连接仍显示 "connected"
- 设备不会重新广播，PC 端扫描无法发现设备
- 重启 opencode 后仍无法连接

### 解决方案

**连续失败自动断连重连**：

```typescript
private _consecutiveFailures = 0
private static readonly MAX_CONSECUTIVE_FAILURES = 5

// 在 send() catch 中
this._consecutiveFailures++
if (this._consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
  this.forceDisconnect()  // 主动断连，触发重连流程
}
```

### 文件

- `pc/packages/core/src/ble-manager.ts`

---

## 问题 5：AI 回复结束后设备仍显示 "run working"，不转 idle

### 现象

- PC 端 `sendHeartbeat` 正确生成 idle 心跳（`running:0, msg:"idle"`）
- `sendHeartbeat result: true` 显示成功
- 但设备屏幕持续显示 "run"，不变为 "idle"
- 有时短暂闪过 idle（~24ms），立即又被 working 覆盖

### 排查过程

**阶段 1：怀疑事件映射错误**

检查 `event-mapper.ts` 和 `onSessionStatus` 逻辑。发现 `session.status {type: "busy"}` 会在 `session.idle` 之后到达，覆盖 idle 状态。但实际上这是正常的时序（新消息触发了新的 busy），idle 确实存在了一段时间。

**阶段 2：发现 `_writeChain` 队列堆积**

```typescript
// 旧逻辑：每个 send 都排入 Promise 链
this._writeChain = this._writeChain.then(sendFn, () => false)
```

AI 回复期间每秒产生几十个事件，每个触发一次 `sendHeartbeat` → `send()`。所有调用排入 `_writeChain` 队列。即使状态已变为 idle，队列中仍有上百个 working... 心跳等待发送。

**阶段 3：改为"只发最新"模式**

```typescript
// 新逻辑：只保留最新数据
async send(data: string): Promise<boolean> {
  this._pendingSend = data  // 覆盖旧的 pending 数据
  if (!this._writing) this._drainWrites()
  return true
}
```

但引入了新问题：**发送中断导致设备收到不完整 JSON**。

```typescript
// 中断发送的代码（已移除）
for (let offset = 0; offset < buf.length; offset += CHUNK_SIZE) {
  if (this._pendingSend !== null) break  // ← 中断！\n 丢失
  // ...
}
```

**阶段 4：最终修复**

**不在发送中途中断**。当前数据必须完整发送完毕（包括 `\n`），然后再检查是否有更新的数据：

```typescript
private async _drainWrites(): Promise<void> {
  this._writing = true
  while (this._pendingSend !== null) {
    const data = this._pendingSend
    this._pendingSend = null
    await this._doSend(data)  // 完整发送，不中断
  }
  this._writing = false
}
```

### 根因总结

两层问题叠加：

1. **队列堆积**：旧 `_writeChain` 模式下，AI 回复期间产生的 working... 心跳排队等待发送，idle 心跳排在后面等不到执行
2. **发送中断**：改为"只发最新"后，中途中断发送导致设备收到不含 `\n` 的不完整 JSON 行，`json_line_parser` 丢弃该行

### 文件

- `pc/packages/core/src/ble-manager.ts`（send 队列逻辑）
- `pc/packages/core/src/buddy-core.ts`（`_lastSentJson` 去重）

---

## 其他修复

### UUID 比较错误

noble 返回的 UUID 不含破折号，NUS service UUID 比较失败。添加 `norm()` 函数去除破折号后比较。

### 事件数据结构

opencode SDK 事件结构是 `{ type, properties }`，不是 `{ type, data }`。修正 `processEvent` 调用：

```typescript
core.processEvent({ type: event.type, data: event.properties ?? {} })
```

### 连接后延迟

NUS characteristic 发现后延迟 1 秒再开始写入，避免 BLE 栈未就绪：

```typescript
await new Promise(r => setTimeout(r, 1000))
```

---

## 关键设计决策

| 决策 | 选择 | 原因 |
|------|------|------|
| BLE 写入模式 | WriteWithResponse | NobleWinrt 的 WriteWithoutResponse 在连续写入场景不稳定 |
| MTU 分片大小 | 200 字节 | 安全值，低于协商后的 ATT MTU（通常 247） |
| 多实例控制 | 原子文件锁 (`openSync("wx")`) | `globalThis` 在独立 V8 上下文间不共享 |
| 发送队列 | "只发最新"模式 | 避免过时数据堆积，idle 状态能立即生效 |
| 分片中断 | 不中断 | 必须完整发送含 `\n` 的 JSON 行，否则设备端丢弃 |

## 测试工具

- `test-ble-raw.mjs` — 独立 noble 测试脚本，验证 BLE 写入模式（待清理）
- `test-ble-web.html` — Chrome Web Bluetooth 测试页面（待清理）
- `ble-buddy.log` — 插件调试日志，路径 `~/.local/share/opencode/ble-buddy.log`

## 固件端调试

- `ESP_LOGI` 打印每次心跳解析结果（计划降级为 `ESP_LOGD`）
- `BLE_GAP_EVENT_MTU` 日志显示 MTU 协商结果
- 120 秒无数据自动断连保护
- 60 秒 idle 后进入 sleep 模式
