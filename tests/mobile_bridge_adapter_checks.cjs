"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");

const { installNativeBridge } = require(path.resolve(__dirname, "../templates/mobile_app/shared/nexus_native_bridge.js"));
const mar = require(path.resolve(__dirname, "../platform/webgl/mobile_app_runtime.js"));

async function testIosTransport() {
    const sent = [];
    const env = {
        __NEXUS_IOS_BOOT__: {
            caps: {
                protocol: "NXMB1",
                platform: "ios",
                deviceClass: "tablet",
                hasHaptics: false,
                hasMotion: true,
                supportsPen: true,
                locale: "en",
                safeArea: { top: 24, bottom: 20, left: 0, right: 0 }
            },
            unlocked: false,
            kv: { save_k: "initial_v" }
        },
        webkit: {
            messageHandlers: {
                nexusMobile: {
                    postMessage(msg) {
                        sent.push(msg);
                        if (msg.op === "loadProduct") {
                            env.__nexusMobileResolve(msg.reqId, {
                                productId: msg.payload.productId,
                                displayPrice: "$2.99",
                                currencyCode: "USD",
                                title: "Full Atelier"
                            });
                        } else if (msg.op === "purchase") {
                            env.__nexusMobileResolve(msg.reqId, { status: "purchased", unlocked: true });
                        } else if (msg.op === "cloudLoad") {
                            env.__nexusMobileResolve(msg.reqId, "NXSV1|deadbeef|data");
                        }
                    }
                }
            }
        }
    };

    const raw = installNativeBridge(env);
    assert.ok(raw);
    assert.equal(raw.transport, "ios");
    assert.equal(raw.isMock, false);
    assert.equal(raw.storageGetSync("save_k"), "initial_v");
    raw.storageSetSync("save_k", "updated_v");
    assert.equal(raw.storageGetSync("save_k"), "updated_v");
    assert.equal(sent[0].op, "storageSet");
    assert.equal(raw.triggerHaptic("light"), false, "iPad must suppress haptics");

    const client = mar.createMobileBridgeClient({ nativeBridge: raw });
    assert.equal(client.isMock, false);
    let entVal = false;
    client.store.onEntitlementChange((u) => { entVal = u; });

    const prod = await client.store.loadProduct("com.ripetap.screwcraft.full_unlock");
    assert.equal(prod.displayPrice, "$2.99");

    const buy = await client.store.purchase("com.ripetap.screwcraft.full_unlock");
    assert.equal(buy.status, "purchased");
    assert.equal(client.store.isUnlocked(), true);
    assert.equal(entVal, true);

    const cloud = await client.storage.cloudLoad();
    assert.equal(cloud, "NXSV1|deadbeef|data");

    const samples = [];
    client.motion.onAttitude((s) => samples.push(s));
    env.__nexusMobileEmit("motion", { pitch: 0.0, roll: 0.0, screenOrientationDeg: 0 });
    env.__nexusMobileEmit("motion", { pitch: 0.1, roll: 0.2, screenOrientationDeg: 0 });
    assert.equal(samples.length, 2);
    assert.ok(samples[1].parallaxYaw > 0);
}

async function testAndroidTransport() {
    const kv = new Map([["a", "1"]]);
    const haptics = [];
    let motionOn = false;
    const env = {
        _NexusAndroidBridge: {
            getCapabilitiesJson: () => JSON.stringify({
                protocol: "NXMB1",
                platform: "android",
                deviceClass: "phone",
                hasHaptics: true,
                hasMotion: true,
                supportsPen: false,
                locale: "zh-CN",
                safeArea: { top: 32, bottom: 16, left: 0, right: 0 }
            }),
            storageGetSync: (k) => kv.get(k) || "",
            storageSetSync: (k, v) => { kv.set(k, v); return true; },
            storageRemoveSync: (k) => { kv.delete(k); },
            storageFlush: () => true,
            isUnlocked: () => false,
            triggerHaptic: (s) => { haptics.push(s); return true; },
            startMotion: () => { motionOn = true; return true; },
            stopMotion: () => { motionOn = false; return true; },
            callAsync(reqId, op, payloadJson) {
                const body = JSON.parse(payloadJson || "{}");
                if (op === "restorePurchases") {
                    env.__nexusMobileResolve(reqId, { status: "restored", unlocked: true });
                } else if (op === "unlockAchievement") {
                    assert.equal(body.logicalId, "FIRST_PURE_CLEAR");
                    env.__nexusMobileResolve(reqId, true);
                } else {
                    env.__nexusMobileReject(reqId, "unsupported:" + op);
                }
            }
        }
    };

    const raw = installNativeBridge(env);
    assert.ok(raw);
    assert.equal(raw.transport, "android");
    assert.equal(raw.storageGetSync("a"), "1");
    raw.storageSetSync("b", "2");
    assert.equal(raw.storageGetSync("b"), "2");
    raw.storageRemoveSync("a");
    assert.equal(raw.storageGetSync("a"), "");

    const client = mar.createMobileBridgeClient({ nativeBridge: raw });
    assert.equal(client.haptics.trigger("rigid"), true);
    assert.deepEqual(haptics, ["rigid"]);

    const restore = await client.store.restorePurchases();
    assert.equal(restore.status, "restored");
    assert.equal(client.store.isUnlocked(), true);

    assert.equal(await client.gameServices.unlockAchievement("FIRST_PURE_CLEAR"), true);

    let backFired = 0;
    client.lifecycle.onBackPressed(() => { backFired += 1; });
    env.__nexusMobileEmit("back", {});
    assert.equal(backFired, 1);

    const off = client.motion.onAttitude(() => {});
    assert.equal(motionOn, true);
    env.__nexusMobileEmit("pause", {});
    assert.equal(motionOn, false);
    env.__nexusMobileEmit("resume", {});
    assert.equal(motionOn, true);
    off();
    assert.equal(motionOn, false);
}

async function main() {
    await testIosTransport();
    await testAndroidTransport();
    assert.equal(installNativeBridge({}), null, "plain browser leaves NexusMobileNative unset");
    console.log("PASS: mobile_bridge_adapter_checks (iOS WKWebView + Android WebView + browser fallback)");
}

main().catch((err) => {
    console.error("FAIL:", err);
    process.exit(1);
});
