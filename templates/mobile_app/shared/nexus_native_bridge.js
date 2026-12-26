(function () {
"use strict";

var MOBILE_BRIDGE_PROTOCOL = "NXMB1";

function safeParseJson(raw, fallback) {
    if (raw && typeof raw === "object") return raw;
    if (typeof raw !== "string" || raw.length === 0) return fallback;
    try {
        return JSON.parse(raw);
    } catch (_err) {
        return fallback;
    }
}

function cloneSafeArea(sa) {
    var src = sa || {};
    return {
        top: Number(src.top) || 0,
        bottom: Number(src.bottom) || 0,
        left: Number(src.left) || 0,
        right: Number(src.right) || 0
    };
}

function normalizeCaps(raw, defaultPlatform) {
    var src = raw || {};
    var plat = (src.platform === "ios" || src.platform === "android" || src.platform === "web")
        ? src.platform
        : (defaultPlatform || "web");
    var deviceClass = src.deviceClass === "tablet" ? "tablet" : "phone";
    var hasHaptics = typeof src.hasHaptics === "boolean" ? src.hasHaptics : (deviceClass !== "tablet");
    var hasMotion = typeof src.hasMotion === "boolean" ? src.hasMotion : true;
    var supportsPen = typeof src.supportsPen === "boolean" ? src.supportsPen : (deviceClass === "tablet");
    return {
        protocol: MOBILE_BRIDGE_PROTOCOL,
        platform: plat,
        deviceClass: deviceClass,
        hasHaptics: hasHaptics,
        hasMotion: hasMotion,
        supportsPen: supportsPen,
        locale: String(src.locale || "en"),
        safeArea: cloneSafeArea(src.safeArea)
    };
}

function installNativeBridge(env) {
    var g = env || (typeof globalThis !== "undefined" ? globalThis : (typeof window !== "undefined" ? window : null));
    if (!g) return null;

    var iosBoot = g.__NEXUS_IOS_BOOT__ || null;
    var iosHandler = (g.webkit && g.webkit.messageHandlers && g.webkit.messageHandlers.nexusMobile)
        ? g.webkit.messageHandlers.nexusMobile
        : ((typeof window !== "undefined" && window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.nexusMobile)
            ? window.webkit.messageHandlers.nexusMobile
            : null);
    var androidBridge = g._NexusAndroidBridge || null;

    var transport = null;
    if (iosBoot && iosHandler && typeof iosHandler.postMessage === "function") {
        transport = "ios";
    } else if (androidBridge && typeof androidBridge.getCapabilitiesJson === "function") {
        transport = "android";
    } else {
        return null;
    }

    var caps = transport === "ios"
        ? normalizeCaps(iosBoot.caps, "ios")
        : normalizeCaps(safeParseJson(androidBridge.getCapabilitiesJson(), {}), "android");

    var kvCache = Object.create(null);
    if (transport === "ios" && iosBoot.kv && typeof iosBoot.kv === "object") {
        var keys = Object.keys(iosBoot.kv);
        for (var k = 0; k < keys.length; k += 1) {
            kvCache[keys[k]] = String(iosBoot.kv[keys[k]]);
        }
    }

    var unlocked = transport === "ios"
        ? Boolean(iosBoot.unlocked)
        : (typeof androidBridge.isUnlocked === "function" ? Boolean(androidBridge.isUnlocked()) : false);

    var reqCounter = 0;
    var pending = Object.create(null);
    var entitlementListeners = [];
    var motionListeners = [];
    var lifecycleListeners = [];

    function removeFrom(arr, cb) {
        var idx = arr.indexOf(cb);
        if (idx >= 0) arr.splice(idx, 1);
    }

    function sendAsync(op, payload) {
        reqCounter += 1;
        var reqId = reqCounter;
        var body = payload || {};
        return new Promise(function (resolve, reject) {
            pending[reqId] = { resolve: resolve, reject: reject };
            try {
                if (transport === "ios") {
                    iosHandler.postMessage({
                        reqId: reqId,
                        op: op,
                        payload: body
                    });
                } else {
                    androidBridge.callAsync(reqId, op, JSON.stringify(body));
                }
            } catch (err) {
                delete pending[reqId];
                reject(err);
            }
        });
    }

    function sendOneWay(op, payload) {
        try {
            if (transport === "ios") {
                iosHandler.postMessage({
                    reqId: 0,
                    op: op,
                    payload: payload || {}
                });
                return true;
            }
            if (op === "triggerHaptic" && typeof androidBridge.triggerHaptic === "function") {
                return Boolean(androidBridge.triggerHaptic(String((payload && payload.style) || "light")));
            }
            if (op === "startMotion" && typeof androidBridge.startMotion === "function") {
                return Boolean(androidBridge.startMotion());
            }
            if (op === "stopMotion" && typeof androidBridge.stopMotion === "function") {
                return Boolean(androidBridge.stopMotion());
            }
        } catch (_err) {}
        return false;
    }

    g.__nexusMobileResolve = function (reqId, result) {
        var entry = pending[reqId];
        if (!entry) return;
        delete pending[reqId];
        entry.resolve(result);
    };

    g.__nexusMobileReject = function (reqId, errMsg) {
        var entry = pending[reqId];
        if (!entry) return;
        delete pending[reqId];
        entry.reject(new Error(String(errMsg || "native_bridge_error")));
    };

    g.__nexusMobileEmit = function (event, payload) {
        var ev = String(event || "");
        var data = payload || {};
        var i;
        if (ev === "entitlement") {
            unlocked = Boolean(data.unlocked);
            for (i = 0; i < entitlementListeners.length; i += 1) {
                try { entitlementListeners[i](unlocked); } catch (_err) {}
            }
        } else if (ev === "motion") {
            for (i = 0; i < motionListeners.length; i += 1) {
                try { motionListeners[i](data); } catch (_err) {}
            }
        } else if (ev === "viewport") {
            if (data.safeArea) {
                caps.safeArea = cloneSafeArea(data.safeArea);
            }
            for (i = 0; i < lifecycleListeners.length; i += 1) {
                try { lifecycleListeners[i]("viewport", data); } catch (_err) {}
            }
        } else if (ev === "pause" || ev === "resume" || ev === "back") {
            for (i = 0; i < lifecycleListeners.length; i += 1) {
                try { lifecycleListeners[i](ev, data); } catch (_err) {}
            }
        }
    };

    var bridge = {
        protocol: MOBILE_BRIDGE_PROTOCOL,
        transport: transport,
        isMock: false,
        getCapabilities: function () {
            return {
                protocol: caps.protocol,
                platform: caps.platform,
                deviceClass: caps.deviceClass,
                hasHaptics: caps.hasHaptics,
                hasMotion: caps.hasMotion,
                supportsPen: caps.supportsPen,
                locale: caps.locale,
                safeArea: cloneSafeArea(caps.safeArea)
            };
        },
        storageGetSync: function (key) {
            var k = String(key || "");
            if (transport === "ios") {
                return kvCache[k] !== undefined ? kvCache[k] : "";
            }
            try {
                return String(androidBridge.storageGetSync(k) || "");
            } catch (_err) {
                return "";
            }
        },
        storageSetSync: function (key, value) {
            var k = String(key || "");
            var v = String(value || "");
            if (transport === "ios") {
                kvCache[k] = v;
                return sendOneWay("storageSet", { key: k, value: v });
            }
            try {
                return Boolean(androidBridge.storageSetSync(k, v));
            } catch (_err) {
                return false;
            }
        },
        storageRemoveSync: function (key) {
            var k = String(key || "");
            if (transport === "ios") {
                delete kvCache[k];
                sendOneWay("storageRemove", { key: k });
                return;
            }
            try {
                androidBridge.storageRemoveSync(k);
            } catch (_err) {}
        },
        storageFlush: function () {
            if (transport === "ios") {
                return sendOneWay("storageFlush", {});
            }
            try {
                return Boolean(androidBridge.storageFlush());
            } catch (_err) {
                return false;
            }
        },
        cloudLoad: function () {
            return sendAsync("cloudLoad", {});
        },
        cloudSave: function (payload) {
            return sendAsync("cloudSave", { payload: String(payload || "") });
        },
        loadProduct: function (productId) {
            return sendAsync("loadProduct", { productId: String(productId || "") });
        },
        purchase: function (productId) {
            return sendAsync("purchase", { productId: String(productId || "") }).then(function (res) {
                if (res && typeof res.unlocked === "boolean") {
                    var changed = res.unlocked !== unlocked;
                    unlocked = res.unlocked;
                    if (changed) {
                        for (var i = 0; i < entitlementListeners.length; i += 1) {
                            try { entitlementListeners[i](unlocked); } catch (_err) {}
                        }
                    }
                }
                return res;
            });
        },
        restorePurchases: function () {
            return sendAsync("restorePurchases", {}).then(function (res) {
                if (res && typeof res.unlocked === "boolean") {
                    var changed = res.unlocked !== unlocked;
                    unlocked = res.unlocked;
                    if (changed) {
                        for (var i = 0; i < entitlementListeners.length; i += 1) {
                            try { entitlementListeners[i](unlocked); } catch (_err) {}
                        }
                    }
                }
                return res;
            });
        },
        isUnlocked: function () {
            return unlocked;
        },
        onEntitlementChange: function (cb) {
            if (typeof cb === "function") entitlementListeners.push(cb);
            return function () { removeFrom(entitlementListeners, cb); };
        },
        triggerHaptic: function (style) {
            if (!caps.hasHaptics) return false;
            return sendOneWay("triggerHaptic", { style: String(style || "light") });
        },
        startMotion: function () {
            if (!caps.hasMotion) return false;
            return sendOneWay("startMotion", {});
        },
        stopMotion: function () {
            return sendOneWay("stopMotion", {});
        },
        onMotionSample: function (cb) {
            if (typeof cb === "function") motionListeners.push(cb);
            return function () { removeFrom(motionListeners, cb); };
        },
        signInGameServices: function () {
            return sendAsync("signInGameServices", {});
        },
        unlockAchievement: function (logicalId) {
            return sendAsync("unlockAchievement", { logicalId: String(logicalId || "") });
        },
        submitScore: function (boardId, score) {
            return sendAsync("submitScore", { boardId: String(boardId || ""), score: Number(score) || 0 });
        },
        showAchievements: function () {
            return sendAsync("showAchievements", {});
        },
        showLeaderboard: function (boardId) {
            return sendAsync("showLeaderboard", { boardId: String(boardId || "") });
        },
        savePhoto: function (pngBase64) {
            return sendAsync("savePhoto", { pngBase64: String(pngBase64 || "") });
        },
        sharePhoto: function (pngBase64, caption) {
            return sendAsync("sharePhoto", {
                pngBase64: String(pngBase64 || ""),
                caption: String(caption || "")
            });
        },
        onLifecycle: function (cb) {
            if (typeof cb === "function") lifecycleListeners.push(cb);
            return function () { removeFrom(lifecycleListeners, cb); };
        }
    };

    g.NexusMobileNative = bridge;
    return bridge;
}

if (typeof module !== "undefined" && module.exports) {
    module.exports = { installNativeBridge: installNativeBridge };
} else {
    installNativeBridge(typeof globalThis !== "undefined" ? globalThis : (typeof window !== "undefined" ? window : null));
}
})();
