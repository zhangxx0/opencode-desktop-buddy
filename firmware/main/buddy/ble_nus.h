#ifndef BUDDY_BLE_NUS_H
#define BUDDY_BLE_NUS_H

#include <stdbool.h>
#include <stdint.h>
#include <stddef.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef void (*ble_nus_data_cb)(const uint8_t* data, size_t len);
typedef void (*ble_nus_connect_cb)(void);
typedef void (*ble_nus_disconnect_cb)(void);

int ble_nus_port_init(void);
int ble_nus_init(ble_nus_data_cb on_data, ble_nus_connect_cb on_connect, ble_nus_disconnect_cb on_disconnect);
bool ble_nus_is_connected(void);
uint16_t ble_nus_get_conn_handle(void);
bool ble_nus_send(const uint8_t* data, size_t len);
void ble_nus_deinit(void);

#ifdef __cplusplus
}
#endif

#endif
