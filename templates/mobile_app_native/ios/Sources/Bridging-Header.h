#ifndef NEXUS_IOS_BRIDGING_HEADER_H
#define NEXUS_IOS_BRIDGING_HEADER_H

#include <stdint.h>
#include "../Native/nexus_mobile_ffi.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef void (*nexus_ios_haptic_cb)(int32_t kind);
typedef void (*nexus_ios_iap_cb)(int32_t action); /* 0=purchase, 1=restore */
typedef void (*nexus_ios_games_cb)(int32_t action, const char *logical_id); /* 0=unlock, 1=show */
typedef void (*nexus_ios_cloud_save_cb)(const char *val);
typedef int32_t (*nexus_ios_cloud_load_cb)(char *out_buf, int32_t cap);
typedef void (*nexus_ios_motion_toggle_cb)(int32_t enabled);
typedef void (*nexus_ios_share_cb)(const uint8_t *rgba, int32_t w, int32_t h, const char *title);
typedef void (*nexus_ios_update_cb)(int32_t action); /* 0=check, 1=open_store */

void nexus_ios_host_set_surface(void *metal_layer);
void nexus_ios_host_set_metrics(
    int64_t width_pt,
    int64_t height_pt,
    int64_t pixel_w,
    int64_t pixel_h,
    int64_t scale_x1000,
    int64_t safe_x,
    int64_t safe_y,
    int64_t safe_w,
    int64_t safe_h,
    int64_t flags
);
void nexus_ios_host_push_touch(int64_t kind, int64_t touch_id, double x_pt, double y_pt, double pressure);
void nexus_ios_host_push_motion(double gx, double gy, double gz, int32_t orientation_deg);
void nexus_ios_host_set_device_info(int32_t device_class, int32_t locale_code, int32_t has_haptics, int32_t has_motion);
void nexus_ios_host_set_iap_state(int32_t unlocked, int32_t status, const char *display_price);
void nexus_ios_host_register_callbacks(
    nexus_ios_haptic_cb haptic_cb,
    nexus_ios_iap_cb iap_cb,
    nexus_ios_games_cb games_cb,
    nexus_ios_cloud_save_cb cloud_save_cb,
    nexus_ios_cloud_load_cb cloud_load_cb,
    nexus_ios_motion_toggle_cb motion_toggle_cb,
    nexus_ios_share_cb share_cb
);
void nexus_ios_host_register_update_callback(nexus_ios_update_cb update_cb);
void nexus_ios_host_set_update_state(int32_t status, const char *version);

int32_t nexus_ios_host_start(void);
int32_t nexus_ios_host_step(void);
void nexus_ios_host_set_background(int32_t bg);
void nexus_ios_host_stop(void);

#ifdef __cplusplus
}
#endif

#endif
