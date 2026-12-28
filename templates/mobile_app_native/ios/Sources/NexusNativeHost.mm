#import <CoreGraphics/CoreGraphics.h>
#import <CoreText/CoreText.h>
#import <Foundation/Foundation.h>
#import <UIKit/UIKit.h>
#include <atomic>
#include <cmath>
#include <cstring>
#include <mutex>
#include "Bridging-Header.h"
#include "../Native/host/phone/game.h"

extern "C" int xu_phone_game_next_frame(void);

#define NX_EXPORT __attribute__((used, visibility("default")))

namespace {

std::mutex g_lock;
void *g_surface = nullptr;
int64_t g_metrics[10] = {390, 844, 1170, 2532, 3000, 0, 47, 390, 763, 3};

constexpr int kEvCap = 256;
int64_t g_ev_ring[kEvCap][23];
int g_ev_head = 0;
int g_ev_count = 0;
int64_t g_active_touch_mask = 0;
int64_t g_touch_ids[10] = {};

std::atomic<int32_t> g_device_class{0};
std::atomic<int32_t> g_locale_code{1};
std::atomic<int32_t> g_has_haptics{1};
std::atomic<int32_t> g_has_motion{1};
std::atomic<int32_t> g_iap_unlocked{0};
std::atomic<int32_t> g_iap_status{0};
char g_iap_price[128] = {};
std::atomic<int32_t> g_update_status{0};
char g_update_version[128] = {};

std::atomic<int32_t> g_motion_enabled{1};
bool g_motion_init = false;
double g_base_pitch = 0.0, g_base_roll = 0.0;
double g_last_pitch = 0.0, g_last_roll = 0.0;
double g_filt_yaw = 0.0, g_filt_pitch = 0.0, g_filt_gx = 0.0, g_filt_gy = 0.0;

nexus_ios_haptic_cb g_haptic_cb = nullptr;
nexus_ios_iap_cb g_iap_cb = nullptr;
nexus_ios_games_cb g_games_cb = nullptr;
nexus_ios_cloud_save_cb g_cloud_save_cb = nullptr;
nexus_ios_cloud_load_cb g_cloud_load_cb = nullptr;
nexus_ios_motion_toggle_cb g_motion_toggle_cb = nullptr;
nexus_ios_share_cb g_share_cb = nullptr;
nexus_ios_update_cb g_update_cb = nullptr;

XuPhoneGame *g_game = nullptr;
std::atomic<bool> g_stopping{false};
std::atomic<bool> g_background{false};

inline double wrap_angle_pi(double a) {
    constexpr double tau = 6.28318530717958647692;
    return a - tau * std::round(a / tau);
}

inline int64_t f64_bits(double v) {
    int64_t b = 0;
    std::memcpy(&b, &v, sizeof(b));
    return b;
}

inline double clamp_d(double v, double lo, double hi) {
    return v < lo ? lo : (v > hi ? hi : v);
}

UIFontWeight map_font_weight(int32_t weight) {
    if (weight >= 800) return UIFontWeightBlack;
    if (weight >= 700) return UIFontWeightBold;
    if (weight >= 600) return UIFontWeightSemibold;
    if (weight >= 500) return UIFontWeightMedium;
    return UIFontWeightRegular;
}

CTLineRef create_ct_line(const char *utf8, float size_px, int32_t weight, CGFloat *out_w, CGFloat *out_h, CGFloat *out_descent) {
    if (!utf8 || !utf8[0] || size_px <= 0.0f) return nullptr;
    NSString *ns = [NSString stringWithUTF8String:utf8];
    if (!ns || ns.length == 0) return nullptr;
    UIFont *font = [UIFont systemFontOfSize:(CGFloat)size_px weight:map_font_weight(weight)];
    UIColor *color = [UIColor whiteColor];
    NSDictionary *attrs = @{
        (id)kCTFontAttributeName: font,
        (id)kCTForegroundColorAttributeName: (id)color.CGColor
    };
    NSAttributedString *astr = [[NSAttributedString alloc] initWithString:ns attributes:attrs];
    CTLineRef line = CTLineCreateWithAttributedString((CFAttributedStringRef)astr);
    if (!line) return nullptr;
    CGFloat ascent = 0, descent = 0, leading = 0;
    double width = CTLineGetTypographicBounds(line, &ascent, &descent, &leading);
    if (out_w) *out_w = (CGFloat)std::max(1.0, width);
    if (out_h) *out_h = (CGFloat)std::max(1.0, ascent + descent + std::max(0.0, leading));
    if (out_descent) *out_descent = descent;
    return line;
}

} // namespace

/* Keep all dynamically-resolved C ABI symbols alive under ld64. */
extern "C" NX_EXPORT int32_t xu_mobile_host_active(void) { return 1; }

extern "C" NX_EXPORT void *xu_mobile_host_native_surface(void) {
    std::lock_guard<std::mutex> lk(g_lock);
    return g_surface;
}

extern "C" NX_EXPORT int32_t xu_mobile_host_metrics(int64_t out10[10]) {
    if (!out10) return 0;
    std::lock_guard<std::mutex> lk(g_lock);
    std::memcpy(out10, g_metrics, sizeof(g_metrics));
    return 1;
}

extern "C" NX_EXPORT int32_t xu_mobile_host_poll_event(int64_t out23[23]) {
    if (!out23) return 0;
    std::lock_guard<std::mutex> lk(g_lock);
    if (g_ev_count <= 0) return 0;
    std::memcpy(out23, g_ev_ring[g_ev_head], sizeof(g_ev_ring[0]));
    g_ev_head = (g_ev_head + 1) % kEvCap;
    g_ev_count -= 1;
    return 1;
}

extern "C" NX_EXPORT int32_t xu_mobile_host_pump(void) {
    if (g_stopping.load()) return 0;
    return xu_phone_game_next_frame();
}

/* Required callback-inbox hooks referenced by game_runtime.cc */
extern "C" NX_EXPORT void xu_phone_callback_begin(void) {}
extern "C" NX_EXPORT void xu_phone_callback_end(void) {}

/* Nexus Mobile Services ABI */
extern "C" NX_EXPORT int32_t nexus_mobile_platform(void) { return 1; }
extern "C" NX_EXPORT int32_t nexus_mobile_device_class(void) { return g_device_class.load(); }
extern "C" NX_EXPORT int32_t nexus_mobile_locale_code(void) { return g_locale_code.load(); }
extern "C" NX_EXPORT int32_t nexus_mobile_has_haptics(void) { return g_has_haptics.load(); }
extern "C" NX_EXPORT int32_t nexus_mobile_has_motion(void) { return g_has_motion.load(); }

extern "C" NX_EXPORT void nexus_mobile_motion_set_enabled(int32_t enabled) {
    g_motion_enabled.store(enabled ? 1 : 0);
    if (!enabled) {
        std::lock_guard<std::mutex> lk(g_lock);
        g_filt_yaw = g_filt_pitch = g_filt_gx = g_filt_gy = 0.0;
    }
    if (g_motion_toggle_cb) g_motion_toggle_cb(enabled ? 1 : 0);
}

extern "C" NX_EXPORT void nexus_mobile_motion_recenter(void) {
    std::lock_guard<std::mutex> lk(g_lock);
    g_base_pitch = g_last_pitch;
    g_base_roll = g_last_roll;
    g_filt_yaw = g_filt_pitch = g_filt_gx = g_filt_gy = 0.0;
}

extern "C" NX_EXPORT int32_t nexus_mobile_motion_read(double out6[6]) {
    if (!out6) return 0;
    std::lock_guard<std::mutex> lk(g_lock);
    constexpr double max_rad = 0.15;
    out6[0] = g_filt_yaw;
    out6[1] = g_filt_pitch;
    out6[2] = g_filt_yaw / max_rad;
    out6[3] = g_filt_pitch / max_rad;
    out6[4] = g_filt_gx;
    out6[5] = g_filt_gy;
    return g_motion_enabled.load() ? 1 : 0;
}

extern "C" NX_EXPORT void nexus_mobile_haptic(int32_t kind) {
    if (g_haptic_cb) g_haptic_cb(kind);
}

extern "C" NX_EXPORT int32_t nexus_mobile_storage_get(const char *key, char *out_buf, int32_t cap) {
    if (!key || !out_buf || cap <= 1) return 0;
    NSString *nsKey = [NSString stringWithUTF8String:key];
    NSString *val = [[NSUserDefaults standardUserDefaults] stringForKey:nsKey];
    if (!val) { out_buf[0] = 0; return 0; }
    const char *cstr = val.UTF8String;
    if (!cstr) { out_buf[0] = 0; return 0; }
    int32_t n = (int32_t)std::min<size_t>(std::strlen(cstr), (size_t)(cap - 1));
    std::memcpy(out_buf, cstr, (size_t)n);
    out_buf[n] = 0;
    return n;
}

extern "C" NX_EXPORT void nexus_mobile_storage_set(const char *key, const char *val) {
    if (!key || !val) return;
    NSString *nsKey = [NSString stringWithUTF8String:key];
    NSString *nsVal = [NSString stringWithUTF8String:val];
    [[NSUserDefaults standardUserDefaults] setObject:nsVal forKey:nsKey];
}

extern "C" NX_EXPORT void nexus_mobile_cloud_save(const char *val) {
    if (g_cloud_save_cb && val) g_cloud_save_cb(val);
}

extern "C" NX_EXPORT int32_t nexus_mobile_cloud_load(char *out_buf, int32_t cap) {
    if (!g_cloud_load_cb || !out_buf || cap <= 1) return 0;
    return g_cloud_load_cb(out_buf, cap);
}

extern "C" NX_EXPORT int32_t nexus_mobile_iap_is_unlocked(void) { return g_iap_unlocked.load(); }

extern "C" NX_EXPORT int32_t nexus_mobile_iap_price(char *out_buf, int32_t cap) {
    if (!out_buf || cap <= 1) return 0;
    std::lock_guard<std::mutex> lk(g_lock);
    int32_t n = (int32_t)std::min<size_t>(std::strlen(g_iap_price), (size_t)(cap - 1));
    std::memcpy(out_buf, g_iap_price, (size_t)n);
    out_buf[n] = 0;
    return n;
}

extern "C" NX_EXPORT void nexus_mobile_iap_purchase(void) {
    if (g_iap_cb) g_iap_cb(0);
}

extern "C" NX_EXPORT void nexus_mobile_iap_restore(void) {
    if (g_iap_cb) g_iap_cb(1);
}

extern "C" NX_EXPORT int32_t nexus_mobile_iap_poll_status(void) {
    return g_iap_status.exchange(0);
}

extern "C" NX_EXPORT void nexus_mobile_games_unlock_achievement(const char *logical_id) {
    if (g_games_cb && logical_id) g_games_cb(0, logical_id);
}

extern "C" NX_EXPORT void nexus_mobile_games_show_achievements(void) {
    if (g_games_cb) g_games_cb(1, "");
}

extern "C" NX_EXPORT void nexus_mobile_share_rgba(const uint8_t *rgba, int32_t w, int32_t h, const char *title) {
    if (g_share_cb && rgba && w > 0 && h > 0) g_share_cb(rgba, w, h, title ? title : "");
}

extern "C" NX_EXPORT void nexus_mobile_update_check(void) {
    if (g_update_cb) g_update_cb(0);
}

extern "C" NX_EXPORT int32_t nexus_mobile_update_status(void) {
    return g_update_status.load();
}

extern "C" NX_EXPORT int32_t nexus_mobile_update_version(char *out_buf, int32_t cap) {
    if (!out_buf || cap <= 1) return 0;
    std::lock_guard<std::mutex> lk(g_lock);
    int32_t n = (int32_t)std::min<size_t>(std::strlen(g_update_version), (size_t)(cap - 1));
    std::memcpy(out_buf, g_update_version, (size_t)n);
    out_buf[n] = 0;
    return n;
}

extern "C" NX_EXPORT void nexus_mobile_update_open_store(void) {
    if (g_update_cb) g_update_cb(1);
}

/* Native CoreText Font Bridge (0 MB bundled font files, crisp CJK + Latin) */
extern "C" NX_EXPORT int32_t nexus_font_measure(const char *utf8, float size_px, int32_t weight, float *out_w, float *out_h) {
    @autoreleasepool {
        CGFloat w = 0, h = 0, d = 0;
        CTLineRef line = create_ct_line(utf8, size_px, weight, &w, &h, &d);
        if (!line) return 0;
        CFRelease(line);
        if (out_w) *out_w = (float)std::ceil(w);
        if (out_h) *out_h = (float)std::ceil(h);
        return 1;
    }
}

extern "C" NX_EXPORT int32_t nexus_font_rasterize(
    const char *utf8,
    float size_px,
    int32_t weight,
    int32_t max_w_px,
    int32_t max_h_px,
    uint8_t *out_rgba,
    int32_t *out_w,
    int32_t *out_h
) {
    if (!out_rgba || !out_w || !out_h || max_w_px <= 0 || max_h_px <= 0) return 0;
    @autoreleasepool {
        CGFloat tw = 0, th = 0, descent = 0;
        CTLineRef line = create_ct_line(utf8, size_px, weight, &tw, &th, &descent);
        if (!line) return 0;
        int32_t pad = 4;
        int32_t rw = std::min(max_w_px, std::max(1, (int32_t)std::ceil(tw) + pad * 2));
        int32_t rh = std::min(max_h_px, std::max(1, (int32_t)std::ceil(th) + pad * 2));
        std::memset(out_rgba, 0, (size_t)rw * (size_t)rh * 4);

        CGColorSpaceRef cs = CGColorSpaceCreateDeviceRGB();
        CGContextRef ctx = CGBitmapContextCreate(
            out_rgba, (size_t)rw, (size_t)rh, 8, (size_t)rw * 4, cs,
            (CGBitmapInfo)(kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big)
        );
        CGColorSpaceRelease(cs);
        if (!ctx) {
            CFRelease(line);
            return 0;
        }
        CGContextSetAllowsAntialiasing(ctx, true);
        CGContextSetShouldAntialias(ctx, true);
        CGContextSetAllowsFontSmoothing(ctx, false);
        CGContextSetTextMatrix(ctx, CGAffineTransformIdentity);
        // CoreGraphics bitmap row 0 is top of image while drawing coordinates are Y-up.
        CGFloat draw_y = std::max<CGFloat>((CGFloat)pad, ((CGFloat)rh - th) * 0.5) + descent;
        CGContextSetTextPosition(ctx, (CGFloat)pad, draw_y);
        CTLineDraw(line, ctx);
        CGContextRelease(ctx);
        CFRelease(line);
        *out_w = rw;
        *out_h = rh;
        return 1;
    }
}

/* Swift -> Host wiring */
extern "C" NX_EXPORT void nexus_ios_host_set_surface(void *metal_layer) {
    std::lock_guard<std::mutex> lk(g_lock);
    g_surface = metal_layer;
}

extern "C" NX_EXPORT void nexus_ios_host_set_metrics(
    int64_t width_pt, int64_t height_pt, int64_t pixel_w, int64_t pixel_h, int64_t scale_x1000,
    int64_t safe_x, int64_t safe_y, int64_t safe_w, int64_t safe_h, int64_t flags
) {
    std::lock_guard<std::mutex> lk(g_lock);
    g_metrics[0] = width_pt;
    g_metrics[1] = height_pt;
    g_metrics[2] = pixel_w;
    g_metrics[3] = pixel_h;
    g_metrics[4] = scale_x1000;
    g_metrics[5] = safe_x;
    g_metrics[6] = safe_y;
    g_metrics[7] = safe_w;
    g_metrics[8] = safe_h;
    g_metrics[9] = flags;
}

extern "C" NX_EXPORT void nexus_ios_host_push_touch(int64_t kind, int64_t touch_id, double x_pt, double y_pt, double pressure) {
    std::lock_guard<std::mutex> lk(g_lock);
    if (g_ev_count >= kEvCap) return;
    if (kind == 15 || kind == 16) {
        g_active_touch_mask |= (1LL << (touch_id % 10));
    } else if (kind == 17 || kind == 18) {
        g_active_touch_mask &= ~(1LL << (touch_id % 10));
    }
    int slot = (g_ev_head + g_ev_count) % kEvCap;
    int64_t *ev = g_ev_ring[slot];
    std::memset(ev, 0, sizeof(g_ev_ring[0]));
    ev[0] = kind;
    ev[10] = f64_bits(x_pt);
    ev[11] = f64_bits(y_pt);
    ev[19] = g_active_touch_mask != 0 ? 1 : 0;
    ev[21] = touch_id;
    ev[22] = f64_bits(pressure);
    g_ev_count += 1;
}

extern "C" NX_EXPORT void nexus_ios_host_push_motion(double gx, double gy, double gz, int32_t orientation_deg) {
    if (!g_motion_enabled.load()) return;
    int deg = ((orientation_deg / 90) * 90 % 360 + 360) % 360;
    double sgx = gx, sgy = gy;
    if (deg == 90) { sgx = gy; sgy = -gx; }
    else if (deg == 180) { sgx = -gx; sgy = -gy; }
    else if (deg == 270) { sgx = -gy; sgy = gx; }
    double roll = std::atan2(sgx, std::max(0.001, std::hypot(sgy, gz)));
    double pitch = std::atan2(sgy, -gz);
    std::lock_guard<std::mutex> lk(g_lock);
    g_last_pitch = pitch;
    g_last_roll = roll;
    if (!g_motion_init) {
        g_base_pitch = pitch;
        g_base_roll = roll;
        g_motion_init = true;
        return;
    }
    double dp = wrap_angle_pi(pitch - g_base_pitch);
    double dr = wrap_angle_pi(roll - g_base_roll);
    g_base_pitch = wrap_angle_pi(g_base_pitch + dp * 0.012);
    g_base_roll = wrap_angle_pi(g_base_roll + dr * 0.012);
    if (std::fabs(dp) < 0.008) dp = 0.0;
    if (std::fabs(dr) < 0.008) dr = 0.0;
    double ty = clamp_d(dr * 0.35, -0.15, 0.15);
    double tp = clamp_d(dp * 0.35, -0.15, 0.15);
    double tgx = clamp_d(std::sin(dr), -0.38, 0.38);
    double tgy = clamp_d(std::sin(dp), -0.38, 0.38);
    g_filt_yaw += (ty - g_filt_yaw) * 0.16;
    g_filt_pitch += (tp - g_filt_pitch) * 0.16;
    g_filt_gx += (tgx - g_filt_gx) * 0.16;
    g_filt_gy += (tgy - g_filt_gy) * 0.16;
}

extern "C" NX_EXPORT void nexus_ios_host_set_device_info(int32_t device_class, int32_t locale_code, int32_t has_haptics, int32_t has_motion) {
    g_device_class.store(device_class);
    g_locale_code.store(locale_code);
    g_has_haptics.store(has_haptics);
    g_has_motion.store(has_motion);
}

extern "C" NX_EXPORT void nexus_ios_host_set_iap_state(int32_t unlocked, int32_t status, const char *display_price) {
    g_iap_unlocked.store(unlocked ? 1 : 0);
    if (status != 0) g_iap_status.store(status);
    if (display_price && display_price[0]) {
        std::lock_guard<std::mutex> lk(g_lock);
        std::strncpy(g_iap_price, display_price, sizeof(g_iap_price) - 1);
        g_iap_price[sizeof(g_iap_price) - 1] = 0;
    }
}

extern "C" NX_EXPORT void nexus_ios_host_register_callbacks(
    nexus_ios_haptic_cb haptic_cb,
    nexus_ios_iap_cb iap_cb,
    nexus_ios_games_cb games_cb,
    nexus_ios_cloud_save_cb cloud_save_cb,
    nexus_ios_cloud_load_cb cloud_load_cb,
    nexus_ios_motion_toggle_cb motion_toggle_cb,
    nexus_ios_share_cb share_cb
) {
    g_haptic_cb = haptic_cb;
    g_iap_cb = iap_cb;
    g_games_cb = games_cb;
    g_cloud_save_cb = cloud_save_cb;
    g_cloud_load_cb = cloud_load_cb;
    g_motion_toggle_cb = motion_toggle_cb;
    g_share_cb = share_cb;
}

extern "C" NX_EXPORT void nexus_ios_host_register_update_callback(nexus_ios_update_cb update_cb) {
    g_update_cb = update_cb;
}

extern "C" NX_EXPORT void nexus_ios_host_set_update_state(int32_t status, const char *version) {
    g_update_status.store(status);
    std::lock_guard<std::mutex> lk(g_lock);
    if (version && version[0]) {
        std::strncpy(g_update_version, version, sizeof(g_update_version) - 1);
        g_update_version[sizeof(g_update_version) - 1] = 0;
    } else if (status != 2) {
        g_update_version[0] = 0;
    }
}

extern "C" NX_EXPORT int32_t nexus_ios_host_start(void) {
    if (g_game) return XU_GAME_READY;
    g_stopping.store(false);
    g_background.store(false);
    int rc = xu_phone_game_create(&g_game);
    if (rc != XU_GAME_READY) {
        NSLog(@"[NexusNative] xu_phone_game_create status=%d err=%s", rc, xu_phone_game_error());
    }
    return rc;
}

extern "C" NX_EXPORT int32_t nexus_ios_host_step(void) {
    if (!g_game || g_stopping.load() || g_background.load()) return XU_GAME_READY;
    int rc = xu_phone_game_step(g_game);
    if (rc == XU_GAME_FAILED) {
        NSLog(@"[NexusNative] xu_phone_game_step failed: %s", xu_phone_game_error());
    }
    return rc;
}

extern "C" NX_EXPORT void nexus_ios_host_set_background(int32_t bg) {
    g_background.store(bg != 0);
}

extern "C" NX_EXPORT void nexus_ios_host_stop(void) {
    g_stopping.store(true);
    if (g_game) {
        xu_phone_game_stop(g_game);
        xu_phone_game_destroy(g_game);
        g_game = nullptr;
    }
}

/* Force-retain symbol table so dlsym(RTLD_DEFAULT, ...) always resolves every FFI symbol. */
__attribute__((used)) static const void *const g_nexus_symbol_anchor[] = {
    (const void *)&xu_mobile_host_active,
    (const void *)&xu_mobile_host_native_surface,
    (const void *)&xu_mobile_host_metrics,
    (const void *)&xu_mobile_host_poll_event,
    (const void *)&xu_mobile_host_pump,
    (const void *)&nexus_mobile_platform,
    (const void *)&nexus_mobile_device_class,
    (const void *)&nexus_mobile_locale_code,
    (const void *)&nexus_mobile_has_haptics,
    (const void *)&nexus_mobile_has_motion,
    (const void *)&nexus_mobile_motion_set_enabled,
    (const void *)&nexus_mobile_motion_recenter,
    (const void *)&nexus_mobile_motion_read,
    (const void *)&nexus_mobile_haptic,
    (const void *)&nexus_mobile_storage_get,
    (const void *)&nexus_mobile_storage_set,
    (const void *)&nexus_mobile_cloud_save,
    (const void *)&nexus_mobile_cloud_load,
    (const void *)&nexus_mobile_iap_is_unlocked,
    (const void *)&nexus_mobile_iap_price,
    (const void *)&nexus_mobile_iap_purchase,
    (const void *)&nexus_mobile_iap_restore,
    (const void *)&nexus_mobile_iap_poll_status,
    (const void *)&nexus_mobile_games_unlock_achievement,
    (const void *)&nexus_mobile_games_show_achievements,
    (const void *)&nexus_mobile_share_rgba,
    (const void *)&nexus_mobile_update_check,
    (const void *)&nexus_mobile_update_status,
    (const void *)&nexus_mobile_update_version,
    (const void *)&nexus_mobile_update_open_store,
    (const void *)&nexus_font_measure,
    (const void *)&nexus_font_rasterize,
};
