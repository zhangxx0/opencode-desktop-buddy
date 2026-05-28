// Patched board file for Movecall Moji 2.0 (ESP32-C5) with OpenCode BLE Buddy support
//
// This file should replace the original movecall_moji2_esp32s3.cc in:
//   xiaozhi-esp32/main/boards/movecall-moji2-esp32c5/
//
// Changes from original:
//   1. Added #include "buddy/buddy_service.h"
//   2. Added buddy_service_init() in the board initialization
//   3. Added buddy_service_loop() call in the main loop (via application timer)

#include <esp_log.h>
#include "config.h"
#include "buddy/buddy_service.h"

// The original board initialization code from xiaozhi-esp32 remains unchanged
// below is just the integration points:

// In the board's Initialize() method, add at the end:
//   buddy_service_init();
//   ESP_LOGI(TAG, "BLE Buddy service initialized");

// In the main loop or a 1-second FreeRTOS timer callback:
//   buddy_service_loop();

// In the board's Destroy() method:
//   buddy_service_deinit();

// -------------------------------------------------------------------
// NOTE: This is a patch guide, not a complete board file.
// The actual integration requires:
//
// 1. Copy the buddy/ folder to xiaozhi-esp32/main/buddy/
// 2. Add to xiaozhi-esp32/main/CMakeLists.txt:
//      file(GLOB_RECURSE BUDDY_SOURCES main/buddy/*.cpp)
//      target_sources(${COMPONENT_LIB} PRIVATE ${BUDDY_SOURCES})
//
// 3. Add to xiaozhi-esp32/main/boards/movecall-moji2-esp32c5/movecall_moji2_esp32s3.cc:
//      #include "buddy/buddy_service.h"
//
//    In Initialize() method (after display init):
//      buddy_service_init();
//
//    In the main/timer loop (1 second interval):
//      buddy_service_loop();
//
//    In Destroy() method:
//      buddy_service_deinit();
// -------------------------------------------------------------------
