#ifndef BUDDY_JSON_LINE_PARSER_H
#define BUDDY_JSON_LINE_PARSER_H

#include <cstring>
#include <cstdlib>

#ifdef __cplusplus
extern "C" {
#endif

#define BUDDY_LINE_MAX 512
#define BUDDY_ENTRIES_MAX 5
#define BUDDY_ENTRY_LEN 64

typedef enum {
    BUDDY_STATE_IDLE = 0,
    BUDDY_STATE_THINKING,
    BUDDY_STATE_RUNNING,
    BUDDY_STATE_WAITING,
    BUDDY_STATE_COMPLETED,
    BUDDY_STATE_SLEEPING,
} buddy_state_t;

typedef struct {
    char tool[32];
    char hint[64];
    char id[32];
} buddy_prompt_t;

typedef struct {
    int total;
    int running;
    int waiting;
    char msg[64];
    char entries[BUDDY_ENTRIES_MAX][BUDDY_ENTRY_LEN];
    int entry_count;
    int tokens;
    int tokens_today;
    bool has_prompt;
    buddy_prompt_t prompt;
} buddy_heartbeat_t;

typedef struct {
    char cmd[32];
    char ack[32];
    bool ok;
} buddy_command_t;

void json_line_parser_init(void);
int json_line_parser_feed(const char* data, size_t len);
bool json_line_parser_has_heartbeat(void);
buddy_heartbeat_t json_line_parser_get_heartbeat(void);
bool json_line_parser_has_command(void);
buddy_command_t json_line_parser_get_command(void);

buddy_state_t buddy_derive_state(const buddy_heartbeat_t* hb);

#ifdef __cplusplus
}
#endif

#endif
