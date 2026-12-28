(function () {
"use strict";

var MOBILE_BRIDGE_PROTOCOL = "NXMB1";
var DEFAULT_PHONE_MAX_PIXELS = 1382400;
var DEFAULT_TABLET_MAX_PIXELS = 4194304;
var DEFAULT_DESIGN_WIDTH = 360;
var DEFAULT_MIN_DESIGN_HEIGHT = 560;
var DEFAULT_MAX_DESIGN_HEIGHT = 920;
var DEFAULT_TABLET_HEIGHT_PORTRAIT = 640;
var DEFAULT_TABLET_HEIGHT_LANDSCAPE = 600;
var SAVE_ENVELOPE_PREFIX = "NXSV1|";

function isFiniteNum(v) {
    return typeof v === "number" && Number.isFinite(v);
}

function clamp(v, lo, hi) {
    if (!isFiniteNum(v)) return lo;
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
}

function nowMs() {
    if (typeof performance !== "undefined" && performance && typeof performance.now === "function") {
        return performance.now();
    }
    return Date.now();
}

function detectDeviceProfile(env) {
    var info = env || {};
    var nav = info.navigator || (typeof navigator !== "undefined" ? navigator : null);
    var ua = String(info.userAgent || (nav && nav.userAgent) || "");
    var maxTouchPoints = isFiniteNum(info.maxTouchPoints)
        ? info.maxTouchPoints
        : (nav && isFiniteNum(nav.maxTouchPoints) ? nav.maxTouchPoints : 0);
    var winObj = info.window || (typeof window !== "undefined" ? window : null);
    var winW = isFiniteNum(info.width) ? info.width : (winObj && isFiniteNum(winObj.innerWidth) ? winObj.innerWidth : 390);
    var winH = isFiniteNum(info.height) ? info.height : (winObj && isFiniteNum(winObj.innerHeight) ? winObj.innerHeight : 844);

    var platform = "web";
    if (info.platform === "ios" || info.platform === "android" || info.platform === "web") {
        platform = info.platform;
    } else if (/iPad|iPhone|iPod/i.test(ua) || (/Macintosh/i.test(ua) && maxTouchPoints > 1)) {
        platform = "ios";
    } else if (/Android/i.test(ua)) {
        platform = "android";
    }

    var isIpad = info.isIpad === true ||
        /iPad/i.test(ua) ||
        (/Macintosh/i.test(ua) && maxTouchPoints > 1);

    var deviceClass = "phone";
    if (info.deviceClass === "tablet" || info.deviceClass === "phone") {
        deviceClass = info.deviceClass;
    } else if (isIpad || (platform === "android" && Math.min(winW, winH) >= 600)) {
        deviceClass = "tablet";
    } else if (maxTouchPoints > 0 && Math.min(winW, winH) >= 600) {
        deviceClass = "tablet";
    }

    var hasHaptics;
    if (typeof info.hasHaptics === "boolean") {
        hasHaptics = info.hasHaptics;
    } else if (isIpad) {
        hasHaptics = false;
    } else {
        hasHaptics = (platform === "ios" || platform === "android");
    }

    var hasMotion = typeof info.hasMotion === "boolean"
        ? info.hasMotion
        : (platform === "ios" || platform === "android");

    var supportsPen = typeof info.supportsPen === "boolean"
        ? info.supportsPen
        : (isIpad || (deviceClass === "tablet" && maxTouchPoints > 0));

    return {
        platform: platform,
        deviceClass: deviceClass,
        isIpad: isIpad,
        hasHaptics: hasHaptics,
        hasMotion: hasMotion,
        supportsPen: supportsPen
    };
}

function computeAdaptiveViewport(winW, winH, dpr, safeArea, options) {
    var opts = options || {};
    var safeW = (isFiniteNum(winW) && winW > 0) ? winW : 390;
    var safeH = (isFiniteNum(winH) && winH > 0) ? winH : 844;
    var safeDpr = (isFiniteNum(dpr) && dpr > 0) ? dpr : 1;
    var sa = safeArea || {};
    var saTop = isFiniteNum(sa.top) ? Math.max(0, sa.top) : 0;
    var saBottom = isFiniteNum(sa.bottom) ? Math.max(0, sa.bottom) : 0;
    var saLeft = isFiniteNum(sa.left) ? Math.max(0, sa.left) : 0;
    var saRight = isFiniteNum(sa.right) ? Math.max(0, sa.right) : 0;

    var designWidth = isFiniteNum(opts.designWidth) && opts.designWidth > 0 ? opts.designWidth : DEFAULT_DESIGN_WIDTH;
    var minDesignHeight = isFiniteNum(opts.minDesignHeight) && opts.minDesignHeight > 0 ? opts.minDesignHeight : DEFAULT_MIN_DESIGN_HEIGHT;
    var maxDesignHeight = isFiniteNum(opts.maxDesignHeight) && opts.maxDesignHeight >= minDesignHeight ? opts.maxDesignHeight : DEFAULT_MAX_DESIGN_HEIGHT;
    var tabletHeightPortrait = isFiniteNum(opts.tabletDesignHeightPortrait) && opts.tabletDesignHeightPortrait > 0
        ? opts.tabletDesignHeightPortrait : DEFAULT_TABLET_HEIGHT_PORTRAIT;
    var tabletHeightLandscape = isFiniteNum(opts.tabletDesignHeightLandscape) && opts.tabletDesignHeightLandscape > 0
        ? opts.tabletDesignHeightLandscape : DEFAULT_TABLET_HEIGHT_LANDSCAPE;
    var phoneMaxPixels = isFiniteNum(opts.phoneMaxPixels) && opts.phoneMaxPixels > 0 ? opts.phoneMaxPixels : DEFAULT_PHONE_MAX_PIXELS;
    var tabletMaxPixels = isFiniteNum(opts.tabletMaxPixels) && opts.tabletMaxPixels > 0 ? opts.tabletMaxPixels : DEFAULT_TABLET_MAX_PIXELS;
    var deviceClass = opts.deviceClass === "tablet" ? "tablet" : "phone";

    var maxPixels = deviceClass === "tablet" ? tabletMaxPixels : phoneMaxPixels;
    var ratio = Math.min(
        safeDpr,
        2.0,
        4096 / Math.max(safeW, safeH),
        Math.sqrt(maxPixels / (safeW * safeH))
    );
    var pixelWidth = Math.max(1, Math.floor(safeW * ratio));
    var pixelHeight = Math.max(1, Math.floor(safeH * ratio));
    var aspect = safeW / Math.max(1, safeH);

    var rawDesignH = Math.round((designWidth * safeH) / Math.max(1, safeW));
    var isLandscape = safeW > safeH;
    var isWideStage = rawDesignH < minDesignHeight;
    var hudDesignW = designWidth;
    var hudDesignH;
    var hudScale;
    var hudW;
    var hudH;
    var hudLeft;
    var cameraZoomScale;

    if (!isWideStage) {
        hudDesignH = Math.min(maxDesignHeight, rawDesignH);
        hudScale = safeW / hudDesignW;
        hudW = safeW;
        hudH = safeH;
        hudLeft = 0;
        cameraZoomScale = 1.0;
    } else {
        hudDesignH = isLandscape ? tabletHeightLandscape : tabletHeightPortrait;
        hudScale = safeH / hudDesignH;
        hudW = Math.min(safeW, hudDesignW * hudScale);
        hudH = safeH;
        hudLeft = (safeW - hudW) * 0.5;
        cameraZoomScale = isLandscape ? 1.12 : 1.06;
    }

    var invScale = hudScale > 0 ? (1.0 / hudScale) : 1.0;
    var hudRect = { left: hudLeft, top: 0, width: hudW, height: hudH };

    function clientToStageNorm(clientX, clientY) {
        var nx = ((isFiniteNum(clientX) ? clientX : 0) / safeW) * 2.0 - 1.0;
        var ny = 1.0 - ((isFiniteNum(clientY) ? clientY : 0) / safeH) * 2.0;
        return [nx, ny];
    }

    function clientToHud(clientX, clientY) {
        var cx = isFiniteNum(clientX) ? clientX : -1;
        var cy = isFiniteNum(clientY) ? clientY : -1;
        var hx = (cx - hudRect.left) * invScale;
        var hy = (cy - hudRect.top) * invScale;
        var inside = hx >= 0 && hx <= hudDesignW && hy >= 0 && hy <= hudDesignH;
        return { x: hx, y: hy, insideHud: inside };
    }

    return {
        windowWidth: safeW,
        windowHeight: safeH,
        dpr: safeDpr,
        renderRatio: ratio,
        pixelWidth: pixelWidth,
        pixelHeight: pixelHeight,
        aspect: aspect,
        deviceClass: deviceClass,
        isLandscape: isLandscape,
        isWideStage: isWideStage,
        maxPixels: maxPixels,
        hudDesignW: hudDesignW,
        hudDesignH: hudDesignH,
        hudScale: hudScale,
        hudRect: hudRect,
        cameraZoomScale: cameraZoomScale,
        safeTopDesign: Math.round(saTop * invScale),
        safeBottomDesign: Math.round(saBottom * invScale),
        safeLeftDesign: Math.round(saLeft * invScale),
        safeRightDesign: Math.round(saRight * invScale),
        clientToStageNorm: clientToStageNorm,
        clientToHud: clientToHud
    };
}

function createMotionFilter(options) {
    var opts = options || {};
    var enabled = opts.enabled !== false;
    var smoothing = clamp(isFiniteNum(opts.smoothing) ? opts.smoothing : 0.16, 0.02, 1.0);
    var deadzoneRad = isFiniteNum(opts.deadzoneRad) ? Math.max(0, opts.deadzoneRad) : 0.008;
    var maxParallaxRad = isFiniteNum(opts.maxParallaxRad) ? Math.max(0.01, opts.maxParallaxRad) : 0.15;
    var parallaxGain = isFiniteNum(opts.parallaxGain) ? opts.parallaxGain : 0.35;
    var maxGravityBias = isFiniteNum(opts.maxGravityBias) ? Math.max(0.05, opts.maxGravityBias) : 0.38;
    var recenterRate = clamp(isFiniteNum(opts.recenterRate) ? opts.recenterRate : 0.012, 0.0, 0.25);

    var initialized = false;
    var baselinePitch = 0;
    var baselineRoll = 0;
    var filteredYaw = 0;
    var filteredPitch = 0;
    var filteredGravX = 0;
    var filteredGravY = 0;
    var lastPitch = 0;
    var lastRoll = 0;

    function zeroState() {
        return {
            parallaxYaw: 0,
            parallaxPitch: 0,
            lightShiftX: 0,
            lightShiftY: 0,
            hingeGravityX: 0,
            hingeGravityY: 0,
            active: false
        };
    }

    function wrapAnglePi(a) {
        var tau = 2 * Math.PI;
        return a - tau * Math.round(a / tau);
    }

    function alignAxes(pitch, roll, orientationDeg) {
        var deg = ((Math.round((isFiniteNum(orientationDeg) ? orientationDeg : 0) / 90) * 90) % 360 + 360) % 360;
        if (deg === 90) {
            return { pitch: -roll, roll: pitch };
        }
        if (deg === 180) {
            return { pitch: -pitch, roll: -roll };
        }
        if (deg === 270) {
            return { pitch: roll, roll: -pitch };
        }
        return { pitch: pitch, roll: roll };
    }

    function update(sample) {
        if (!enabled || !sample) {
            return zeroState();
        }
        var aligned;
        if (isFiniteNum(sample.gx) && isFiniteNum(sample.gy) && isFiniteNum(sample.gz)) {
            var gx = sample.gx;
            var gy = sample.gy;
            var gz = sample.gz;
            var deg = ((Math.round((isFiniteNum(sample.screenOrientationDeg) ? sample.screenOrientationDeg : 0) / 90) * 90) % 360 + 360) % 360;
            var sgx = gx;
            var sgy = gy;
            if (deg === 90) {
                sgx = gy;
                sgy = -gx;
            } else if (deg === 180) {
                sgx = -gx;
                sgy = -gy;
            } else if (deg === 270) {
                sgx = -gy;
                sgy = gx;
            }
            aligned = {
                roll: Math.atan2(sgx, Math.max(0.001, Math.hypot(sgy, gz))),
                pitch: Math.atan2(sgy, -gz)
            };
        } else {
            var rawPitch = isFiniteNum(sample.pitch) ? sample.pitch : 0;
            var rawRoll = isFiniteNum(sample.roll) ? sample.roll : 0;
            aligned = alignAxes(rawPitch, rawRoll, sample.screenOrientationDeg);
        }
        lastPitch = aligned.pitch;
        lastRoll = aligned.roll;

        if (!initialized) {
            baselinePitch = aligned.pitch;
            baselineRoll = aligned.roll;
            initialized = true;
            return zeroState();
        }

        var dPitch = wrapAnglePi(aligned.pitch - baselinePitch);
        var dRoll = wrapAnglePi(aligned.roll - baselineRoll);

        // Gentle auto-recenter so lying down or resting an iPad on a stand never locks in a bias.
        if (recenterRate > 0) {
            baselinePitch = wrapAnglePi(baselinePitch + dPitch * recenterRate);
            baselineRoll = wrapAnglePi(baselineRoll + dRoll * recenterRate);
        }

        if (Math.abs(dPitch) < deadzoneRad) dPitch = 0;
        if (Math.abs(dRoll) < deadzoneRad) dRoll = 0;

        var targetYaw = clamp(dRoll * parallaxGain, -maxParallaxRad, maxParallaxRad);
        var targetPitch = clamp(dPitch * parallaxGain, -maxParallaxRad, maxParallaxRad);
        var targetGravX = clamp(Math.sin(dRoll), -maxGravityBias, maxGravityBias);
        var targetGravY = clamp(Math.sin(dPitch), -maxGravityBias, maxGravityBias);

        filteredYaw += (targetYaw - filteredYaw) * smoothing;
        filteredPitch += (targetPitch - filteredPitch) * smoothing;
        filteredGravX += (targetGravX - filteredGravX) * smoothing;
        filteredGravY += (targetGravY - filteredGravY) * smoothing;

        var normYaw = filteredYaw / maxParallaxRad;
        var normPitch = filteredPitch / maxParallaxRad;
        var active = Math.abs(filteredYaw) > 0.0005 || Math.abs(filteredPitch) > 0.0005 ||
            Math.abs(filteredGravX) > 0.001 || Math.abs(filteredGravY) > 0.001;

        return {
            parallaxYaw: filteredYaw,
            parallaxPitch: filteredPitch,
            lightShiftX: normYaw,
            lightShiftY: normPitch,
            hingeGravityX: filteredGravX,
            hingeGravityY: filteredGravY,
            active: active
        };
    }

    function recenter() {
        baselinePitch = lastPitch;
        baselineRoll = lastRoll;
        filteredYaw = 0;
        filteredPitch = 0;
        filteredGravX = 0;
        filteredGravY = 0;
    }

    function reset() {
        initialized = false;
        baselinePitch = 0;
        baselineRoll = 0;
        lastPitch = 0;
        lastRoll = 0;
        filteredYaw = 0;
        filteredPitch = 0;
        filteredGravX = 0;
        filteredGravY = 0;
    }

    function setEnabled(flag) {
        enabled = Boolean(flag);
        if (!enabled) {
            filteredYaw = 0;
            filteredPitch = 0;
            filteredGravX = 0;
            filteredGravY = 0;
        }
    }

    function isEnabled() {
        return enabled;
    }

    return {
        update: update,
        recenter: recenter,
        reset: reset,
        setEnabled: setEnabled,
        isEnabled: isEnabled
    };
}

function defaultHash32(text) {
    var s = String(text || "");
    var h = 2166136261;
    for (var i = 0; i < s.length; i += 1) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 16777619) >>> 0;
    }
    var hex = h.toString(16);
    while (hex.length < 8) hex = "0" + hex;
    return hex;
}

function wrapSaveEnvelope(payload, hashFn) {
    var body = String(payload || "");
    var fn = typeof hashFn === "function" ? hashFn : defaultHash32;
    return SAVE_ENVELOPE_PREFIX + String(fn(body)) + "|" + body;
}

function unwrapSaveEnvelope(raw, hashFn) {
    var text = String(raw || "");
    if (text.indexOf(SAVE_ENVELOPE_PREFIX) !== 0) {
        return { ok: false, error: "invalid_prefix", payload: "" };
    }
    var rest = text.slice(SAVE_ENVELOPE_PREFIX.length);
    var sep = rest.indexOf("|");
    if (sep <= 0) {
        return { ok: false, error: "malformed_envelope", payload: "" };
    }
    var expectedHash = rest.slice(0, sep);
    var body = rest.slice(sep + 1);
    var fn = typeof hashFn === "function" ? hashFn : defaultHash32;
    if (String(fn(body)) !== expectedHash) {
        return { ok: false, error: "hash_mismatch", payload: "" };
    }
    return { ok: true, error: "", payload: body };
}

function createMockMobileBridge(options) {
    var opts = options || {};
    var storageBackend = opts.storageBackend || null;
    var mem = Object.create(null);
    var cloudData = String(opts.initialCloudSave || "");
    var unlocked = Boolean(opts.unlocked);
    var restoreAvailable = opts.restoreAvailable !== undefined ? Boolean(opts.restoreAvailable) : unlocked;
    var nextPurchaseOutcome = opts.nextPurchaseOutcome || "purchased";
    var deviceClass = opts.deviceClass === "tablet" ? "tablet" : "phone";
    var platform = opts.platform || "web";
    var hasHaptics = typeof opts.hasHaptics === "boolean" ? opts.hasHaptics : (deviceClass !== "tablet");
    var hasMotion = typeof opts.hasMotion === "boolean" ? opts.hasMotion : true;
    var supportsPen = typeof opts.supportsPen === "boolean" ? opts.supportsPen : (deviceClass === "tablet");
    var locale = String(opts.locale || "en");
    var displayPrice = String(opts.displayPrice || "$2.99");
    var currencyCode = String(opts.currencyCode || "USD");
    var productId = String(opts.productId || "");
    var safeArea = opts.safeArea || { top: 0, bottom: 0, left: 0, right: 0 };

    var hapticLog = [];
    var unlockedAchievements = Object.create(null);
    var submittedScores = [];
    var savedPhotos = [];
    var lifecycleListeners = [];
    var motionListeners = [];
    var motionSampling = false;
    var entitlementListeners = [];

    function emitEntitlement() {
        for (var i = 0; i < entitlementListeners.length; i += 1) {
            try { entitlementListeners[i](unlocked); } catch (_err) {}
        }
    }

    function readBackend(key) {
        if (storageBackend && typeof storageBackend.getItem === "function") {
            try {
                var v = storageBackend.getItem(key);
                return typeof v === "string" ? v : "";
            } catch (_err) {}
        }
        return mem[key] || "";
    }

    function writeBackend(key, value) {
        var s = String(value || "");
        mem[key] = s;
        if (storageBackend && typeof storageBackend.setItem === "function") {
            try {
                storageBackend.setItem(key, s);
                return true;
            } catch (_err) {}
        }
        return true;
    }

    function removeBackend(key) {
        delete mem[key];
        if (storageBackend && typeof storageBackend.removeItem === "function") {
            try { storageBackend.removeItem(key); } catch (_err) {}
        }
    }

    function getCapabilities() {
        return {
            protocol: MOBILE_BRIDGE_PROTOCOL,
            platform: platform,
            deviceClass: deviceClass,
            hasHaptics: hasHaptics,
            hasMotion: hasMotion,
            supportsPen: supportsPen,
            locale: locale,
            safeArea: {
                top: safeArea.top || 0,
                bottom: safeArea.bottom || 0,
                left: safeArea.left || 0,
                right: safeArea.right || 0
            }
        };
    }

    return {
        protocol: MOBILE_BRIDGE_PROTOCOL,
        isMock: true,
        getCapabilities: getCapabilities,
        storageGetSync: readBackend,
        storageSetSync: writeBackend,
        storageRemoveSync: removeBackend,
        storageFlush: function () { return true; },
        cloudLoad: function () { return Promise.resolve(cloudData); },
        cloudSave: function (payload) { cloudData = String(payload || ""); return Promise.resolve(true); },
        loadProduct: function (pid) {
            return Promise.resolve({
                productId: String(pid || productId),
                displayPrice: displayPrice,
                currencyCode: currencyCode,
                title: "Full Unlock"
            });
        },
        purchase: function () {
            if (nextPurchaseOutcome === "purchased") {
                unlocked = true;
                restoreAvailable = true;
                emitEntitlement();
                return Promise.resolve({ status: "purchased", unlocked: true });
            }
            if (nextPurchaseOutcome === "cancelled") {
                return Promise.resolve({ status: "cancelled", unlocked: unlocked });
            }
            return Promise.resolve({ status: "failed", unlocked: unlocked, error: "mock_failure" });
        },
        restorePurchases: function () {
            if (restoreAvailable) {
                unlocked = true;
                emitEntitlement();
                return Promise.resolve({ status: "restored", unlocked: true });
            }
            return Promise.resolve({ status: "none", unlocked: unlocked });
        },
        isUnlocked: function () { return unlocked; },
        onEntitlementChange: function (cb) {
            if (typeof cb === "function") entitlementListeners.push(cb);
            return function () {
                var idx = entitlementListeners.indexOf(cb);
                if (idx >= 0) entitlementListeners.splice(idx, 1);
            };
        },
        triggerHaptic: function (style) {
            if (!hasHaptics) return false;
            hapticLog.push(String(style || "light"));
            return true;
        },
        startMotion: function () {
            if (!hasMotion) return false;
            motionSampling = true;
            return true;
        },
        stopMotion: function () {
            motionSampling = false;
            return true;
        },
        onMotionSample: function (cb) {
            if (typeof cb === "function") motionListeners.push(cb);
            return function () {
                var idx = motionListeners.indexOf(cb);
                if (idx >= 0) motionListeners.splice(idx, 1);
            };
        },
        signInGameServices: function () { return Promise.resolve({ signedIn: true, playerId: "mock-player" }); },
        unlockAchievement: function (logicalId) {
            var id = String(logicalId || "");
            if (id) unlockedAchievements[id] = true;
            return Promise.resolve(true);
        },
        submitScore: function (boardId, score) {
            submittedScores.push({ boardId: String(boardId || ""), score: Number(score) || 0 });
            return Promise.resolve(true);
        },
        showAchievements: function () { return Promise.resolve(true); },
        showLeaderboard: function () { return Promise.resolve(true); },
        savePhoto: function (pngBase64) {
            savedPhotos.push({ kind: "save", bytes: String(pngBase64 || "").length, caption: "" });
            return Promise.resolve({ ok: true });
        },
        sharePhoto: function (pngBase64, caption) {
            savedPhotos.push({ kind: "share", bytes: String(pngBase64 || "").length, caption: String(caption || "") });
            return Promise.resolve({ ok: true });
        },
        onLifecycle: function (cb) {
            if (typeof cb === "function") lifecycleListeners.push(cb);
            return function () {
                var idx = lifecycleListeners.indexOf(cb);
                if (idx >= 0) lifecycleListeners.splice(idx, 1);
            };
        },
        // Mock-only test helpers
        setUnlocked: function (val) { unlocked = Boolean(val); emitEntitlement(); },
        setNextPurchaseOutcome: function (outcome) { nextPurchaseOutcome = String(outcome || "purchased"); },
        setRestoreAvailable: function (val) { restoreAvailable = Boolean(val); },
        setDeviceClass: function (cls) { deviceClass = cls === "tablet" ? "tablet" : "phone"; },
        setHasHaptics: function (val) { hasHaptics = Boolean(val); },
        setHasMotion: function (val) { hasMotion = Boolean(val); },
        emitLifecycle: function (kind, payload) {
            for (var i = 0; i < lifecycleListeners.length; i += 1) {
                try { lifecycleListeners[i](kind, payload || {}); } catch (_err) {}
            }
        },
        emitMotionSample: function (sample) {
            if (!motionSampling) return;
            for (var i = 0; i < motionListeners.length; i += 1) {
                try { motionListeners[i](sample); } catch (_err) {}
            }
        },
        isMotionSampling: function () { return motionSampling; },
        getUnlockedAchievements: function () { return Object.keys(unlockedAchievements); },
        getSubmittedScores: function () { return submittedScores.slice(); },
        getHapticLog: function () { return hapticLog.slice(); },
        getSavedPhotos: function () { return savedPhotos.slice(); }
    };
}

function createMobileBridgeClient(options) {
    var opts = options || {};
    var g = typeof globalThis !== "undefined" ? globalThis : null;
    var nativeBridge = opts.nativeBridge || (g && g.NexusMobileNative) || null;
    var backend = nativeBridge || createMockMobileBridge(opts.mockOptions || {});
    var isMock = !nativeBridge || Boolean(backend.isMock);

    var motionFilter = createMotionFilter(opts.motionOptions || {});
    var motionCallbacks = [];
    var motionUserEnabled = opts.motionEnabled !== false;
    var appPaused = false;
    var lastMotionState = motionFilter.update(null);
    var pauseCallbacks = [];
    var resumeCallbacks = [];
    var backCallbacks = [];
    var viewportCallbacks = [];

    function syncMotionSampling() {
        var caps = getCapabilities();
        var shouldRun = caps.hasMotion && motionUserEnabled && !appPaused && motionCallbacks.length > 0;
        if (shouldRun) {
            motionFilter.setEnabled(true);
            if (typeof backend.startMotion === "function") backend.startMotion();
        } else {
            motionFilter.setEnabled(false);
            lastMotionState = motionFilter.update(null);
            if (typeof backend.stopMotion === "function") backend.stopMotion();
        }
    }

    function getCapabilities() {
        if (typeof backend.getCapabilities === "function") {
            return backend.getCapabilities();
        }
        return detectDeviceProfile({});
    }

    if (typeof backend.onMotionSample === "function") {
        backend.onMotionSample(function (sample) {
            if (!motionUserEnabled || appPaused) return;
            lastMotionState = motionFilter.update(sample);
            for (var i = 0; i < motionCallbacks.length; i += 1) {
                try { motionCallbacks[i](lastMotionState); } catch (_err) {}
            }
        });
    }

    if (typeof backend.onLifecycle === "function") {
        backend.onLifecycle(function (kind, payload) {
            if (kind === "pause") {
                appPaused = true;
                syncMotionSampling();
                for (var p = 0; p < pauseCallbacks.length; p += 1) {
                    try { pauseCallbacks[p](payload); } catch (_err) {}
                }
            } else if (kind === "resume") {
                appPaused = false;
                syncMotionSampling();
                for (var r = 0; r < resumeCallbacks.length; r += 1) {
                    try { resumeCallbacks[r](payload); } catch (_err) {}
                }
            } else if (kind === "back") {
                for (var b = 0; b < backCallbacks.length; b += 1) {
                    try { backCallbacks[b](payload); } catch (_err) {}
                }
            } else if (kind === "viewport") {
                for (var v = 0; v < viewportCallbacks.length; v += 1) {
                    try { viewportCallbacks[v](payload); } catch (_err) {}
                }
            }
        });
    }

    return {
        protocol: MOBILE_BRIDGE_PROTOCOL,
        isMock: isMock,
        rawBackend: backend,
        getCapabilities: getCapabilities,
        storage: {
            getSync: function (key) {
                return typeof backend.storageGetSync === "function" ? String(backend.storageGetSync(key) || "") : "";
            },
            setSync: function (key, value) {
                return typeof backend.storageSetSync === "function" ? Boolean(backend.storageSetSync(key, String(value || ""))) : false;
            },
            removeSync: function (key) {
                if (typeof backend.storageRemoveSync === "function") backend.storageRemoveSync(key);
            },
            flush: function () {
                return typeof backend.storageFlush === "function" ? Boolean(backend.storageFlush()) : true;
            },
            cloudLoad: function () {
                return typeof backend.cloudLoad === "function" ? backend.cloudLoad() : Promise.resolve("");
            },
            cloudSave: function (payload) {
                return typeof backend.cloudSave === "function" ? backend.cloudSave(String(payload || "")) : Promise.resolve(false);
            }
        },
        store: {
            loadProduct: function (productId) {
                return typeof backend.loadProduct === "function"
                    ? backend.loadProduct(productId)
                    : Promise.resolve({ productId: String(productId || ""), displayPrice: "", currencyCode: "", title: "" });
            },
            purchase: function (productId) {
                return typeof backend.purchase === "function"
                    ? backend.purchase(productId)
                    : Promise.resolve({ status: "unavailable", unlocked: false });
            },
            restorePurchases: function () {
                return typeof backend.restorePurchases === "function"
                    ? backend.restorePurchases()
                    : Promise.resolve({ status: "none", unlocked: false });
            },
            isUnlocked: function () {
                return typeof backend.isUnlocked === "function" ? Boolean(backend.isUnlocked()) : false;
            },
            onEntitlementChange: function (cb) {
                return typeof backend.onEntitlementChange === "function"
                    ? backend.onEntitlementChange(cb)
                    : function () {};
            }
        },
        haptics: {
            trigger: function (style) {
                var caps = getCapabilities();
                if (!caps.hasHaptics) return false;
                return typeof backend.triggerHaptic === "function" ? Boolean(backend.triggerHaptic(style || "light")) : false;
            }
        },
        motion: {
            isAvailable: function () { return Boolean(getCapabilities().hasMotion); },
            setEnabled: function (flag) {
                motionUserEnabled = Boolean(flag);
                syncMotionSampling();
            },
            isEnabled: function () { return motionUserEnabled && Boolean(getCapabilities().hasMotion); },
            recenter: function () { motionFilter.recenter(); },
            getState: function () { return lastMotionState; },
            onAttitude: function (cb) {
                if (typeof cb === "function") motionCallbacks.push(cb);
                syncMotionSampling();
                return function () {
                    var idx = motionCallbacks.indexOf(cb);
                    if (idx >= 0) motionCallbacks.splice(idx, 1);
                    syncMotionSampling();
                };
            }
        },
        gameServices: {
            signIn: function () {
                return typeof backend.signInGameServices === "function"
                    ? backend.signInGameServices()
                    : Promise.resolve({ signedIn: false, playerId: "" });
            },
            unlockAchievement: function (logicalId) {
                return typeof backend.unlockAchievement === "function"
                    ? backend.unlockAchievement(logicalId)
                    : Promise.resolve(false);
            },
            submitScore: function (boardId, score) {
                return typeof backend.submitScore === "function"
                    ? backend.submitScore(boardId, score)
                    : Promise.resolve(false);
            },
            showAchievements: function () {
                return typeof backend.showAchievements === "function"
                    ? backend.showAchievements()
                    : Promise.resolve(false);
            },
            showLeaderboard: function (boardId) {
                return typeof backend.showLeaderboard === "function"
                    ? backend.showLeaderboard(boardId)
                    : Promise.resolve(false);
            }
        },
        media: {
            savePhoto: function (pngBase64) {
                return typeof backend.savePhoto === "function"
                    ? backend.savePhoto(pngBase64)
                    : Promise.resolve({ ok: false });
            },
            sharePhoto: function (pngBase64, caption) {
                return typeof backend.sharePhoto === "function"
                    ? backend.sharePhoto(pngBase64, caption)
                    : Promise.resolve({ ok: false });
            }
        },
        lifecycle: {
            onPause: function (cb) {
                if (typeof cb === "function") pauseCallbacks.push(cb);
                return function () {
                    var idx = pauseCallbacks.indexOf(cb);
                    if (idx >= 0) pauseCallbacks.splice(idx, 1);
                };
            },
            onResume: function (cb) {
                if (typeof cb === "function") resumeCallbacks.push(cb);
                return function () {
                    var idx = resumeCallbacks.indexOf(cb);
                    if (idx >= 0) resumeCallbacks.splice(idx, 1);
                };
            },
            onBackPressed: function (cb) {
                if (typeof cb === "function") backCallbacks.push(cb);
                return function () {
                    var idx = backCallbacks.indexOf(cb);
                    if (idx >= 0) backCallbacks.splice(idx, 1);
                };
            },
            onViewportChange: function (cb) {
                if (typeof cb === "function") viewportCallbacks.push(cb);
                return function () {
                    var idx = viewportCallbacks.indexOf(cb);
                    if (idx >= 0) viewportCallbacks.splice(idx, 1);
                };
            }
        }
    };
}

function createAdaptiveFrameScheduler(options) {
    var opts = options || {};
    var idleTimeoutMs = isFiniteNum(opts.idleTimeoutMs) && opts.idleTimeoutMs > 0 ? opts.idleTimeoutMs : 1200;
    var activeIntervalMs = isFiniteNum(opts.activeIntervalMs) && opts.activeIntervalMs >= 0 ? opts.activeIntervalMs : 16;
    var lastActivityMs = isFiniteNum(opts.startTs) ? opts.startTs : nowMs();
    var lastRenderMs = lastActivityMs - activeIntervalMs;
    var sleeping = false;

    function markDirty(ts) {
        lastActivityMs = isFiniteNum(ts) ? ts : nowMs();
        sleeping = false;
    }

    function shouldRender(ts, isAnimating) {
        var now = isFiniteNum(ts) ? ts : nowMs();
        if (isAnimating) {
            lastActivityMs = now;
            sleeping = false;
        }
        if (now - lastActivityMs >= idleTimeoutMs) {
            sleeping = true;
            return false;
        }
        if (now - lastRenderMs < activeIntervalMs) {
            return false;
        }
        lastRenderMs = now;
        return true;
    }

    function isSleeping() {
        return sleeping;
    }

    return {
        markDirty: markDirty,
        shouldRender: shouldRender,
        isSleeping: isSleeping
    };
}

var api = {
    MOBILE_BRIDGE_PROTOCOL: MOBILE_BRIDGE_PROTOCOL,
    DEFAULT_PHONE_MAX_PIXELS: DEFAULT_PHONE_MAX_PIXELS,
    DEFAULT_TABLET_MAX_PIXELS: DEFAULT_TABLET_MAX_PIXELS,
    detectDeviceProfile: detectDeviceProfile,
    computeAdaptiveViewport: computeAdaptiveViewport,
    createMotionFilter: createMotionFilter,
    wrapSaveEnvelope: wrapSaveEnvelope,
    unwrapSaveEnvelope: unwrapSaveEnvelope,
    createMockMobileBridge: createMockMobileBridge,
    createMobileBridgeClient: createMobileBridgeClient,
    createAdaptiveFrameScheduler: createAdaptiveFrameScheduler
};

if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
}
var root = typeof globalThis !== "undefined" ? globalThis : (typeof GameGlobal !== "undefined" ? GameGlobal : null);
if (root) {
    root.NexusWebGL = Object.assign(root.NexusWebGL || {}, api);
}
})();
