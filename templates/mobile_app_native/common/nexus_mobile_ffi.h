#ifndef NEXUS_MOBILE_FFI_H
#define NEXUS_MOBILE_FFI_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* =========================================================================
 * Xu Mobile Host ABI (resolved dynamically by xu/src/internal/platform)
 * ========================================================================= */
int32_t xu_mobile_host_active(void);                 /* 0=desktop, 1=iOS, 2=Android */
void *xu_mobile_host_native_surface(void);           /* CAMetalLayer* (iOS) or ANativeWindow* (Android) */
int32_t xu_mobile_host_metrics(int64_t out10[10]);   /* w,h,pw,ph,scale_x1000,sx,sy,sw,sh,flags */
int32_t xu_mobile_host_poll_event(int64_t out23[23]);/* #window 23-word event slot */
int32_t xu_mobile_host_pump(void);                   /* 1=continue, 0=stop */

/* =========================================================================
 * Nexus Mobile Services ABI (resolved dynamically by nexus/platform/mobile_native)
 * ========================================================================= */
int32_t nexus_mobile_platform(void);                 /* 0=desktop, 1=iOS, 2=Android */
int32_t nexus_mobile_device_class(void);             /* 0=phone, 1=tablet */
int32_t nexus_mobile_locale_code(void);              /* 0=zh-CN,1=en,2=zh-TW,3=ja,4=ko,5=de,6=fr,7=es */
int32_t nexus_mobile_has_haptics(void);
int32_t nexus_mobile_has_motion(void);

void nexus_mobile_motion_set_enabled(int32_t enabled);
void nexus_mobile_motion_recenter(void);
int32_t nexus_mobile_motion_read(double out6[6]);    /* yaw,pitch,lightX,lightY,gravX,gravY */

void nexus_mobile_haptic(int32_t kind);              /* 0=light..6=selection */

int32_t nexus_mobile_storage_get(const char *key, char *out_buf, int32_t cap);
void nexus_mobile_storage_set(const char *key, const char *val);
void nexus_mobile_cloud_save(const char *val);
int32_t nexus_mobile_cloud_load(char *out_buf, int32_t cap);

int32_t nexus_mobile_iap_is_unlocked(void);
int32_t nexus_mobile_iap_price(char *out_buf, int32_t cap);
void nexus_mobile_iap_purchase(void);
void nexus_mobile_iap_restore(void);
int32_t nexus_mobile_iap_poll_status(void);          /* 0=idle,1=pending,2=purchased,3=restored,4=cancelled,5=failed */

void nexus_mobile_games_unlock_achievement(const char *logical_id);
void nexus_mobile_games_show_achievements(void);

void nexus_mobile_share_rgba(const uint8_t *rgba, int32_t w, int32_t h, const char *title);

void nexus_mobile_update_check(void);
int32_t nexus_mobile_update_status(void);            /* 0=idle,1=checking,2=available,3=up_to_date,4=unavailable */
int32_t nexus_mobile_update_version(char *out_buf, int32_t cap);
void nexus_mobile_update_open_store(void);

/* =========================================================================
 * Native System Font Rasterization Bridge (CoreText / Android Paint+Canvas)
 * Produces white anti-aliased RGBA8 glyphs (row 0 = top) with 0 MB bundled fonts.
 * ========================================================================= */
int32_t nexus_font_measure(
    const char *utf8,
    float size_px,
    int32_t weight,
    float *out_w,
    float *out_h
);

int32_t nexus_font_rasterize(
    const char *utf8,
    float size_px,
    int32_t weight,
    int32_t max_w_px,
    int32_t max_h_px,
    uint8_t *out_rgba,
    int32_t *out_w,
    int32_t *out_h
);

#ifdef __cplusplus
}
#endif

#endif /* NEXUS_MOBILE_FFI_H */
