#ifndef BUDDY_SERVICE_H
#define BUDDY_SERVICE_H

#include <stdbool.h>

#ifdef __cplusplus
extern "C" {
#endif

void buddy_service_init(void);
void buddy_service_loop(void);
void buddy_service_deinit(void);
bool buddy_service_is_active(void);

#ifdef __cplusplus
}
#endif

#endif
