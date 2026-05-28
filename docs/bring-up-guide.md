# OpenCode BLE Buddy — 真机联调指南

按本文步骤可以从零完成 PC 与 Moji 2.0 (ESP32-C5) 的真机联调。每一步都给出**命令、预期输出、卡住时怎么办**。

> 适用场景：第一次拿到硬件、CI 环境换机、固件大改后回归。
> 配套工具：[`pc/scripts/inject-events.ts`](../pc/scripts/inject-events.ts) 不依赖 OpenCode 也能验证管道。

---

## 0. 前置准备清单

按这个顺序检查，缺一项都先补齐再往下走。

### 0.1 硬件

| 项 | 要求 |
|----|------|
| 板卡 | Movecall Moji 2.0 (ESP32-C5)，自带 360×360 ST77916 屏幕、ES8311 codec、单 BOOT 键 |
| 数据线 | USB-C，**必须能传数据**（注意有些充电线只走 5V，看不到串口） |
| 主机 | 一台能装 ESP-IDF 的 Linux/macOS/Windows，且 **BLE 适配器可用** |
| 可选 | 手机一台（装 nRF Connect 或 LightBlue），用于 BLE 层独立验证 |

### 0.2 软件版本

```bash
idf.py --version          # 期望 v5.3 或更高
bun --version             # 期望 1.0+
git --version
```

ESP-IDF 安装：
- Windows: <https://dl.espressif.com/dl/esp-idf/> → 安装后用"ESP-IDF X.X PowerShell"开 shell
- Linux/macOS: `git clone --recursive https://github.com/espressif/esp-idf.git && cd esp-idf && ./install.sh && . ./export.sh`

每次开新 shell 都要重新 `. $IDF_PATH/export.sh`（Windows 用专用 PS）。验证：

```bash
idf.py --version
# v5.3.1-...
```

### 0.3 BLE 主机权限

| 平台 | 需要做的事 | 验证命令 |
|------|----------|----------|
| **Linux** | `sudo apt install libbluetooth-dev`；运行进程要 root 或 `sudo setcap 'cap_net_raw,cap_net_admin+eip' $(which node)` | `bluetoothctl show` 应见 `Powered: yes` |
| **macOS** | 第一次跑 `bun` 会弹"允许蓝牙"，授权后**重启 terminal** | System Settings → Privacy & Security → Bluetooth 里看到 Terminal |
| **Windows** | 系统蓝牙打开即可（WinRT 已含在 `@stoprocent/noble`） | Settings → Bluetooth & devices → 显示 ON |

---

## 1. 构建固件

### 1.1 拉取 xiaozhi-esp32 上游（首次）

```bash
cd firmware
git clone --depth 1 https://github.com/78/xiaozhi-esp32.git
```

如果你拿到的仓库已经有 `firmware/xiaozhi-esp32/` 目录，跳过此步。

### 1.2 编译

```bash
cd firmware
# Linux/macOS/WSL
./scripts/build.sh esp32c5 movecall-moji2-esp32c5 build

# Windows ESP-IDF PowerShell
.\scripts\build.ps1 -Target esp32c5 -Board movecall-moji2-esp32c5 -Action build
```

预期关键日志：

```
[build] target=esp32c5 board=movecall-moji2-esp32c5 action=build
[build] enabling CONFIG_BOARD_TYPE_MOVECALL_MOJI2_ESP32C5 in sdkconfig
...
[976/976] Generating binary image from built executable
Project build complete. To flash, run:
 idf.py flash
```

末尾必须看到 **`Project build complete`**。

### 1.3 编译失败怎么办

| 报错关键字 | 原因 | 修法 |
|-----------|------|------|
| `idf.py not on PATH` | 没激活 ESP-IDF | 重新 `. $IDF_PATH/export.sh` |
| `target esp32c5 not supported` | ESP-IDF 版本太旧 | 升到 v5.3+ |
| `CMake Error` 说找不到 `buddy/*.cpp` | shallow clone 时 buddy 目录没拷过去 | `git status` 看 `firmware/xiaozhi-esp32/main/buddy/`，不应为空 |
| `multiple definition of nimble_port_init` | Blufi 和 buddy 的 NimBLE 双初始化 | 确认用了 `esp_nimble_init()` 而非裸 `nimble_port_init()` |
| `lv_font_montserrat_28 undefined` | sdkconfig 未启用 montserrat 字体 | 在 menuconfig 中启用 `LV_FONT_MONTSERRAT_20` 和 `LV_FONT_MONTSERRAT_28` |
| `region IRAM overflowed` | 内存超限 | 在 menuconfig 里关一些可选 codec / wake words |

---

## 2. 找到串口

固件编译完后必须知道板子在哪个端口。**不要靠肉眼猜**。

### 2.1 不插板子先记录基线

| 平台 | 命令 |
|------|------|
| Linux | `ls /dev/ttyUSB* /dev/ttyACM* 2>/dev/null` |
| macOS | `ls /dev/cu.*` |
| Windows | PowerShell: `Get-PnpDevice -Class Ports` |

### 2.2 插板子（USB-C 接电脑）后再记录一次

新增的那一项就是板子。常见值：

- Linux: `/dev/ttyUSB0` 或 `/dev/ttyACM0`
- macOS: `/dev/cu.usbserial-XXXX` 或 `/dev/cu.usbmodemXXXX`
- Windows: `COM3` / `COM4` / ...

如果什么都没新增：

| 现象 | 处理 |
|------|------|
| `lsusb` 看不到设备 | USB 线只能充电，换一根 |
| Linux 看到 USB 但没出 `/dev/tty*` | `dmesg \| tail -20` 看驱动报错；常见是 CH340/CP210x 驱动缺失 |
| Windows 设备管理器有黄色感叹号 | 装对应 USB-Serial 驱动（CP210x / CH340） |
| macOS 不弹任何东西 | 先看 System Information → USB；再去 <https://github.com/WCHSoftGroup/ch34xser_macos> 装驱动 |

把端口记成环境变量后续直接用：

```bash
# Linux/macOS
export PORT=/dev/ttyUSB0
# Windows
$env:PORT="COM3"
```

---

## 3. 烧录与首次启动

### 3.1 erase + flash + monitor 三连（首次推荐）

烧录前**先擦写一次**避免旧固件残留：

```bash
cd firmware/xiaozhi-esp32
idf.py -p $PORT erase-flash
idf.py -p $PORT flash monitor
```

> 卡在 "Connecting...." 几秒后失败：按住板子 BOOT 键不放，再按 RESET（或重新插 USB），etoile 进入 download 模式后松开 BOOT。

烧录完会自动进入串口 monitor。**不要 Ctrl+C，看完日志再说**。

### 3.2 预期启动日志

按时间顺序应该看到（关键标记加粗）：

```
ESP-ROM:esp32c5-...
...
I (xxx) cpu_start: App version: ...
I (xxx) MovecallMoji2ESP32C5: Initialize SPI bus
I (xxx) MovecallMoji2ESP32C5: Init St77916 display     ← 屏幕应该亮起
I (xxx) MovecallMoji2ESP32C5: Install panel IO
I (xxx) main_task: Returned from app_main()
I (xxx) Application: Initialize
...
I (xxx) wifi_board: WiFi config mode (no creds)        ← 第一次烧没 Wi-Fi 是正常的
I (xxx) Blufi: ...                                     ← 如果开了 Blufi 会看到
```

> 这个阶段 **buddy 服务还没启动**——它需要等 Wi-Fi 连上以后才会拿走 NimBLE。这是设计如此（详见 `opencode-ble-buddy.md` §5.1）。

退出 monitor：`Ctrl+]`（macOS 是 Ctrl+]）。

### 3.3 没看到屏幕亮 / 没日志

| 现象 | 排查 |
|------|------|
| monitor 一直空白 | 波特率不对？`idf.py monitor` 默认 115200，如果 menuconfig 改过要保持一致 |
| 一直在重启循环 | 看 `Guru Meditation` 之类 panic，多半是 partition 没 erase 导致的；重新 `erase-flash` |
| 屏幕黑但日志正常 | LCD 初始化失败；看是不是 SPI 引脚 menuconfig 被改过 |

---

## 4. 完成 Wi-Fi 配网（让 buddy 真正启动）

第一次烧录设备**没有 Wi-Fi 凭据**，buddy 服务此时不会启动。必须先让它连上 Wi-Fi。

### 4.1 配网方式（看 sdkconfig）

```bash
cd firmware/xiaozhi-esp32
grep -E "BLUFI|WIFI_PROVISIONING" sdkconfig
```

| 配置 | 配网方式 |
|------|---------|
| `CONFIG_USE_ESP_BLUFI_WIFI_PROVISIONING=y` | 用 ESP Blufi App（蓝牙）配 |
| `CONFIG_USE_AP_WIFI_PROVISIONING=y` | 设备开热点，手机连进去访问 192.168.4.1 |
| 都没开 | 默认走 AP 模式 |

### 4.2 配网完成的标志

无论哪种方式，串口里**必须**看到：

```
I (xxx) wifi_board: Connected to WiFi: <SSID>
...
I (xxx) MovecallMoji2ESP32C5: Starting buddy service (post-config)   ← 关键
I (xxx) BuddyService: Initializing buddy service
I (xxx) BuddyService: Buddy service ready, advertising as OpenCode-XXXX
```

如果只看到 "Connected to WiFi" 但没出现 "Starting buddy service"，说明 `buddy_timer_cb` 状态判断有问题。重启板子重试，仍不出就抓完整 log。

### 4.3 写下设备名

`OpenCode-XXXX` 后四个字符是 MAC 末两字节，**记下来**，后面 PC 端要按这个名字配对。

---

## 5. 用手机独立验证 BLE 层（强烈推荐）

跳过 PC 代码，直接用 **nRF Connect**（Android/iOS 都有）或 **LightBlue**（iOS）排除"是设备问题还是 PC 问题"。

### 5.1 步骤

1. 手机蓝牙打开
2. 打开 nRF Connect → SCANNER 标签
3. 顶部输入框搜 `OpenCode`
4. 列表里出现 `OpenCode-XXXX`
5. 点 CONNECT
6. 展开 "Unknown Service" `6e400001-...`
7. 找到 RX 特征值 `...0002...`：点上行的下载图标 → Send Value → 输入：

   ```text
   {"cmd":"status"}
   ```

   注意要选 **UTF-8 + 加换行符**（nRF Connect 在 New Value 里有"text"模式 + "Value with newline"），或者直接选 byte mode 输入：

   ```text
   7B 22 63 6D 64 22 3A 22 73 74 61 74 75 73 22 7D 0A
   ```

8. 找到 TX `...0003...`，点 ↓ 三箭头开 Notifications
9. 应该收到 ack：

   ```json
   {"ack":"status","ok":true,"data":{"name":"MojiBuddy","sec":false}}
   ```

### 5.2 这一步成功意味着

- BLE 广播 ✅
- GATT 服务注册 ✅
- RX/TX handle 抓取正确 ✅
- JSON 行解析器工作正常 ✅

**任何后续 PC 端故障都不再是设备的锅**，可以放心换 PC 端的代码。

如果这一步失败，回到第 4 步，确认 buddy_service 真的启动了。

---

## 6. PC 端环境

### 6.1 安装依赖

```bash
cd pc
bun install
```

预期：`Done in X.XXs` 没有红色 error。

### 6.2 跑一次单测

```bash
cd pc
bun test
```

预期最后两行：

```
129 pass
0 fail
```

如果有失败，**修完再继续**——单测不过基本不用试真机。

### 6.3 BLE 权限验证

```bash
# Linux
getcap $(which node) 2>/dev/null   # 应该看到 cap_net_raw,cap_net_admin+eip
# 如果没有，且不打算 root：
sudo setcap 'cap_net_raw,cap_net_admin+eip' $(which node)

# macOS：什么都不用做。第一次跑会弹权限框
# Windows：什么都不用做
```

---

## 7. PC ↔ 设备 联调（不依赖 OpenCode）

用 `inject-events.ts` 手动喂事件，最快验证整条管道。

### 7.1 跑 demo

```bash
cd pc
bun run scripts/inject-events.ts demo
```

预期日志：

```
[inject] starting BLE manager (scanning for OpenCode-* devices)
[inject] waiting up to 30s for connection ...
[inject] connected
[inject] running 10-step demo (~17s)
[inject] -> session.created
[inject]    heartbeat sent=true total=1 running=1 waiting=0 msg="working..."
[inject] -> tool.execute.before
[inject]    heartbeat sent=true total=1 running=1 waiting=0 msg="running: Read"
...
[inject] -> permission.asked
[inject]    heartbeat sent=true total=1 running=0 waiting=1 msg="approve: Bash"
...
[inject] demo complete
[inject] holding connection for 5s ...
[inject] done
```

### 7.2 设备屏幕预期

按 demo 步骤推进，每一行变化应能看到：

| 阶段 | 中间大字 | 颜色 | 圆点 |
|------|---------|------|------|
| 启动 | `IDLE` | 绿 | 红（未连） |
| connected | `IDLE` | 绿 | 绿 |
| session.created | `RUNNING` | 蓝 | 绿 |
| tool.execute.before Read | `RUNNING` | 蓝 | 绿 |
| permission.asked | `WAITING` | 橙 | 绿 |
| permission.replied | `RUNNING` | 蓝 | 绿 |
| session.idle | `IDLE` | 绿 | 绿 |
| 脚本退出 | `IDLE` | 绿 | 红（断开） |

下方"tokens" 行应从 0 涨到 60。

### 7.3 单步注入

如果想盯一个具体场景：

```bash
bun run scripts/inject-events.ts running    # 只送 1 个 running 会话
bun run scripts/inject-events.ts approve    # 触发审批等待
bun run scripts/inject-events.ts idle       # 测试 IDLE 切换
bun run scripts/inject-events.ts error      # 测试错误显示
```

### 7.4 卡在 "waiting up to 30s for connection"

| 怀疑 | 验证 |
|------|------|
| 设备没 advertising | 串口看到 `Buddy service ready, advertising as ...` 没？没就回第 4 步 |
| PC BLE 没开 | `bluetoothctl show` (Linux) / 系统蓝牙开关 |
| 权限不够 | Linux 没 `setcap`，macOS 没在 Privacy 列表 |
| 设备名前缀错 | `BUDDY_DEVICE_PREFIX=OpenCode- bun run ...` 显式指定 |
| 距离/干扰 | 拉近到 30cm 内重试 |

---

## 8. 接入真实 OpenCode

### 8.1 选适配方式

| 方式 | 用法 | 适用场景 |
|------|------|---------|
| Plugin | 改 OpenCode 配置 | 你能改 OpenCode 配置文件 |

### 8.2 Plugin 方式

```bash
# 1. 构建 plugin
cd pc
bun run build

# 2. 在 OpenCode 项目的 opencode.json 里加：
{
  "plugin": ["@opencode-ble-buddy/plugin"]
}

# 3. 启动 OpenCode
opencode
```

OpenCode 启动时屏幕应在几秒内由"未连"切到"IDLE 已连"。然后随便问 OpenCode 一个会话，看屏幕状态字会变。

### 8.3 端到端流量验证

在 OpenCode 跑一个会话：

```text
> run: ls -la /tmp
```

设备屏幕应：

1. 立刻变 `RUNNING`，下方 msg = "running: Bash"
2. ~1s 后命令执行完，回到 `RUNNING` (working...)
3. OpenCode 输出后变 `IDLE`
4. tokens 行有累加

---

## 9. 故障判定矩阵

| 现象 | 优先怀疑 | 验证命令/操作 | 修法 |
|------|---------|--------------|------|
| 设备屏幕黑 | LCD 接线/驱动 | 看串口 `Init St77916 display` | 重烧固件 |
| 屏幕亮但圆点一直红 | BLE 没连上 | nRF Connect 能否连 | 见 § 5.1 故障 |
| 圆点变绿但状态不更新 | 行解码丢包 / 事件未匹配 | 串口看是否在打 `Command:` 日志 | 检查 PC 端 EventMapper 是否覆盖该事件类型 |
| `inject-events.ts demo` 全程没动屏 | core.processEvent 返回 null | 加 `console.log` 看是否所有事件都被识别 | 排查事件类型字段 |
| OpenCode 集成无反应 | 事件未被订阅 | 看 OpenCode 日志，plugin/mcp 是否加载 | 重新 `bun run build` 后重启 |
| 心跳更新但 token 不变 | usage 字段缺失 | 看 OpenCode 是否在 `message.updated` 里带 `usage.output_tokens` | 升级 OpenCode 或补 EventMapper |
| 屏幕字超出 / 错位 | LVGL 字体问题 | 串口 `LV_USE_FONT_*` 报错 | `buddy_display.cpp` 改用 `LV_FONT_DEFAULT` |
| 长时间运行后崩 | 内存泄漏 / 重连风暴 | 串口 `heap` 数值是否持续下降 | 抓 backtrace |
| Wi-Fi 连了但 buddy 不启动 | `buddy_timer_cb` 状态判断 | 串口看 DeviceState 的转换 | 见 § 4.2 |

---

## 10. 真机联调 Checklist

把这一段当作每次重烧/重连后的快速复验：

- [ ] `idf.py --version` ≥ v5.3
- [ ] `idf.py build` 看到 `Project build complete`
- [ ] 串口端口已知（`$PORT`）
- [ ] `idf.py -p $PORT flash monitor` 启动后屏幕亮起
- [ ] Wi-Fi 已连，串口看到 `Starting buddy service (post-config)`
- [ ] `OpenCode-XXXX` 在 nRF Connect 可见，能写 RX 收 TX ack
- [ ] `cd pc && bun test` 129 pass / 0 fail
- [ ] BLE 主机权限就绪
- [ ] `bun run scripts/inject-events.ts demo` 跑通，屏幕状态按预期切换
- [ ] OpenCode 集成（Plugin 或 MCP）跑一个真会话，屏幕跟着动

---

## 11. 已知坑点

1. **第一次拉 xiaozhi-esp32 后**，本仓库的 `firmware/main/buddy/*` 已经被 copy 到 `firmware/xiaozhi-esp32/main/buddy/`，但 git 不会跟踪 xiaozhi-esp32 子目录的改动。如果你 `git pull` 上游 xiaozhi-esp32，可能丢失 buddy 模块和 CMakeLists 补丁。建议：要么把 xiaozhi-esp32 改成 git submodule，要么固定 commit 不更新。
2. **Blufi 与 buddy 互斥**：buddy 等到 Wi-Fi 已连接才启动。如果你测试时一直在配网状态，不会看到 advertising。
3. **noble 在 Windows ARM**：实测 WSL 内 noble 不工作（WSL 不直通蓝牙），必须在 Windows 主机上跑 PC 端。
4. **macOS 13+ 的隐私授权**：第一次 deny 后再开启需要手动添加 Terminal/iTerm，否则 noble 永远拿不到权限。
5. **波特率匹配**：xiaozhi-esp32 默认 460800，如果 monitor 看到乱码先确认 `idf.py monitor` 用的波特率与 menuconfig 一致。

---

## 12. 找谁

- 设计文档：`docs/opencode-ble-buddy.md`
- 固件细节：`firmware/README.md`
- PC 包细节：`pc/README.md` / 各 `packages/*/README.md`
- 实现计划：`pc/docs/superpowers/plans/2026-05-14-opencode-ble-buddy-pc.md`

如果某一步反复卡，把以下信息打包贴出来：

```bash
# 串口 log
idf.py -p $PORT monitor 2>&1 | tee monitor.log

# PC 端 log
bun run scripts/inject-events.ts demo 2>&1 | tee inject.log

# 系统信息
uname -a
idf.py --version
bun --version
```
