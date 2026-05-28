# OpenCode BLE Buddy - ESP32 Firmware Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans.

**Goal:** Build the ESP32-C5 firmware buddy module that integrates into xiaozhi-esp32, providing BLE NUS connectivity for OpenCode status display.

**Architecture:** A `buddy/` module under xiaozhi-esp32's `main/` directory. When BLE is connected from PC, the buddy display takes over the screen showing OpenCode session status with animations. When disconnected, normal xiaozhi AI mode runs unchanged.

**Tech Stack:** ESP-IDF (C++), NimBLE, xiaozhi-esp32 Display/LVGL APIs.

**Target Hardware:** Moji 2.0 (ESP32-C5, 360x360 QSPI ST77916, ES8311 audio, BOOT button GPIO_28).

**Spec:** `pc/docs/superpowers/specs/2026-05-14-opencode-ble-buddy-design.md`

---

## File Structure

```
firmware/
├── README.md                          # Build and flash instructions
├── main/
│   └── buddy/
│       ├── buddy_service.h            # Service entry point
│       ├── buddy_service.cpp          # State machine + event dispatch
│       ├── ble_nus.h                  # BLE NUS service wrapper
│       ├── ble_nus.cpp                # NimBLE-based NUS implementation
│       ├── json_line_parser.h         # Minimal JSON line parser
│       ├── json_line_parser.cpp       # Parse heartbeat/commands
│       ├── buddy_display.h            # Buddy display adapter
│       └── buddy_display.cpp          # LVGL status rendering
└── boards/
    └── movecall-moji2-esp32c5/
        └── movecall_moji2_esp32c5.cc  # Patched board file with buddy init
```

---

### Task 1: Project Scaffold and README

**Files:**
- Create: `firmware/README.md`
- Create: `firmware/main/buddy/` directory
- Create: `firmware/boards/movecall-moji2-esp32c5/` directory

- [ ] **Step 1: Create directories**

```
mkdir -p firmware/main/buddy
mkdir -p firmware/boards/movecall-moji2-esp32c5
```

- [ ] **Step 2: Write README.md with build instructions**

- [ ] **Step 3: Commit**

```bash
git add firmware/
git commit -m "chore(firmware): scaffold firmware directory structure"
```

---

### Task 2: JSON Line Parser

**Files:**
- Create: `firmware/main/buddy/json_line_parser.h`
- Create: `firmware/main/buddy/json_line_parser.cpp`

The parser accumulates bytes until `\n`, then extracts top-level JSON fields using minimal string scanning (no cJSON dependency for v1).

- [ ] **Step 1: Write json_line_parser.h**

- [ ] **Step 2: Write json_line_parser.cpp**

- [ ] **Step 3: Commit**

```bash
git commit -m "feat(firmware): add minimal JSON line parser for NUS protocol"
```

---

### Task 3: BLE NUS Service

**Files:**
- Create: `firmware/main/buddy/ble_nus.h`
- Create: `firmware/main/buddy/ble_nus.cpp`

Implements the Nordic UART Service using NimBLE. Advertises as `OpenCode-XXXX` (last 2 bytes of MAC).

- [ ] **Step 1: Write ble_nus.h**

- [ ] **Step 2: Write ble_nus.cpp**

- [ ] **Step 3: Commit**

```bash
git commit -m "feat(firmware): add BLE NUS service with NimBLE"
```

---

### Task 4: Buddy Display Adapter

**Files:**
- Create: `firmware/main/buddy/buddy_display.h`
- Create: `firmware/main/buddy/buddy_display.cpp`

Renders buddy state on the 360x360 display using LVGL. Shows status text, token counter, and state animation.

- [ ] **Step 1: Write buddy_display.h**

- [ ] **Step 2: Write buddy_display.cpp**

- [ ] **Step 3: Commit**

```bash
git commit -m "feat(firmware): add buddy display with LVGL status rendering"
```

---

### Task 5: Buddy Service (Orchestrator)

**Files:**
- Create: `firmware/main/buddy/buddy_service.h`
- Create: `firmware/main/buddy/buddy_service.cpp`

Main orchestrator that connects BLE NUS, JSON parser, and display.

- [ ] **Step 1: Write buddy_service.h**

- [ ] **Step 2: Write buddy_service.cpp**

- [ ] **Step 3: Commit**

```bash
git commit -m "feat(firmware): add buddy service orchestrator"
```

---

### Task 6: Board Integration Patch

**Files:**
- Create: `firmware/boards/movecall-moji2-esp32c5/movecall_moji2_esp32c5.cc`

Patched board file that initializes BuddyService alongside normal xiaozhi initialization.

- [ ] **Step 1: Write patched board file**

- [ ] **Step 2: Commit**

```bash
git commit -m "feat(firmware): add Moji 2.0 board integration patch"
```

---

### Task 7: Update Root README

- [ ] **Step 1: Update root README with firmware section**

- [ ] **Step 2: Final commit**
