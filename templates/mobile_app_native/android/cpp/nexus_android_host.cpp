#include <android/log.h>
#include <android/native_window.h>
#include <android/native_window_jni.h>
#include <jni.h>
#include <pthread.h>
#include <unistd.h>
#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <mutex>
#include <string>
#include "nexus_mobile_ffi.h"
#include "native/host/phone/game.h"

extern "C" int xu_phone_game_next_frame(void);

#define NX_LOG_TAG "NexusNative"
#define NX_LOGI(...) __android_log_print(ANDROID_LOG_INFO, NX_LOG_TAG, __VA_ARGS__)
#define NX_LOGE(...) __android_log_print(ANDROID_LOG_ERROR, NX_LOG_TAG, __VA_ARGS__)
#define NX_EXPORT __attribute__((used, visibility("default")))

namespace {

JavaVM *g_jvm = nullptr;
jobject g_activity_global = nullptr;
jclass g_font_helper_cls = nullptr;
jmethodID g_mid_haptic = nullptr;
jmethodID g_mid_storage_get = nullptr;
jmethodID g_mid_storage_set = nullptr;
jmethodID g_mid_cloud_save = nullptr;
jmethodID g_mid_cloud_load = nullptr;
jmethodID g_mid_iap_action = nullptr;
jmethodID g_mid_games_action = nullptr;
jmethodID g_mid_motion_toggle = nullptr;
jmethodID g_mid_share_rgba = nullptr;
jmethodID g_mid_update_check = nullptr;
jmethodID g_mid_update_open_store = nullptr;
jmethodID g_mid_font_measure = nullptr;
jmethodID g_mid_font_rasterize = nullptr;

pthread_key_t g_jni_detach_key;
pthread_once_t g_jni_key_once = PTHREAD_ONCE_INIT;

void detach_jni_thread(void *) {
    if (g_jvm) g_jvm->DetachCurrentThread();
}

void make_jni_key() {
    pthread_key_create(&g_jni_detach_key, detach_jni_thread);
}

JNIEnv *get_jni_env() {
    if (!g_jvm) return nullptr;
    JNIEnv *env = nullptr;
    jint rc = g_jvm->GetEnv(reinterpret_cast<void **>(&env), JNI_VERSION_1_6);
    if (rc == JNI_EDETACHED) {
        if (g_jvm->AttachCurrentThread(&env, nullptr) != JNI_OK) return nullptr;
        pthread_once(&g_jni_key_once, make_jni_key);
        pthread_setspecific(g_jni_detach_key, reinterpret_cast<void *>(1));
    }
    return env;
}

std::mutex g_lock;
ANativeWindow *g_anw = nullptr;
int64_t g_metrics[10] = {360, 800, 1080, 2400, 3000, 0, 24, 360, 752, 3};

constexpr int kEvCap = 256;
int64_t g_ev_ring[kEvCap][23];
int g_ev_head = 0;
int g_ev_count = 0;
int64_t g_active_touch_mask = 0;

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

std::atomic<bool> g_worker_started{false};
std::atomic<bool> g_stopping{false};
std::atomic<bool> g_background{false};
pthread_t g_worker_tid;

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

int android_pump_frame() {
    if (g_stopping.load()) return 0;
    while (g_background.load() && !g_stopping.load()) {
        usleep(16000);
    }
    return g_stopping.load() ? 0 : 1;
}

void *worker_main(void *) {
    NX_LOGI("Xu native game worker starting (Vulkan ARM64)");
    long rc = xu_phone_game_run_android(android_pump_frame);
    NX_LOGI("Xu native game worker exited: %ld", rc);
    return nullptr;
}

void ensure_worker_started() {
    bool expected = false;
    if (!g_worker_started.compare_exchange_strong(expected, true)) return;
    pthread_attr_t attr;
    pthread_attr_init(&attr);
    pthread_attr_setstacksize(&attr, 8 * 1024 * 1024);
    int rc = pthread_create(&g_worker_tid, &attr, worker_main, nullptr);
    pthread_attr_destroy(&attr);
    if (rc != 0) {
        NX_LOGE("pthread_create failed: %d", rc);
        g_worker_started.store(false);
    }
}

void copy_jstring(JNIEnv *env, jstring jstr, char *out_buf, int32_t cap, int32_t *out_len) {
    if (!out_buf || cap <= 0) { if (out_len) *out_len = 0; return; }
    out_buf[0] = 0;
    if (!jstr) { if (out_len) *out_len = 0; return; }
    const char *cstr = env->GetStringUTFChars(jstr, nullptr);
    if (!cstr) { if (out_len) *out_len = 0; return; }
    int32_t n = static_cast<int32_t>(std::min<size_t>(std::strlen(cstr), static_cast<size_t>(cap - 1)));
    std::memcpy(out_buf, cstr, static_cast<size_t>(n));
    out_buf[n] = 0;
    env->ReleaseStringUTFChars(jstr, cstr);
    if (out_len) *out_len = n;
}

} // namespace

/* =========================================================================
 * Xu Mobile Host ABI
 * ========================================================================= */
extern "C" NX_EXPORT int32_t xu_mobile_host_active(void) { return 2; }

extern "C" NX_EXPORT void *xu_mobile_host_native_surface(void) {
    std::lock_guard<std::mutex> lk(g_lock);
    return g_anw;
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

/* =========================================================================
 * Nexus Mobile Services ABI
 * ========================================================================= */
extern "C" NX_EXPORT int32_t nexus_mobile_platform(void) { return 2; }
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
    JNIEnv *env = get_jni_env();
    if (env && g_activity_global && g_mid_motion_toggle) {
        env->CallVoidMethod(g_activity_global, g_mid_motion_toggle, enabled ? JNI_TRUE : JNI_FALSE);
        if (env->ExceptionCheck()) env->ExceptionClear();
    }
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
    JNIEnv *env = get_jni_env();
    if (!env || !g_activity_global || !g_mid_haptic) return;
    env->CallVoidMethod(g_activity_global, g_mid_haptic, static_cast<jint>(kind));
    if (env->ExceptionCheck()) env->ExceptionClear();
}

extern "C" NX_EXPORT int32_t nexus_mobile_storage_get(const char *key, char *out_buf, int32_t cap) {
    if (!key || !out_buf || cap <= 1) return 0;
    JNIEnv *env = get_jni_env();
    if (!env || !g_activity_global || !g_mid_storage_get) { out_buf[0] = 0; return 0; }
    jstring jkey = env->NewStringUTF(key);
    auto jval = static_cast<jstring>(env->CallObjectMethod(g_activity_global, g_mid_storage_get, jkey));
    env->DeleteLocalRef(jkey);
    if (env->ExceptionCheck()) { env->ExceptionClear(); out_buf[0] = 0; return 0; }
    int32_t len = 0;
    copy_jstring(env, jval, out_buf, cap, &len);
    if (jval) env->DeleteLocalRef(jval);
    return len;
}

extern "C" NX_EXPORT void nexus_mobile_storage_set(const char *key, const char *val) {
    if (!key || !val) return;
    JNIEnv *env = get_jni_env();
    if (!env || !g_activity_global || !g_mid_storage_set) return;
    jstring jkey = env->NewStringUTF(key);
    jstring jval = env->NewStringUTF(val);
    env->CallVoidMethod(g_activity_global, g_mid_storage_set, jkey, jval);
    env->DeleteLocalRef(jkey);
    env->DeleteLocalRef(jval);
    if (env->ExceptionCheck()) env->ExceptionClear();
}

extern "C" NX_EXPORT void nexus_mobile_cloud_save(const char *val) {
    if (!val) return;
    JNIEnv *env = get_jni_env();
    if (!env || !g_activity_global || !g_mid_cloud_save) return;
    jstring jval = env->NewStringUTF(val);
    env->CallVoidMethod(g_activity_global, g_mid_cloud_save, jval);
    env->DeleteLocalRef(jval);
    if (env->ExceptionCheck()) env->ExceptionClear();
}

extern "C" NX_EXPORT int32_t nexus_mobile_cloud_load(char *out_buf, int32_t cap) {
    if (!out_buf || cap <= 1) return 0;
    JNIEnv *env = get_jni_env();
    if (!env || !g_activity_global || !g_mid_cloud_load) { out_buf[0] = 0; return 0; }
    auto jval = static_cast<jstring>(env->CallObjectMethod(g_activity_global, g_mid_cloud_load));
    if (env->ExceptionCheck()) { env->ExceptionClear(); out_buf[0] = 0; return 0; }
    int32_t len = 0;
    copy_jstring(env, jval, out_buf, cap, &len);
    if (jval) env->DeleteLocalRef(jval);
    return len;
}

extern "C" NX_EXPORT int32_t nexus_mobile_iap_is_unlocked(void) { return g_iap_unlocked.load(); }

extern "C" NX_EXPORT int32_t nexus_mobile_iap_price(char *out_buf, int32_t cap) {
    if (!out_buf || cap <= 1) return 0;
    std::lock_guard<std::mutex> lk(g_lock);
    int32_t n = static_cast<int32_t>(std::min<size_t>(std::strlen(g_iap_price), static_cast<size_t>(cap - 1)));
    std::memcpy(out_buf, g_iap_price, static_cast<size_t>(n));
    out_buf[n] = 0;
    return n;
}

extern "C" NX_EXPORT void nexus_mobile_iap_purchase(void) {
    JNIEnv *env = get_jni_env();
    if (!env || !g_activity_global || !g_mid_iap_action) return;
    g_iap_status.store(1);
    env->CallVoidMethod(g_activity_global, g_mid_iap_action, static_cast<jint>(0));
    if (env->ExceptionCheck()) env->ExceptionClear();
}

extern "C" NX_EXPORT void nexus_mobile_iap_restore(void) {
    JNIEnv *env = get_jni_env();
    if (!env || !g_activity_global || !g_mid_iap_action) return;
    g_iap_status.store(1);
    env->CallVoidMethod(g_activity_global, g_mid_iap_action, static_cast<jint>(1));
    if (env->ExceptionCheck()) env->ExceptionClear();
}

extern "C" NX_EXPORT int32_t nexus_mobile_iap_poll_status(void) {
    return g_iap_status.exchange(0);
}

extern "C" NX_EXPORT void nexus_mobile_games_unlock_achievement(const char *logical_id) {
    if (!logical_id) return;
    JNIEnv *env = get_jni_env();
    if (!env || !g_activity_global || !g_mid_games_action) return;
    jstring jid = env->NewStringUTF(logical_id);
    env->CallVoidMethod(g_activity_global, g_mid_games_action, static_cast<jint>(0), jid);
    env->DeleteLocalRef(jid);
    if (env->ExceptionCheck()) env->ExceptionClear();
}

extern "C" NX_EXPORT void nexus_mobile_games_show_achievements(void) {
    JNIEnv *env = get_jni_env();
    if (!env || !g_activity_global || !g_mid_games_action) return;
    jstring jempty = env->NewStringUTF("");
    env->CallVoidMethod(g_activity_global, g_mid_games_action, static_cast<jint>(1), jempty);
    env->DeleteLocalRef(jempty);
    if (env->ExceptionCheck()) env->ExceptionClear();
}

extern "C" NX_EXPORT void nexus_mobile_share_rgba(const uint8_t *rgba, int32_t w, int32_t h, const char *title) {
    if (!rgba || w <= 0 || h <= 0) return;
    JNIEnv *env = get_jni_env();
    if (!env || !g_activity_global || !g_mid_share_rgba) return;
    jsize nbytes = static_cast<jsize>(w * h * 4);
    jbyteArray jbuf = env->NewByteArray(nbytes);
    if (!jbuf) return;
    env->SetByteArrayRegion(jbuf, 0, nbytes, reinterpret_cast<const jbyte *>(rgba));
    jstring jtitle = env->NewStringUTF(title ? title : "");
    env->CallVoidMethod(g_activity_global, g_mid_share_rgba, jbuf, static_cast<jint>(w), static_cast<jint>(h), jtitle);
    env->DeleteLocalRef(jtitle);
    env->DeleteLocalRef(jbuf);
    if (env->ExceptionCheck()) env->ExceptionClear();
}

extern "C" NX_EXPORT void nexus_mobile_update_check(void) {
    JNIEnv *env = get_jni_env();
    if (!env || !g_activity_global || !g_mid_update_check) return;
    env->CallVoidMethod(g_activity_global, g_mid_update_check);
    if (env->ExceptionCheck()) env->ExceptionClear();
}

extern "C" NX_EXPORT int32_t nexus_mobile_update_status(void) {
    return g_update_status.load();
}

extern "C" NX_EXPORT int32_t nexus_mobile_update_version(char *out_buf, int32_t cap) {
    if (!out_buf || cap <= 1) return 0;
    std::lock_guard<std::mutex> lk(g_lock);
    int32_t n = static_cast<int32_t>(std::min<size_t>(std::strlen(g_update_version), static_cast<size_t>(cap - 1)));
    std::memcpy(out_buf, g_update_version, static_cast<size_t>(n));
    out_buf[n] = 0;
    return n;
}

extern "C" NX_EXPORT void nexus_mobile_update_open_store(void) {
    JNIEnv *env = get_jni_env();
    if (!env || !g_activity_global || !g_mid_update_open_store) return;
    env->CallVoidMethod(g_activity_global, g_mid_update_open_store);
    if (env->ExceptionCheck()) env->ExceptionClear();
}

/* =========================================================================
 * Native Android Paint+Canvas Font Bridge (0 MB bundled font files)
 * ========================================================================= */
extern "C" NX_EXPORT int32_t nexus_font_measure(const char *utf8, float size_px, int32_t weight, float *out_w, float *out_h) {
    if (!utf8 || !utf8[0] || size_px <= 0.0f) return 0;
    JNIEnv *env = get_jni_env();
    if (!env || !g_font_helper_cls || !g_mid_font_measure) return 0;
    jstring jtext = env->NewStringUTF(utf8);
    auto jarr = static_cast<jfloatArray>(env->CallStaticObjectMethod(
        g_font_helper_cls, g_mid_font_measure, jtext, static_cast<jfloat>(size_px), static_cast<jint>(weight)
    ));
    env->DeleteLocalRef(jtext);
    if (env->ExceptionCheck()) { env->ExceptionClear(); return 0; }
    if (!jarr) return 0;
    float wh[2] = {0.0f, 0.0f};
    env->GetFloatArrayRegion(jarr, 0, 2, wh);
    env->DeleteLocalRef(jarr);
    if (out_w) *out_w = wh[0];
    if (out_h) *out_h = wh[1];
    return 1;
}

extern "C" NX_EXPORT int32_t nexus_font_rasterize(
    const char *utf8, float size_px, int32_t weight, int32_t max_w_px, int32_t max_h_px,
    uint8_t *out_rgba, int32_t *out_w, int32_t *out_h
) {
    if (!utf8 || !utf8[0] || !out_rgba || !out_w || !out_h || max_w_px <= 0 || max_h_px <= 0) return 0;
    JNIEnv *env = get_jni_env();
    if (!env || !g_font_helper_cls || !g_mid_font_rasterize) return 0;
    jstring jtext = env->NewStringUTF(utf8);
    jintArray jdims = env->NewIntArray(2);
    auto jpx = static_cast<jbyteArray>(env->CallStaticObjectMethod(
        g_font_helper_cls, g_mid_font_rasterize, jtext,
        static_cast<jfloat>(size_px), static_cast<jint>(weight),
        static_cast<jint>(max_w_px), static_cast<jint>(max_h_px), jdims
    ));
    env->DeleteLocalRef(jtext);
    if (env->ExceptionCheck()) {
        env->ExceptionClear();
        if (jdims) env->DeleteLocalRef(jdims);
        return 0;
    }
    if (!jpx) {
        if (jdims) env->DeleteLocalRef(jdims);
        return 0;
    }
    jint dims[2] = {0, 0};
    env->GetIntArrayRegion(jdims, 0, 2, dims);
    env->DeleteLocalRef(jdims);
    int32_t rw = dims[0];
    int32_t rh = dims[1];
    jsize want = static_cast<jsize>(rw * rh * 4);
    jsize got = env->GetArrayLength(jpx);
    if (rw <= 0 || rh <= 0 || rw > max_w_px || rh > max_h_px || got < want) {
        env->DeleteLocalRef(jpx);
        return 0;
    }
    env->GetByteArrayRegion(jpx, 0, want, reinterpret_cast<jbyte *>(out_rgba));
    env->DeleteLocalRef(jpx);
    *out_w = rw;
    *out_h = rh;
    return 1;
}

/* =========================================================================
 * JNI Lifecycle & Input Entrypoints
 * ========================================================================= */
extern "C" JNIEXPORT jint JNI_OnLoad(JavaVM *vm, void *) {
    g_jvm = vm;
    return JNI_VERSION_1_6;
}

#define NX_JNI_FN(ret, name) extern "C" JNIEXPORT ret JNICALL Java___ANDROID_APP_ID_JNI___MainActivity_##name

NX_JNI_FN(void, nativeInit)(JNIEnv *env, jobject thiz, jint deviceClass, jint localeCode, jint hasHaptics, jint hasMotion) {
    if (g_activity_global) env->DeleteGlobalRef(g_activity_global);
    g_activity_global = env->NewGlobalRef(thiz);
    jclass actCls = env->GetObjectClass(thiz);
    g_mid_haptic = env->GetMethodID(actCls, "onNativeHaptic", "(I)V");
    g_mid_storage_get = env->GetMethodID(actCls, "onNativeStorageGet", "(Ljava/lang/String;)Ljava/lang/String;");
    g_mid_storage_set = env->GetMethodID(actCls, "onNativeStorageSet", "(Ljava/lang/String;Ljava/lang/String;)V");
    g_mid_cloud_save = env->GetMethodID(actCls, "onNativeCloudSave", "(Ljava/lang/String;)V");
    g_mid_cloud_load = env->GetMethodID(actCls, "onNativeCloudLoad", "()Ljava/lang/String;");
    g_mid_iap_action = env->GetMethodID(actCls, "onNativeIapAction", "(I)V");
    g_mid_games_action = env->GetMethodID(actCls, "onNativeGamesAction", "(ILjava/lang/String;)V");
    g_mid_motion_toggle = env->GetMethodID(actCls, "onNativeMotionToggle", "(Z)V");
    g_mid_share_rgba = env->GetMethodID(actCls, "onNativeShareRgba", "([BIILjava/lang/String;)V");
    g_mid_update_check = env->GetMethodID(actCls, "onNativeUpdateCheck", "()V");
    g_mid_update_open_store = env->GetMethodID(actCls, "onNativeUpdateOpenStore", "()V");
    if (env->ExceptionCheck()) env->ExceptionClear();
    env->DeleteLocalRef(actCls);

    jclass helperCls = env->FindClass("__ANDROID_APP_PATH__/NexusFontHelper");
    if (helperCls) {
        if (g_font_helper_cls) env->DeleteGlobalRef(g_font_helper_cls);
        g_font_helper_cls = static_cast<jclass>(env->NewGlobalRef(helperCls));
        g_mid_font_measure = env->GetStaticMethodID(g_font_helper_cls, "measure", "(Ljava/lang/String;FI)[F");
        g_mid_font_rasterize = env->GetStaticMethodID(g_font_helper_cls, "rasterize", "(Ljava/lang/String;FIII[I)[B");
        env->DeleteLocalRef(helperCls);
    }
    if (env->ExceptionCheck()) env->ExceptionClear();

    g_device_class.store(deviceClass);
    g_locale_code.store(localeCode);
    g_has_haptics.store(hasHaptics);
    g_has_motion.store(hasMotion);
}

NX_JNI_FN(void, nativeSurfaceReady)(JNIEnv *env, jobject, jobject surface, jint pw, jint ph, jfloat density) {
    ANativeWindow *nw = surface ? ANativeWindow_fromSurface(env, surface) : nullptr;
    {
        std::lock_guard<std::mutex> lk(g_lock);
        if (g_anw && g_anw == nw) {
            if (nw) ANativeWindow_release(nw);
        } else {
            if (g_anw) ANativeWindow_release(g_anw);
            g_anw = nw;
        }
        double sc = std::max(0.5, static_cast<double>(density));
        g_metrics[0] = std::max<int64_t>(1, static_cast<int64_t>(std::llround(pw / sc)));
        g_metrics[1] = std::max<int64_t>(1, static_cast<int64_t>(std::llround(ph / sc)));
        g_metrics[2] = std::max<int64_t>(1, pw);
        g_metrics[3] = std::max<int64_t>(1, ph);
        g_metrics[4] = static_cast<int64_t>(std::llround(sc * 1000.0));
        g_metrics[9] = 3;
    }
    g_background.store(false);
    if (nw) ensure_worker_started();
}

NX_JNI_FN(void, nativeSurfaceDestroyed)(JNIEnv *, jobject) {
    g_background.store(true);
    std::lock_guard<std::mutex> lk(g_lock);
    if (g_anw) {
        ANativeWindow_release(g_anw);
        g_anw = nullptr;
    }
    g_metrics[9] = 4;
}

NX_JNI_FN(void, nativeSetSafeArea)(JNIEnv *, jobject, jint sx, jint sy, jint sw, jint sh) {
    std::lock_guard<std::mutex> lk(g_lock);
    g_metrics[5] = sx;
    g_metrics[6] = sy;
    g_metrics[7] = std::max<int64_t>(1, sw);
    g_metrics[8] = std::max<int64_t>(1, sh);
}

NX_JNI_FN(void, nativePushTouch)(JNIEnv *, jobject, jint kind, jint touchId, jdouble xDp, jdouble yDp, jdouble pressure) {
    std::lock_guard<std::mutex> lk(g_lock);
    if (g_ev_count >= kEvCap) return;
    int64_t tid = static_cast<int64_t>(touchId);
    int64_t slot_bit = (tid >= 0 ? tid : 0) % 10;
    if (kind == 15 || kind == 16) g_active_touch_mask |= (1LL << slot_bit);
    else if (kind == 17 || kind == 18) g_active_touch_mask &= ~(1LL << slot_bit);
    int slot = (g_ev_head + g_ev_count) % kEvCap;
    int64_t *ev = g_ev_ring[slot];
    std::memset(ev, 0, sizeof(g_ev_ring[0]));
    ev[0] = static_cast<int64_t>(kind);
    ev[10] = f64_bits(xDp);
    ev[11] = f64_bits(yDp);
    ev[19] = g_active_touch_mask != 0 ? 1 : 0;
    ev[21] = tid;
    ev[22] = f64_bits(pressure);
    g_ev_count += 1;
}

NX_JNI_FN(void, nativePushBack)(JNIEnv *, jobject) {
    std::lock_guard<std::mutex> lk(g_lock);
    if (g_ev_count >= kEvCap) return;
    int slot = (g_ev_head + g_ev_count) % kEvCap;
    int64_t *ev = g_ev_ring[slot];
    std::memset(ev, 0, sizeof(g_ev_ring[0]));
    ev[0] = 20; // EVENT_BACK_REQUESTED
    g_ev_count += 1;
}

NX_JNI_FN(void, nativePushMotion)(JNIEnv *, jobject, jdouble gx, jdouble gy, jdouble gz, jint orientationDeg) {
    if (!g_motion_enabled.load()) return;
    int deg = ((orientationDeg / 90) * 90 % 360 + 360) % 360;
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

NX_JNI_FN(void, nativeSetLocale)(JNIEnv *, jobject, jint localeCode) {
    g_locale_code.store(localeCode);
}

NX_JNI_FN(void, nativeSetPaused)(JNIEnv *, jobject, jboolean paused) {
    g_background.store(paused == JNI_TRUE);
}

NX_JNI_FN(void, nativeSetIapState)(JNIEnv *env, jobject, jint unlocked, jint status, jstring price) {
    g_iap_unlocked.store(unlocked ? 1 : 0);
    if (status != 0) g_iap_status.store(status);
    if (price) {
        std::lock_guard<std::mutex> lk(g_lock);
        copy_jstring(env, price, g_iap_price, sizeof(g_iap_price), nullptr);
    }
}

NX_JNI_FN(void, nativeSetUpdateState)(JNIEnv *env, jobject, jint status, jstring version) {
    g_update_status.store(status);
    std::lock_guard<std::mutex> lk(g_lock);
    if (version) {
        copy_jstring(env, version, g_update_version, sizeof(g_update_version), nullptr);
    } else if (status != 2) {
        g_update_version[0] = 0;
    }
}

NX_JNI_FN(void, nativeShutdown)(JNIEnv *, jobject) {
    g_stopping.store(true);
    g_background.store(false);
}
