#include "buddy_service.h"
#include "ble_nus.h"
#include "json_line_parser.h"
#include "buddy_display.h"

#include <esp_log.h>
#include <host/ble_gap.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>
#include <cstring>

static const char* TAG = "BuddyService";
static bool s_initialized = false;
static bool s_ble_connected = false;
static buddy_state_t s_last_state = BUDDY_STATE_IDLE;
static int s_idle_seconds = 0;
static int s_no_data_seconds = 0;
static const int SLEEP_TIMEOUT_SEC = 60;
static const int BLE_TIMEOUT_SEC = 120;

static void on_ble_data(const uint8_t* data, size_t len) {
    s_no_data_seconds = 0;
    json_line_parser_feed((const char*)data, len);

    if (json_line_parser_has_heartbeat()) {
        buddy_heartbeat_t hb = json_line_parser_get_heartbeat();
        buddy_state_t state = buddy_derive_state(&hb);
        ESP_LOGI(TAG, "heartbeat: total=%d running=%d waiting=%d state=%d msg=%s",
                 hb.total, hb.running, hb.waiting, state, hb.msg);
        buddy_display_update(&hb);

        if (state != s_last_state) {
            s_last_state = state;
            s_idle_seconds = 0;
            ESP_LOGI(TAG, "State changed to %d", state);
        }
    }

    while (json_line_parser_has_command()) {
        buddy_command_t cmd = json_line_parser_get_command();
        ESP_LOGI(TAG, "Command: %s", cmd.cmd);

        if (strcmp(cmd.cmd, "status") == 0) {
            char ack[128];
            snprintf(ack, sizeof(ack),
                     "{\"ack\":\"status\",\"ok\":true,\"data\":{\"name\":\"MojiBuddy\",\"sec\":false}}\n");
            ble_nus_send((const uint8_t*)ack, strlen(ack));
        }
    }
}

static void on_ble_connect(void) {
    ESP_LOGI(TAG, "BLE connected");
    s_ble_connected = true;
    s_idle_seconds = 0;
    buddy_display_show_connected(true);
    buddy_display_show_state(BUDDY_STATE_IDLE);

    buddy_heartbeat_t hb = {};
    hb.total = 0;
    hb.running = 0;
    hb.waiting = 0;
    hb.tokens = 0;
    hb.tokens_today = 0;
    snprintf(hb.msg, sizeof(hb.msg), "connected");
    buddy_display_update(&hb);
}

static void on_ble_disconnect(void) {
    ESP_LOGI(TAG, "BLE disconnected");
    s_ble_connected = false;
    buddy_display_show_connected(false);
}

void buddy_service_init(void) {
    ESP_LOGI(TAG, "Initializing buddy service");
    json_line_parser_init();
    buddy_display_init();
    int rc = ble_nus_init(on_ble_data, on_ble_connect, on_ble_disconnect);
    if (rc != 0) {
        ESP_LOGE(TAG, "BLE NUS init failed (rc=%d)", rc);
        return;
    }
    s_initialized = true;
    ESP_LOGI(TAG, "Buddy service ready, advertising as OpenCode-*");
}

void buddy_service_loop(void) {
    if (!s_ble_connected) return;

    s_no_data_seconds++;
    if (s_no_data_seconds >= BLE_TIMEOUT_SEC) {
        ESP_LOGW(TAG, "No BLE data for %ds, disconnecting", BLE_TIMEOUT_SEC);
        ble_gap_terminate(ble_nus_get_conn_handle(), BLE_ERR_REM_USER_CONN_TERM);
        return;
    }

    if (s_last_state == BUDDY_STATE_IDLE || s_last_state == BUDDY_STATE_COMPLETED) {
        s_idle_seconds++;
        if (s_idle_seconds >= SLEEP_TIMEOUT_SEC) {
            s_last_state = BUDDY_STATE_SLEEPING;
            buddy_display_show_state(BUDDY_STATE_SLEEPING);
            ESP_LOGI(TAG, "Entering sleep mode");
        }
    } else {
        s_idle_seconds = 0;
    }
}

void buddy_service_deinit(void) {
    ble_nus_deinit();
    buddy_display_deinit();
    s_initialized = false;
    s_ble_connected = false;
}

bool buddy_service_is_active(void) {
    return s_initialized;
}
