"use strict";

const assert = require("node:assert/strict");
const mar = require("../platform/webgl/mobile_app_runtime.js");
const hostMod = require("../platform/webgl/minigame_host.js");

async function main() {
    // 1. Device profile detection
    const ipadProf = mar.detectDeviceProfile({
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
        maxTouchPoints: 5,
        width: 1024,
        height: 1366
    });
    assert.equal(ipadProf.platform, "ios");
    assert.equal(ipadProf.deviceClass, "tablet");
    assert.equal(ipadProf.isIpad, true);
    assert.equal(ipadProf.hasHaptics, false);
    assert.equal(ipadProf.supportsPen, true);

    const iphoneProf = mar.detectDeviceProfile({
        userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
        maxTouchPoints: 5,
        width: 393,
        height: 852
    });
    assert.equal(iphoneProf.platform, "ios");
    assert.equal(iphoneProf.deviceClass, "phone");
    assert.equal(iphoneProf.hasHaptics, true);

    // 2. Adaptive viewport across Phone, iPad Portrait/Landscape, Android Tablet
    const se = mar.computeAdaptiveViewport(375, 667, 2, { top: 20, bottom: 0 }, { deviceClass: "phone" });
    assert.equal(se.isWideStage, false);
    assert.equal(se.hudDesignW, 360);
    assert.equal(se.hudRect.left, 0);
    assert.ok(se.pixelWidth * se.pixelHeight <= mar.DEFAULT_PHONE_MAX_PIXELS);

    const pm = mar.computeAdaptiveViewport(440, 956, 3, { top: 59, bottom: 34 }, { deviceClass: "phone" });
    assert.equal(pm.isWideStage, false);
    assert.ok(pm.pixelWidth * pm.pixelHeight <= mar.DEFAULT_PHONE_MAX_PIXELS);
    assert.ok(pm.safeTopDesign > 0 && pm.safeBottomDesign > 0);

    const ipadPort = mar.computeAdaptiveViewport(820, 1180, 2, { top: 24, bottom: 20 }, { deviceClass: "tablet" });
    assert.equal(ipadPort.isWideStage, true);
    assert.equal(ipadPort.isLandscape, false);
    assert.ok(ipadPort.pixelWidth * ipadPort.pixelHeight <= mar.DEFAULT_TABLET_MAX_PIXELS);
    assert.ok(ipadPort.pixelWidth * ipadPort.pixelHeight > mar.DEFAULT_PHONE_MAX_PIXELS);
    assert.ok(Math.abs((ipadPort.hudRect.width / ipadPort.hudRect.height) - (360 / 640)) < 1e-6);
    const marginHit = ipadPort.clientToHud(10, 500);
    assert.equal(marginHit.insideHud, false);
    const centerHit = ipadPort.clientToHud(410, 590);
    assert.equal(centerHit.insideHud, true);
    const stageNorm = ipadPort.clientToStageNorm(820, 0);
    assert.ok(Math.abs(stageNorm[0] - 1) < 1e-6 && Math.abs(stageNorm[1] - 1) < 1e-6);

    const ipadLand = mar.computeAdaptiveViewport(1366, 1024, 2, { top: 24, bottom: 20 }, { deviceClass: "tablet" });
    assert.equal(ipadLand.isWideStage, true);
    assert.equal(ipadLand.isLandscape, true);
    assert.equal(ipadLand.hudDesignH, 600);
    assert.ok(ipadLand.hudRect.left > 200);
    assert.ok(ipadLand.cameraZoomScale > 1.0);

    const andTab = mar.computeAdaptiveViewport(1280, 800, 2, { top: 0, bottom: 0 }, { deviceClass: "tablet" });
    assert.equal(andTab.isWideStage, true);
    assert.equal(andTab.hudDesignH, 600);

    // 3. Motion filter: orientation alignment, clamping, auto-recenter, recenter, disable
    const mf = mar.createMotionFilter({ smoothing: 1.0, recenterRate: 0.0 });
    mf.update({ pitch: 0.0, roll: 0.0, screenOrientationDeg: 0 });
    const tilt0 = mf.update({ pitch: 0.1, roll: 0.2, screenOrientationDeg: 0 });
    assert.ok(tilt0.active);
    assert.ok(tilt0.parallaxYaw > 0 && tilt0.parallaxPitch > 0);
    const extreme = mf.update({ pitch: 2.0, roll: -2.0, screenOrientationDeg: 0 });
    assert.ok(Math.abs(extreme.parallaxYaw) <= 0.15 + 1e-9);
    assert.ok(Math.abs(extreme.hingeGravityX) <= 0.38 + 1e-9);
    mf.reset();
    mf.update({ pitch: 0.0, roll: 0.0, screenOrientationDeg: 90 });
    const rot90 = mf.update({ pitch: 0.0, roll: 0.2, screenOrientationDeg: 90 });
    assert.ok(rot90.parallaxPitch < 0 && Math.abs(rot90.parallaxYaw) < 1e-9);
    mf.reset();
    mf.update({ pitch: 0.0, roll: 0.0, screenOrientationDeg: 270 });
    const rot270 = mf.update({ pitch: 0.0, roll: 0.2, screenOrientationDeg: 270 });
    assert.ok(rot270.parallaxPitch > 0 && Math.abs(rot270.parallaxYaw) < 1e-9);

    // Gimbal-free gravity path crossing upright vertical (portrait & landscape 90)
    mf.reset();
    mf.update({ gx: 0.0, gy: -0.998, gz: -0.05, screenOrientationDeg: 0 });
    const upCross = mf.update({ gx: 0.04, gy: -0.998, gz: 0.05, screenOrientationDeg: 0 });
    assert.ok(Math.abs(upCross.parallaxPitch) < 0.08 && Math.abs(upCross.parallaxYaw) < 0.08,
        "portrait upright crossing must stay smooth without gimbal jump");
    mf.reset();
    mf.update({ gx: -0.998, gy: 0.0, gz: -0.05, screenOrientationDeg: 90 });
    const landCross = mf.update({ gx: -0.998, gy: 0.04, gz: 0.05, screenOrientationDeg: 90 });
    assert.ok(Math.abs(landCross.parallaxPitch) < 0.08 && Math.abs(landCross.parallaxYaw) < 0.08,
        "landscape 90 upright crossing must stay smooth without pole lock");

    // Auto-recenter gently drifts resting bias back toward zero (lying down / stand pose)
    const autoMf = mar.createMotionFilter({ smoothing: 0.5, recenterRate: 0.08 });
    autoMf.update({ pitch: 0.5, roll: 0.0, screenOrientationDeg: 0 });
    let lastAuto = null;
    for (let i = 0; i < 120; i += 1) {
        lastAuto = autoMf.update({ pitch: 1.0, roll: 0.0, screenOrientationDeg: 0 });
    }
    assert.ok(Math.abs(lastAuto.parallaxPitch) < 0.01);
    autoMf.recenter();
    autoMf.setEnabled(false);
    assert.equal(autoMf.update({ pitch: 1.5, roll: 1.5, screenOrientationDeg: 0 }).active, false);

    // 4. Bridge client + Mock bridge: IAP, restore, haptics (phone vs iPad), motion lifecycle, cloud envelope
    const sharedStorage = new Map();
    const storageBackend = {
        getItem: (k) => sharedStorage.get(k) || "",
        setItem: (k, v) => sharedStorage.set(k, String(v)),
        removeItem: (k) => sharedStorage.delete(k)
    };
    const mock = mar.createMockMobileBridge({
        unlocked: false,
        deviceClass: "phone",
        hasHaptics: true,
        hasMotion: true,
        productId: "com.ripetap.screwcraft.full_unlock",
        displayPrice: "$3.99",
        currencyCode: "USD",
        storageBackend
    });
    const client = mar.createMobileBridgeClient({ nativeBridge: mock });
    let entitlementEvents = 0;
    client.store.onEntitlementChange((u) => { if (u) entitlementEvents += 1; });

    const prod = await client.store.loadProduct("com.ripetap.screwcraft.full_unlock");
    assert.equal(prod.displayPrice, "$3.99");

    mock.setNextPurchaseOutcome("cancelled");
    const cancelRes = await client.store.purchase("com.ripetap.screwcraft.full_unlock");
    assert.equal(cancelRes.status, "cancelled");
    assert.equal(client.store.isUnlocked(), false);

    mock.setNextPurchaseOutcome("purchased");
    const buyRes = await client.store.purchase("com.ripetap.screwcraft.full_unlock");
    assert.equal(buyRes.status, "purchased");
    assert.equal(client.store.isUnlocked(), true);
    assert.equal(entitlementEvents, 1);

    const mock2 = mar.createMockMobileBridge({ unlocked: false, restoreAvailable: true, deviceClass: "tablet" });
    const client2 = mar.createMobileBridgeClient({ nativeBridge: mock2 });
    const restRes = await client2.store.restorePurchases();
    assert.equal(restRes.status, "restored");
    assert.equal(client2.store.isUnlocked(), true);

    // Haptics logged on phone, suppressed on iPad
    assert.equal(client.haptics.trigger("medium"), true);
    assert.deepEqual(mock.getHapticLog(), ["medium"]);
    assert.equal(client2.haptics.trigger("heavy"), false);
    assert.deepEqual(mock2.getHapticLog(), []);

    // Motion sampling starts when subscribed, pauses on lifecycle pause & disable
    let gotMotion = 0;
    const unsubMotion = client.motion.onAttitude(() => { gotMotion += 1; });
    assert.equal(mock.isMotionSampling(), true);
    mock.emitMotionSample({ pitch: 0.0, roll: 0.0, screenOrientationDeg: 0 });
    mock.emitMotionSample({ pitch: 0.1, roll: 0.1, screenOrientationDeg: 0 });
    assert.equal(gotMotion, 2);
    mock.emitLifecycle("pause");
    assert.equal(mock.isMotionSampling(), false);
    mock.emitLifecycle("resume");
    assert.equal(mock.isMotionSampling(), true);
    client.motion.setEnabled(false);
    assert.equal(mock.isMotionSampling(), false);
    unsubMotion();

    // Achievements, scores, photo save/share, cloud save envelope
    await client.gameServices.unlockAchievement("FIRST_CABINET");
    await client.gameServices.submitScore("TOTAL_CLEARS", 130);
    await client.media.savePhoto("base64png==");
    await client.media.sharePhoto("base64png==", "Rangefinder Camera");
    assert.deepEqual(mock.getUnlockedAchievements(), ["FIRST_CABINET"]);
    assert.equal(mock.getSubmittedScores()[0].score, 130);
    assert.equal(mock.getSavedPhotos().length, 2);

    const wrapped = mar.wrapSaveEnvelope("SCV1|test");
    await client.storage.cloudSave(wrapped);
    const loaded = await client.storage.cloudLoad();
    assert.deepEqual(mar.unwrapSaveEnvelope(loaded), { ok: true, error: "", payload: "SCV1|test" });
    assert.equal(mar.unwrapSaveEnvelope(wrapped + "tamper").ok, false);

    // 5. minigame_host mobile-app adapter routing
    const prevNative = globalThis.NexusMobileNative;
    try {
        globalThis.NexusMobileNative = mock;
        assert.equal(hostMod.detectPlatform(), "mobile-app");
        const adapter = hostMod.createHostAdapter("mobile-app", { nativeBridge: mock });
        adapter.writeStorage("sc_key", "sc_val");
        assert.equal(adapter.readStorage("sc_key"), "sc_val");
        adapter.vibrate(3);
        assert.equal(mock.getHapticLog().includes("heavy"), true);
    } finally {
        if (prevNative === undefined) delete globalThis.NexusMobileNative;
        else globalThis.NexusMobileNative = prevNative;
    }

    // 6. Adaptive frame scheduler: active -> idle sleep -> wake
    const sched = mar.createAdaptiveFrameScheduler({ idleTimeoutMs: 1000, activeIntervalMs: 16, startTs: 0 });
    assert.equal(sched.shouldRender(20, false), true);
    assert.equal(sched.shouldRender(1050, false), false);
    assert.equal(sched.isSleeping(), true);
    sched.markDirty(1100);
    assert.equal(sched.isSleeping(), false);
    assert.equal(sched.shouldRender(1100, false), true);

    console.log("PASS: mobile_app_runtime_checks");
}

main().catch((err) => {
    console.error("FAIL:", err);
    process.exit(1);
});
