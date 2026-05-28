#include "ble_nus.h"
#include "json_line_parser.h"

#include <nimble/nimble_port.h>
#include <nimble/nimble_port_freertos.h>
#include <host/ble_hs.h>
#include <host/ble_gap.h>
#include <host/util/util.h>
#include <services/gap/ble_svc_gap.h>
#include <services/gatt/ble_svc_gatt.h>
#include <esp_log.h>

static const ble_uuid128_t NUS_SERVICE_UUID = BLE_UUID128_INIT(
    0x9e, 0xca, 0xdc, 0x24, 0x0e, 0xe5, 0xa9, 0xe0,
    0x93, 0xf3, 0xa3, 0xb5, 0x01, 0x00, 0x40, 0x6e
);
static const ble_uuid128_t NUS_RX_UUID = BLE_UUID128_INIT(
    0x9e, 0xca, 0xdc, 0x24, 0x0e, 0xe5, 0xa9, 0xe0,
    0x93, 0xf3, 0xa3, 0xb5, 0x02, 0x00, 0x40, 0x6e
);
static const ble_uuid128_t NUS_TX_UUID = BLE_UUID128_INIT(
    0x9e, 0xca, 0xdc, 0x24, 0x0e, 0xe5, 0xa9, 0xe0,
    0x93, 0xf3, 0xa3, 0xb5, 0x03, 0x00, 0x40, 0x6e
);

static uint16_t s_conn_handle = BLE_HS_CONN_HANDLE_NONE;
static uint16_t s_rx_handle = 0;
static uint16_t s_tx_handle = 0;
static bool s_connected = false;

static ble_nus_data_cb s_on_data = NULL;
static ble_nus_connect_cb s_on_connect = NULL;
static ble_nus_disconnect_cb s_on_disconnect = NULL;

static char s_device_name[20];

static uint8_t ble_addr_type;

static int nus_char_access(uint16_t conn_handle, uint16_t attr_handle,
                           struct ble_gatt_access_ctxt* ctxt, void* arg);

static const struct ble_gatt_svc_def s_gatt_svcs[] = {
    {
        .type = BLE_GATT_SVC_TYPE_PRIMARY,
        .uuid = &NUS_SERVICE_UUID.u,
        .characteristics = (struct ble_gatt_chr_def[]) {
            {
                .uuid = &NUS_RX_UUID.u,
                .access_cb = nus_char_access,
                .flags = BLE_GATT_CHR_F_WRITE | BLE_GATT_CHR_F_WRITE_NO_RSP,
            },
            {
                .uuid = &NUS_TX_UUID.u,
                .access_cb = nus_char_access,
                .flags = BLE_GATT_CHR_F_NOTIFY,
            },
            { 0 }
        },
    },
    { 0 }
};

static int nus_char_access(uint16_t conn_handle, uint16_t attr_handle,
                           struct ble_gatt_access_ctxt* ctxt, void* arg) {
    if (ctxt->op == BLE_GATT_ACCESS_OP_WRITE_CHR) {
        if (attr_handle == s_rx_handle && s_on_data) {
            uint16_t om_len = OS_MBUF_PKTLEN(ctxt->om);
            uint8_t buf[256];
            om_len = om_len < sizeof(buf) ? om_len : sizeof(buf);
            ble_hs_mbuf_to_flat(ctxt->om, buf, sizeof(buf), &om_len);
            ESP_LOGI("BleNus", "RX %d bytes: %.*s", om_len, om_len < 200 ? om_len : 200, buf);
            s_on_data(buf, om_len);
        }
        return 0;
    }
    if (ctxt->op == BLE_GATT_ACCESS_OP_READ_CHR) {
        static const uint8_t empty = 0;
        os_mbuf_append(ctxt->om, &empty, 1);
        return 0;
    }
    return 0;
}

static int handle_gap_event(struct ble_gap_event* event, void* arg) {
    ESP_LOGI("BleNus", "GAP event: %d", event->type);
    switch (event->type) {
    case BLE_GAP_EVENT_CONNECT:
        ESP_LOGI("BleNus", "CONNECT status=%d", event->connect.status);
        if (event->connect.status == 0) {
            s_conn_handle = event->connect.conn_handle;
            s_connected = true;
            if (s_on_connect) s_on_connect();
        } else {
            s_connected = false;
            ble_gap_adv_start(ble_addr_type, NULL, BLE_HS_FOREVER,
                              NULL, handle_gap_event, NULL);
        }
        break;
    case BLE_GAP_EVENT_DISCONNECT:
        ESP_LOGI("BleNus", "DISCONNECT reason=%d", event->disconnect.reason);
        s_conn_handle = BLE_HS_CONN_HANDLE_NONE;
        s_connected = false;
        if (s_on_disconnect) s_on_disconnect();
        ble_gap_adv_start(ble_addr_type, NULL, BLE_HS_FOREVER,
                          NULL, handle_gap_event, NULL);
        break;
    case BLE_GAP_EVENT_MTU:
        ESP_LOGI("BleNus", "MTU update: %d", event->mtu.value);
        break;
    case BLE_GAP_EVENT_SUBSCRIBE:
        ESP_LOGI("BleNus", "SUBSCRIBE attr=%d cur=%d prev=%d",
                 event->subscribe.attr_handle,
                 event->subscribe.cur_notify, event->subscribe.prev_notify);
        break;
    default:
        break;
    }
    return 0;
}

static void ble_on_sync(void) {
    ble_hs_id_infer_auto(0, &ble_addr_type);
    uint8_t addr[6];
    ble_hs_id_copy_addr(ble_addr_type, addr, NULL);

    ESP_LOGI("BleNus", "addr_type=%d addr=%02X:%02X:%02X:%02X:%02X:%02X",
             ble_addr_type, addr[0], addr[1], addr[2], addr[3], addr[4], addr[5]);

    ble_gatts_find_chr(&NUS_SERVICE_UUID.u, &NUS_RX_UUID.u, NULL, &s_rx_handle);
    ble_gatts_find_chr(&NUS_SERVICE_UUID.u, &NUS_TX_UUID.u, NULL, &s_tx_handle);
    ESP_LOGI("BleNus", "RX handle=%d TX handle=%d", s_rx_handle, s_tx_handle);

    snprintf(s_device_name, sizeof(s_device_name), "OpenCode-%02X%02X",
             addr[4], addr[5]);
    ble_svc_gap_device_name_set(s_device_name);

    struct ble_hs_adv_fields adv_fields = {0};
    adv_fields.name = (uint8_t*)s_device_name;
    adv_fields.name_len = strlen(s_device_name);
    adv_fields.name_is_complete = 1;
    adv_fields.tx_pwr_lvl_is_present = 0;
    adv_fields.flags = BLE_HS_ADV_F_DISC_GEN | BLE_HS_ADV_F_BREDR_UNSUP;
    ble_gap_adv_set_fields(&adv_fields);

    struct ble_gap_adv_params adv_params = {0};
    adv_params.conn_mode = BLE_GAP_CONN_MODE_UND;
    adv_params.disc_mode = BLE_GAP_DISC_MODE_GEN;

    int rc = ble_gap_adv_start(ble_addr_type, NULL, BLE_HS_FOREVER,
                               &adv_params, handle_gap_event, NULL);
    if (rc != 0) {
        ESP_LOGE("BleNus", "adv_start failed: %d", rc);
    } else {
        ESP_LOGI("BleNus", "Advertising as %s", s_device_name);
    }
}

static void ble_on_reset(int reason) {
}

static bool s_port_initialized = false;
static bool s_services_initialized = false;

static void ble_host_task(void* param) {
    nimble_port_run();
    nimble_port_freertos_deinit();
}

int ble_nus_port_init(void) {
    if (s_port_initialized) return 0;
    int rc = nimble_port_init();
    if (rc != 0) return rc;
    s_port_initialized = true;
    return 0;
}

int ble_nus_init(ble_nus_data_cb on_data, ble_nus_connect_cb on_connect,
                 ble_nus_disconnect_cb on_disconnect) {
    s_on_data = on_data;
    s_on_connect = on_connect;
    s_on_disconnect = on_disconnect;

    if (!s_port_initialized) {
        int rc = nimble_port_init();
        if (rc != 0) return rc;
        s_port_initialized = true;
    }

    if (s_services_initialized) return 0;

    ble_hs_cfg.sync_cb = ble_on_sync;
    ble_hs_cfg.reset_cb = ble_on_reset;

    ble_svc_gap_init();
    ble_svc_gatt_init();

    ble_gatts_count_cfg(s_gatt_svcs);
    ble_gatts_add_svcs(s_gatt_svcs);

    nimble_port_freertos_init(ble_host_task);
    s_services_initialized = true;
    return 0;
}

bool ble_nus_is_connected(void) {
    return s_connected;
}

uint16_t ble_nus_get_conn_handle(void) {
    return s_conn_handle;
}

bool ble_nus_send(const uint8_t* data, size_t len) {
    if (!s_connected || s_conn_handle == BLE_HS_CONN_HANDLE_NONE) return false;

    struct os_mbuf* om = ble_hs_mbuf_from_flat(data, len);
    if (!om) return false;

    uint16_t tx_val_handle;
    ble_gatts_find_chr(&NUS_SERVICE_UUID.u, &NUS_TX_UUID.u, NULL, &tx_val_handle);

    int rc = ble_gatts_notify_custom(s_conn_handle, tx_val_handle, om);
    return rc == 0;
}

void ble_nus_deinit(void) {
    nimble_port_stop();
}
