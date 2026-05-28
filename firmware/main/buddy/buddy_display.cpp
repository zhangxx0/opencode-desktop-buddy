#include "buddy_display.h"
#include "json_line_parser.h"

#include <lvgl.h>
#include <esp_log.h>
#include <esp_lvgl_port.h>
#include <cstdio>

static const char* TAG = "BuddyDisplay";

static lv_obj_t* s_screen = NULL;
static lv_obj_t* s_state_label = NULL;
static lv_obj_t* s_msg_label = NULL;
static lv_obj_t* s_token_label = NULL;
static lv_obj_t* s_status_dot = NULL;

static lv_font_t* s_font_state = NULL;
static lv_font_t* s_font_msg = NULL;

static const char* state_to_text(buddy_state_t state) {
    switch (state) {
    case BUDDY_STATE_IDLE:      return "IDLE";
    case BUDDY_STATE_THINKING:  return "THINKING";
    case BUDDY_STATE_RUNNING:   return "RUNNING";
    case BUDDY_STATE_WAITING:   return "WAITING";
    case BUDDY_STATE_COMPLETED: return "DONE";
    case BUDDY_STATE_SLEEPING:  return "SLEEPING";
    default:                    return "???";
    }
}

static lv_color_t state_to_color(buddy_state_t state) {
    switch (state) {
    case BUDDY_STATE_IDLE:      return lv_color_hex(0x4CAF50);
    case BUDDY_STATE_THINKING:  return lv_color_hex(0xFFC107);
    case BUDDY_STATE_RUNNING:   return lv_color_hex(0x2196F3);
    case BUDDY_STATE_WAITING:   return lv_color_hex(0xFF9800);
    case BUDDY_STATE_COMPLETED: return lv_color_hex(0x8BC34A);
    case BUDDY_STATE_SLEEPING:  return lv_color_hex(0x607D8B);
    default:                    return lv_color_hex(0x9E9E9E);
    }
}

void buddy_display_init(void) {
    ESP_LOGI(TAG, "Initializing buddy display (round 360x360)");

    s_font_state = (lv_font_t*)&lv_font_montserrat_28;
    s_font_msg = (lv_font_t*)&lv_font_montserrat_20;

    if (!lvgl_port_lock(1000)) {
        ESP_LOGE(TAG, "Failed to acquire LVGL lock");
        return;
    }

    s_screen = lv_obj_create(lv_layer_top());
    lv_obj_set_size(s_screen, 365, 365);
    lv_obj_center(s_screen);
    lv_obj_set_style_radius(s_screen, 183, 0);
    lv_obj_set_style_bg_color(s_screen, lv_color_hex(0x1A1A2E), 0);
    lv_obj_set_style_border_width(s_screen, 0, 0);
    lv_obj_clear_flag(s_screen, LV_OBJ_FLAG_SCROLLABLE);

    s_status_dot = lv_obj_create(s_screen);
    lv_obj_set_size(s_status_dot, 24, 24);
    lv_obj_align(s_status_dot, LV_ALIGN_TOP_MID, 0, 20);
    lv_obj_set_style_radius(s_status_dot, 12, 0);
    lv_obj_set_style_bg_color(s_status_dot, lv_color_hex(0x4CAF50), 0);
    lv_obj_set_style_border_width(s_status_dot, 0, 0);
    lv_obj_clear_flag(s_status_dot, LV_OBJ_FLAG_SCROLLABLE);

    s_state_label = lv_label_create(s_screen);
    lv_obj_set_style_text_font(s_state_label, s_font_state, 0);
    lv_obj_set_style_text_color(s_state_label, lv_color_hex(0x4CAF50), 0);
    lv_obj_align(s_state_label, LV_ALIGN_CENTER, 0, -40);
    lv_label_set_text(s_state_label, "IDLE");

    s_msg_label = lv_label_create(s_screen);
    lv_obj_set_style_text_font(s_msg_label, s_font_msg, 0);
    lv_obj_set_style_text_color(s_msg_label, lv_color_hex(0xFFFFFF), 0);
    lv_obj_align(s_msg_label, LV_ALIGN_CENTER, 0, 20);
    lv_label_set_text(s_msg_label, "waiting for OpenCode...");
    lv_obj_set_width(s_msg_label, 260);
    lv_label_set_long_mode(s_msg_label, LV_LABEL_LONG_WRAP);
    lv_obj_set_style_text_align(s_msg_label, LV_TEXT_ALIGN_CENTER, 0);

    s_token_label = lv_label_create(s_screen);
    lv_obj_set_style_text_font(s_token_label, LV_FONT_DEFAULT, 0);
    lv_obj_set_style_text_color(s_token_label, lv_color_hex(0x78909C), 0);
    lv_obj_align(s_token_label, LV_ALIGN_BOTTOM_MID, 0, -20);
    lv_label_set_text(s_token_label, "tokens: 0");

    lvgl_port_unlock();
}

void buddy_display_update(const buddy_heartbeat_t* hb) {
    if (!s_state_label || !hb) return;

    if (!lvgl_port_lock(100)) return;

    buddy_state_t state = buddy_derive_state(hb);

    lv_label_set_text(s_state_label, state_to_text(state));
    lv_obj_set_style_text_color(s_state_label, state_to_color(state), 0);

    if (hb->msg[0]) {
        lv_label_set_text(s_msg_label, hb->msg);
    }

    char token_buf[48];
    snprintf(token_buf, sizeof(token_buf), "tokens: %d today: %d",
             hb->tokens, hb->tokens_today);
    lv_label_set_text(s_token_label, token_buf);

    lvgl_port_unlock();
}

void buddy_display_show_state(buddy_state_t state) {
    if (!s_state_label) return;
    if (!lvgl_port_lock(100)) return;
    lv_label_set_text(s_state_label, state_to_text(state));
    lv_obj_set_style_text_color(s_state_label, state_to_color(state), 0);
    lvgl_port_unlock();
}

void buddy_display_show_connected(bool connected) {
    if (!s_status_dot) return;
    if (!lvgl_port_lock(100)) return;
    lv_obj_set_style_bg_color(s_status_dot,
        connected ? lv_color_hex(0x4CAF50) : lv_color_hex(0xF44336), 0);
    lvgl_port_unlock();
}

void buddy_display_deinit(void) {
    if (!lvgl_port_lock(1000)) return;
    if (s_screen) {
        lv_obj_del(s_screen);
        s_screen = NULL;
    }
    s_state_label = NULL;
    s_msg_label = NULL;
    s_token_label = NULL;
    s_status_dot = NULL;
    lvgl_port_unlock();
}
