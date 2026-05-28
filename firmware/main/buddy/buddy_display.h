#ifndef BUDDY_DISPLAY_H
#define BUDDY_DISPLAY_H

#include "json_line_parser.h"

#ifdef __cplusplus
extern "C" {
#endif

void buddy_display_init(void);
void buddy_display_update(const buddy_heartbeat_t* hb);
void buddy_display_show_state(buddy_state_t state);
void buddy_display_show_connected(bool connected);
void buddy_display_deinit(void);

#ifdef __cplusplus
}
#endif

#endif
