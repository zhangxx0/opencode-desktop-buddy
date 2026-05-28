#include "json_line_parser.h"
#include <string.h>
#include <stdlib.h>
#include <stdio.h>

static char s_buffer[BUDDY_LINE_MAX];
static int s_buffer_pos = 0;
static buddy_heartbeat_t s_heartbeat;
static buddy_command_t s_command;
static bool s_has_heartbeat = false;
static bool s_has_command = false;

static int json_extract_int(const char* json, const char* key) {
    char pattern[48];
    snprintf(pattern, sizeof(pattern), "\"%s\":", key);
    const char* p = strstr(json, pattern);
    if (!p) return 0;
    p += strlen(pattern);
    while (*p == ' ') p++;
    return atoi(p);
}

static bool json_extract_bool(const char* json, const char* key) {
    char pattern[48];
    snprintf(pattern, sizeof(pattern), "\"%s\":", key);
    const char* p = strstr(json, pattern);
    if (!p) return false;
    p += strlen(pattern);
    while (*p == ' ') p++;
    return (*p == 't');
}

static void json_extract_string(const char* json, const char* key, char* out, size_t out_len) {
    out[0] = '\0';
    char pattern[48];
    snprintf(pattern, sizeof(pattern), "\"%s\":\"", key);
    const char* p = strstr(json, pattern);
    if (!p) return;
    p += strlen(pattern);
    size_t i = 0;
    while (*p && *p != '"' && i < out_len - 1) {
        out[i++] = *p++;
    }
    out[i] = '\0';
}

static void parse_heartbeat(const char* line) {
    memset(&s_heartbeat, 0, sizeof(s_heartbeat));
    s_heartbeat.total = json_extract_int(line, "total");
    s_heartbeat.running = json_extract_int(line, "running");
    s_heartbeat.waiting = json_extract_int(line, "waiting");
    s_heartbeat.tokens = json_extract_int(line, "tokens");
    s_heartbeat.tokens_today = json_extract_int(line, "tokens_today");
    json_extract_string(line, "msg", s_heartbeat.msg, sizeof(s_heartbeat.msg));

    s_heartbeat.has_prompt = strstr(line, "\"prompt\":{") != NULL;
    if (s_heartbeat.has_prompt) {
        const char* pp = strstr(line, "\"prompt\":{");
        json_extract_string(pp, "id", s_heartbeat.prompt.id, sizeof(s_heartbeat.prompt.id));
        json_extract_string(pp, "tool", s_heartbeat.prompt.tool, sizeof(s_heartbeat.prompt.tool));
        json_extract_string(pp, "hint", s_heartbeat.prompt.hint, sizeof(s_heartbeat.prompt.hint));
    }

    s_heartbeat.entry_count = 0;

    s_has_heartbeat = true;
}

static void parse_command(const char* line) {
    memset(&s_command, 0, sizeof(s_command));
    json_extract_string(line, "cmd", s_command.cmd, sizeof(s_command.cmd));
    json_extract_string(line, "ack", s_command.ack, sizeof(s_command.ack));
    s_command.ok = json_extract_bool(line, "ok");
    s_has_command = true;
}

void json_line_parser_init(void) {
    s_buffer_pos = 0;
    s_has_heartbeat = false;
    s_has_command = false;
}

int json_line_parser_feed(const char* data, size_t len) {
    int parsed = 0;
    for (size_t i = 0; i < len; i++) {
        if (data[i] == '\n') {
            s_buffer[s_buffer_pos] = '\0';
            if (s_buffer_pos > 0) {
                if (strstr(s_buffer, "\"total\":") || strstr(s_buffer, "\"running\":")) {
                    parse_heartbeat(s_buffer);
                } else if (strstr(s_buffer, "\"cmd\":") || strstr(s_buffer, "\"ack\":")) {
                    parse_command(s_buffer);
                } else if (strstr(s_buffer, "\"time\":[")) {
                    // time sync, ignore for v1
                }
                parsed++;
            }
            s_buffer_pos = 0;
        } else {
            if (s_buffer_pos < BUDDY_LINE_MAX - 1) {
                s_buffer[s_buffer_pos++] = data[i];
            }
        }
    }
    return parsed;
}

bool json_line_parser_has_heartbeat(void) {
    bool r = s_has_heartbeat;
    s_has_heartbeat = false;
    return r;
}

buddy_heartbeat_t json_line_parser_get_heartbeat(void) {
    return s_heartbeat;
}

bool json_line_parser_has_command(void) {
    bool r = s_has_command;
    s_has_command = false;
    return r;
}

buddy_command_t json_line_parser_get_command(void) {
    return s_command;
}

buddy_state_t buddy_derive_state(const buddy_heartbeat_t* hb) {
    if (hb->total == 0) return BUDDY_STATE_SLEEPING;
    if (hb->waiting > 0) return BUDDY_STATE_WAITING;
    if (hb->running > 0) return BUDDY_STATE_RUNNING;
    return BUDDY_STATE_IDLE;
}
