"use strict";

const assert = require("node:assert/strict");
const r3d = require("../platform/webgl/renderer3d.js");
const audioMod = require("../platform/webgl/audio.js");
const hostMod = require("../platform/webgl/minigame_host.js");
const wasmMod = require("../platform/webgl/wasm.js");

function makeNx3dPacket({ withMesh = true, meshId = 0, vfmt = 0, boneCount = 0, keyLight = null, textures = [], texSlot = 0, opaqueCount = 1, transCount = 1, custom = [0.5] } = {}) {
    const headerBytes = r3d.NX3D_BASE_HEADER_BYTES + custom.length * 4;
    const meshParts = [];
    if (withMesh) {
        const vc = 3;
        const ic = 3;
        const stride = vfmt === 2 ? 24 : (vfmt === 1 ? 20 : 16);
        const mb = new Uint8Array(20 + vc * stride + ic * 2 + 2);
        const mv = new DataView(mb.buffer);
        mv.setUint32(0, meshId, true);
        mv.setUint32(4, vfmt, true);
        mv.setUint32(8, vc, true);
        mv.setUint32(12, ic, true);
        mv.setFloat32(16, 2048.0, true);
        const ioff = 20 + vc * stride;
        mv.setUint16(ioff, 0, true);
        mv.setUint16(ioff + 2, 1, true);
        mv.setUint16(ioff + 4, 2, true);
        meshParts.push(mb);
    }
    const meshBytesTotal = withMesh ? 4 + meshParts.reduce((s, b) => s + b.byteLength, 0) : 0;
    const boneBytesTotal = boneCount > 0 ? 4 + boneCount * 48 : 0;
    const keyLightBytesTotal = keyLight ? 32 : 0;
    const texBytesTotal = textures.length > 0
        ? 4 + textures.reduce((s, t) => s + 16 + t.width * t.height * 4, 0)
        : 0;
    const total = headerBytes + meshBytesTotal + boneBytesTotal + keyLightBytesTotal + texBytesTotal + (opaqueCount + transCount) * r3d.NX3D_INSTANCE_BYTES;
    const out = new Uint8Array(total);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, r3d.NX3D_MAGIC, true);
    dv.setUint16(4, 1, true);
    dv.setUint16(6, headerBytes, true);
    dv.setUint32(8, (withMesh ? 1 : 0) | 2 | 4 | 8 | (boneCount > 0 ? 16 : 0) | (keyLight ? r3d.NX3D_FLAG_KEY_LIGHT : 0) | (textures.length > 0 ? r3d.NX3D_FLAG_TEXTURES : 0), true);
    dv.setUint32(12, opaqueCount, true);
    dv.setUint32(16, transCount, true);
    dv.setFloat32(20, 1.0, true);
    dv.setFloat32(40, 1.0, true);
    dv.setFloat32(60, 1.0, true);
    dv.setFloat32(80, 1.0, true);
    dv.setFloat32(96, 3.5, true);
    dv.setFloat32(100, 0.25, true);
    dv.setUint16(136, custom.length, true);
    dv.setFloat32(140, 0.9, true);
    out[132] = 16; out[133] = 24; out[134] = 48; out[135] = 255;
    for (let i = 0; i < custom.length; i += 1) {
        dv.setFloat32(144 + i * 4, custom[i], true);
    }
    let off = headerBytes;
    if (withMesh) {
        dv.setUint32(off, meshParts.length, true);
        off += 4;
        for (const mp of meshParts) {
            out.set(mp, off);
            off += mp.byteLength;
        }
    }
    if (boneCount > 0) {
        dv.setUint32(off, boneCount, true);
        off += 4;
        for (let bi = 0; bi < boneCount; bi += 1) {
            dv.setFloat32(off + bi * 48 + 0, 1.0, true);
            dv.setFloat32(off + bi * 48 + 20, 1.0, true);
            dv.setFloat32(off + bi * 48 + 40, 1.0, true);
        }
        off += boneCount * 48;
    }
    if (keyLight) {
        dv.setFloat32(off + 0, keyLight.dir[0], true);
        dv.setFloat32(off + 4, keyLight.dir[1], true);
        dv.setFloat32(off + 8, keyLight.dir[2], true);
        dv.setFloat32(off + 12, keyLight.intensity, true);
        dv.setFloat32(off + 16, keyLight.col[0], true);
        dv.setFloat32(off + 20, keyLight.col[1], true);
        dv.setFloat32(off + 24, keyLight.col[2], true);
        dv.setFloat32(off + 28, 0.0, true);
        off += 32;
    }
    if (textures.length > 0) {
        dv.setUint32(off, textures.length, true);
        off += 4;
        for (const t of textures) {
            dv.setUint32(off + 0, t.slot, true);
            dv.setUint32(off + 4, t.width, true);
            dv.setUint32(off + 8, t.height, true);
            dv.setUint32(off + 12, t.flags || 0, true);
            off += 16;
            const px = t.rgba || new Uint8Array(t.width * t.height * 4);
            out.set(px, off);
            off += t.width * t.height * 4;
        }
    }
    for (let i = 0; i < opaqueCount + transCount; i += 1) {
        const extraFlags = (i < opaqueCount && texSlot > 0) ? ((texSlot & 7) << 6) : 0;
        dv.setUint32(off, (meshId & 0xfff) | ((i >= opaqueCount ? 4 : 0) << 12) | (extraFlags << 20), true);
        dv.setFloat32(off + 32, 1.0, true);
        dv.setFloat32(off + 36, 1.0, true);
        dv.setFloat32(off + 40, 1.0, true);
        dv.setFloat32(off + 28, 1.0, true);
        out[off + 44] = 255; out[off + 45] = 200; out[off + 46] = 100; out[off + 47] = 255;
        off += r3d.NX3D_INSTANCE_BYTES;
    }
    return out;
}

function makeNxh1Pack(archId = 7) {
    const out = new Uint8Array(8 + 12 + 3 * 20 + 3 * 2 + 2);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, r3d.NXH1_MAGIC, true);
    dv.setUint32(4, 1, true);
    dv.setUint32(8, archId, true);
    dv.setUint32(12, 3, true);
    dv.setUint32(16, 3, true);
    dv.setUint16(20 + 60, 0, true);
    dv.setUint16(20 + 62, 1, true);
    dv.setUint16(20 + 64, 2, true);
    return out;
}

function makeMockGl() {
    const stats = { draws: 0, drawsIndexed: 0, buffersCreated: 0, buffersDeleted: 0, programsCreated: 0 };
    const gl = new Proxy({
        VERTEX_SHADER: 1,
        FRAGMENT_SHADER: 2,
        COMPILE_STATUS: 3,
        LINK_STATUS: 4,
        TEXTURE_2D: 5,
        RGBA: 6,
        UNSIGNED_BYTE: 7,
        UNSIGNED_SHORT: 8,
        SHORT: 9,
        FLOAT: 10,
        TRIANGLES: 11,
        ARRAY_BUFFER: 12,
        ELEMENT_ARRAY_BUFFER: 13,
        FRAMEBUFFER: 14,
        RENDERBUFFER: 15,
        TEXTURE0: 100,
        createShader: () => ({}),
        createProgram: () => { stats.programsCreated += 1; return {}; },
        getShaderParameter: () => true,
        getProgramParameter: () => true,
        getUniformLocation: (_p, name) => ({ name }),
        createBuffer: () => { stats.buffersCreated += 1; return {}; },
        deleteBuffer: () => { stats.buffersDeleted += 1; },
        createTexture: () => ({}),
        createFramebuffer: () => ({}),
        createRenderbuffer: () => ({}),
        drawArrays: () => { stats.draws += 1; },
        drawElements: () => { stats.drawsIndexed += 1; },
        isContextLost: () => false,
    }, {
        get(target, prop) {
            return prop in target ? target[prop] : () => {};
        },
    });
    return { gl, stats };
}

function testRenderer3d() {
    const pkt = makeNx3dPacket({ withMesh: true, meshId: 0, vfmt: 1, opaqueCount: 2, transCount: 1, custom: [0.8] });
    const parsed = r3d.parseNx3dFrame(pkt);
    assert.equal(r3d.NX3D_FLAG_KEY_LIGHT, 32);
    assert.equal(r3d.NX3D_FLAG_TEXTURES, 64);
    assert.equal(parsed.protocol, "NX3D");
    assert.equal(parsed.version, 1);
    assert.equal(parsed.opaqueCount, 2);
    assert.equal(parsed.transCount, 1);
    assert.equal(parsed.meshes.length, 1);
    assert.equal(parsed.meshes[0].vfmt, 1);
    assert.equal(parsed.hasKeyLight, false, "legacy frame without key light stays compatible");
    assert.ok(Math.abs(parsed.customFloats[0] - 0.8) < 1e-4);

    const klPkt = makeNx3dPacket({
        withMesh: true,
        meshId: 0,
        vfmt: 0,
        keyLight: { dir: [0.0, 0.6, 0.8], col: [1.0, 0.8, 0.6], intensity: 1.5 },
        opaqueCount: 1,
        transCount: 0,
    });
    const klParsed = r3d.parseNx3dFrame(klPkt);
    assert.equal(klParsed.hasKeyLight, true);
    assert.ok(Math.abs(klParsed.keyLightDir[1] - 0.6) < 1e-4);
    assert.ok(Math.abs(klParsed.keyLightCol[1] - 0.8) < 1e-4);
    assert.ok(Math.abs(klParsed.keyLightCol[3] - 1.5) < 1e-4);
    const truncKl = klPkt.subarray(0, r3d.NX3D_BASE_HEADER_BYTES + 4 + (4 + 20 + 3 * 16 + 8) + 8);
    assert.throws(() => r3d.parseNx3dFrame(truncKl), /truncated key light/);

    assert.equal(r3d.NXS3_MAGIC, undefined, "legacy NXS3_MAGIC must be removed");
    assert.equal(r3d.parseNxs3Frame, undefined, "legacy parseNxs3Frame must be removed");

    assert.throws(() => r3d.parseNx3dFrame(pkt.subarray(0, 40)), /shorter than base header/);
    const badMagic = pkt.slice(); badMagic[0] = 0x00;
    assert.throws(() => r3d.parseNx3dFrame(badMagic), /invalid magic/);

    const nxh1 = makeNxh1Pack(7);
    const pack = r3d.parseNxh1Pack(nxh1);
    assert.equal(pack.meshCount, 1);
    assert.equal(pack.meshes[0].archId, 7);

    const { gl, stats } = makeMockGl();
    const canvas = { width: 0, height: 0, getContext: () => gl };
    let hookCalls = 0;
    const renderer = new r3d.NexusRenderer3D(canvas, {
        extraUniforms: () => { hookCalls += 1; },
    });
    const legacyNxs3 = new Uint8Array(144);
    new DataView(legacyNxs3.buffer).setUint32(0, 0x3353584e, true);
    assert.throws(() => renderer.draw(legacyNxs3), /unknown frame magic/);
    renderer.resize(360, 779, 2);
    assert.ok(canvas.width > 0 && canvas.height > 0);
    renderer.loadHeroMeshPack(nxh1);
    renderer.setTextureSlot(1, { width: 16, height: 16 });
    renderer.setOverlay({ width: 360, height: 779 });
    renderer.setPerfBudget({ resolutionScale: 0.75, shadowInterval: 2, shadowsEnabled: true });
    assert.equal(renderer.draw(pkt), true);
    assert.ok(stats.draws >= 2, "backdrop + overlay drawn");
    assert.ok(stats.drawsIndexed >= 3, "shadow + opaque + transparent drawn");
    assert.ok(hookCalls >= 2, "extraUniforms invoked for backdrop and object passes");
    assert.ok(renderer._meshSlots[7] && renderer._meshSlots[7].isHero, "hero mesh slot preserved");

    // Re-upload inline mesh for arch 0 — hero slot 7 must remain untouched
    const pkt2 = makeNx3dPacket({ withMesh: true, meshId: 0, vfmt: 0, opaqueCount: 1, transCount: 0 });
    renderer.draw(pkt2);
    assert.ok(renderer._meshSlots[7] && renderer._meshSlots[7].isHero, "hero slot survived inline refresh");

    const uploads = [];
    const gl2 = new Proxy({
        VERTEX_SHADER: 1,
        FRAGMENT_SHADER: 2,
        COMPILE_STATUS: 3,
        LINK_STATUS: 4,
        TEXTURE_2D: 5,
        RGBA: 6,
        UNSIGNED_BYTE: 7,
        UNSIGNED_SHORT: 8,
        SHORT: 9,
        FLOAT: 10,
        TRIANGLES: 11,
        ARRAY_BUFFER: 12,
        ELEMENT_ARRAY_BUFFER: 13,
        FRAMEBUFFER: 14,
        RENDERBUFFER: 15,
        TEXTURE0: 100,
        createShader: () => ({}),
        createProgram: () => ({}),
        getShaderParameter: () => true,
        getProgramParameter: () => true,
        getUniformLocation: (_p, name) => ({ name }),
        createBuffer: () => ({}),
        deleteBuffer: () => {},
        createTexture: () => ({}),
        createFramebuffer: () => ({}),
        createRenderbuffer: () => ({}),
        uniform3f: (loc, x, y, z) => { if (loc && loc.name) uploads.push([loc.name, x, y, z]); },
        uniform4f: (loc, x, y, z, w) => { if (loc && loc.name) uploads.push([loc.name, x, y, z, w]); },
        isContextLost: () => false,
    }, {
        get(target, prop) {
            return prop in target ? target[prop] : () => {};
        },
    });
    const klRenderer = new r3d.NexusRenderer3D({ width: 0, height: 0, getContext: () => gl2 });
    klRenderer.resize(320, 240, 1);
    assert.equal(klRenderer.draw(klPkt), true);
    assert.ok(uploads.some((u) => u[0] === "u_keyDir" && Math.abs(u[2] - 0.6) < 1e-4), "u_keyDir uploaded");
    assert.ok(uploads.some((u) => u[0] === "u_keyCol" && Math.abs(u[2] - 0.8) < 1e-4 && Math.abs(u[4] - 1.5) < 1e-4), "u_keyCol uploaded");
    klRenderer.dispose();

    // Inline textures: parse bounds, POT mipmap/repeat, NPOT clamp fallback, and baseTex uniform upload
    const texPktPot = makeNx3dPacket({
        withMesh: true,
        meshId: 0,
        vfmt: 1,
        textures: [{ slot: 1, width: 16, height: 16, flags: 1 | 2 | 4 | 8 }],
        texSlot: 1,
        opaqueCount: 1,
        transCount: 0,
    });
    const parsedTex = r3d.parseNx3dFrame(texPktPot);
    assert.equal(parsedTex.textures.length, 1);
    assert.equal(parsedTex.textures[0].slot, 1);
    assert.equal(parsedTex.textures[0].width, 16);
    assert.equal(parsedTex.textures[0].rgba.byteLength, 16 * 16 * 4);
    assert.throws(() => r3d.parseNx3dFrame(texPktPot.subarray(0, r3d.NX3D_BASE_HEADER_BYTES + 4 + (4 + 20 + 3 * 20 + 8) + 2)), /truncated texture count/);
    assert.throws(() => r3d.parseNx3dFrame(texPktPot.subarray(0, texPktPot.byteLength - 80)), /truncated texture pixels/);
    assert.throws(() => r3d.parseNx3dFrame(makeNx3dPacket({ withMesh: false, textures: [{ slot: 0, width: 4, height: 4, flags: 1 }], opaqueCount: 0, transCount: 0 })), /texture slot out of range/);
    assert.throws(() => r3d.parseNx3dFrame(makeNx3dPacket({ withMesh: false, textures: [{ slot: 8, width: 4, height: 4, flags: 1 }], opaqueCount: 0, transCount: 0 })), /texture slot out of range/);

    function runTexDraw(packet) {
        const state = { mipmaps: 0, params: [], u1i: [], u1f: [] };
        const tgl = new Proxy({
            VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4,
            TEXTURE_2D: 5, RGBA: 6, UNSIGNED_BYTE: 7, UNSIGNED_SHORT: 8, SHORT: 9, FLOAT: 10,
            TRIANGLES: 11, ARRAY_BUFFER: 12, ELEMENT_ARRAY_BUFFER: 13, FRAMEBUFFER: 14, RENDERBUFFER: 15,
            TEXTURE0: 100, TEXTURE_MIN_FILTER: 201, TEXTURE_MAG_FILTER: 202, TEXTURE_WRAP_S: 203, TEXTURE_WRAP_T: 204,
            NEAREST: 301, LINEAR: 302, LINEAR_MIPMAP_LINEAR: 303, REPEAT: 401, CLAMP_TO_EDGE: 402,
            createShader: () => ({}), createProgram: () => ({}), getShaderParameter: () => true, getProgramParameter: () => true,
            getUniformLocation: (_p, name) => ({ name }), createBuffer: () => ({}), deleteBuffer: () => {},
            createTexture: () => ({}), createFramebuffer: () => ({}), createRenderbuffer: () => ({}),
            generateMipmap: () => { state.mipmaps += 1; },
            texParameteri: (_t, pname, param) => { state.params.push([pname, param]); },
            uniform1i: (loc, v) => { if (loc && loc.name) state.u1i.push([loc.name, v]); },
            uniform1f: (loc, v) => { if (loc && loc.name) state.u1f.push([loc.name, v]); },
            isContextLost: () => false,
        }, { get: (target, prop) => (prop in target ? target[prop] : () => {}) });
        const tr = new r3d.NexusRenderer3D({ width: 0, height: 0, getContext: () => tgl });
        tr.resize(320, 240, 1);
        assert.equal(tr.draw(packet), true);
        tr.dispose();
        return state;
    }

    const potState = runTexDraw(texPktPot);
    assert.equal(potState.mipmaps, 1, "POT texture generates mipmaps");
    assert.ok(potState.params.some((p) => p[0] === 201 && p[1] === 303), "POT uses LINEAR_MIPMAP_LINEAR");
    assert.ok(potState.params.some((p) => p[0] === 203 && p[1] === 401), "POT uses REPEAT wrap");
    assert.ok(potState.u1i.some((u) => u[0] === "u_baseTex" && u[1] === 1), "u_baseTex bound to slot 1");
    assert.ok(potState.u1f.some((u) => u[0] === "u_hasBaseTex" && u[1] === 1.0), "u_hasBaseTex set to 1.0");

    const npotState = runTexDraw(makeNx3dPacket({
        withMesh: true,
        meshId: 0,
        vfmt: 1,
        textures: [{ slot: 1, width: 10, height: 6, flags: 1 | 2 | 4 | 8 }],
        texSlot: 1,
        opaqueCount: 1,
        transCount: 0,
    }));
    assert.equal(npotState.mipmaps, 0, "NPOT texture skips generateMipmap");
    assert.ok(npotState.params.some((p) => p[0] === 201 && p[1] === 302), "NPOT falls back to LINEAR");
    assert.ok(npotState.params.some((p) => p[0] === 203 && p[1] === 402), "NPOT falls back to CLAMP_TO_EDGE");

    // draw({ frame }) unwrap, context-loss auto-recovery for inline + hero meshes & textures, and mountWebGL3DApp
    assert.equal(renderer.draw({ frame: new Uint8Array(0) }), false, "draw({ frame: empty }) returns false");
    const wrappedRes = renderer.draw({ frame: pkt2 });
    assert.equal(wrappedRes, true, "draw({ frame: pkt }) unwraps wasm session result");

    const restoreBytes = makeNx3dPacket({
        withMesh: true,
        meshId: 0,
        vfmt: 1,
        textures: [{ slot: 2, width: 4, height: 4, flags: 1 | 4, rgba: new Uint8Array(64).fill(180) }],
        texSlot: 2,
        opaqueCount: 1,
        transCount: 0,
    });
    const uploadedBuffers = [];
    const uploadedTextures = [];
    const glR = new Proxy({
        VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4,
        TEXTURE_2D: 5, RGBA: 6, UNSIGNED_BYTE: 7, UNSIGNED_SHORT: 8, SHORT: 9, FLOAT: 10,
        TRIANGLES: 11, ARRAY_BUFFER: 12, ELEMENT_ARRAY_BUFFER: 13, FRAMEBUFFER: 14, RENDERBUFFER: 15,
        TEXTURE0: 100,
        createShader: () => ({}), createProgram: () => ({}), getShaderParameter: () => true, getProgramParameter: () => true,
        getUniformLocation: (_p, name) => ({ name }),
        createBuffer: () => ({}), deleteBuffer: () => {},
        bufferData: (_target, data) => { if (data && data.byteLength) uploadedBuffers.push(data.byteLength); },
        texImage2D: (_t, _l, _i, w, h, _b, _f, _ty, data) => {
            if (data && data.byteLength) uploadedTextures.push([w, h, data[0]]);
        },
        createTexture: () => ({}), createFramebuffer: () => ({}), createRenderbuffer: () => ({}),
        isContextLost: () => false,
    }, { get: (target, prop) => (prop in target ? target[prop] : () => {}) });
    const rCanvas = { width: 0, height: 0, getContext: () => glR };
    const rInst = new r3d.NexusRenderer3D(rCanvas);
    rInst.resize(320, 240, 1);
    rInst.loadHeroMeshPack(makeNxh1Pack(7));
    rInst.draw(restoreBytes);
    // Zero out original packet buffer to verify renderer owns independent mesh & texture copies
    restoreBytes.fill(0);
    uploadedBuffers.length = 0;
    uploadedTextures.length = 0;
    rInst.handleContextLost();
    rInst.handleContextRestored();
    assert.ok(rInst._meshSlots[0] && rInst._meshSlots[0].vbo, "inline mesh slot auto-restored");
    assert.ok(rInst._meshSlots[7] && rInst._meshSlots[7].isHero && rInst._meshSlots[7].vbo, "hero mesh slot auto-restored");
    assert.ok(uploadedBuffers.length >= 4, "both inline and hero mesh VBO/IBO re-uploaded on restore");
    rInst._syncTextureSlots(glR);
    assert.ok(uploadedTextures.some((t) => t[0] === 4 && t[1] === 4 && t[2] === 180), "copied inline texture survives packet mutation");
    rInst.dispose();

    // mountWebGL3DApp lifecycle
    const listeners = {};
    const rafQueue = [];
    let rafSeq = 1;
    let fakeNow = 0;
    const hostSeen = [];
    let initCalls = 0;
    let stepCalls = 0;
    let loadCalls = 0;
    let destroyedSession = false;
    const mCanvas = {
        width: 320,
        height: 240,
        getContext: () => glR,
        addEventListener: (ev, fn) => { listeners[ev] = fn; },
        removeEventListener: (ev, fn) => { if (listeners[ev] === fn) delete listeners[ev]; },
    };
    const mockSession = {
        init: () => {
            initCalls += 1;
            return { frame: makeNx3dPacket({ withMesh: true, meshId: 0, vfmt: 1, opaqueCount: 1, transCount: 0 }), host: { tick: 0 } };
        },
        step: () => {
            stepCalls += 1;
            return { frame: makeNx3dPacket({ withMesh: false, meshId: 0, vfmt: 1, opaqueCount: 1, transCount: 0 }), host: { tick: stepCalls } };
        },
        loadSave: () => {
            loadCalls += 1;
            return { frame: makeNx3dPacket({ withMesh: true, meshId: 0, vfmt: 1, opaqueCount: 1, transCount: 0 }), host: { loaded: true } };
        },
        destroy: () => { destroyedSession = true; },
    };
    const app = r3d.mountWebGL3DApp(mCanvas, mockSession, {
        onHost: (h) => hostSeen.push(h),
        requestFrame: (fn) => { const id = rafSeq++; rafQueue.push({ id, fn }); return id; },
        cancelFrame: (id) => {
            const idx = rafQueue.findIndex((item) => item.id === id);
            if (idx >= 0) rafQueue.splice(idx, 1);
        },
        now: () => fakeNow,
        destroySessionOnDispose: true,
    });
    assert.equal(initCalls, 1, "mountWebGL3DApp autoInit called session.init");
    assert.equal(hostSeen[0].tick, 0, "onHost received init host JSON");
    assert.equal(typeof listeners.webglcontextlost, "function");
    assert.equal(typeof listeners.webglcontextrestored, "function");
    app.step(0, 0, 0, 0, 16667);
    assert.equal(stepCalls, 1);
    app.loadSave("reset");
    assert.equal(loadCalls, 1);
    assert.equal(hostSeen[hostSeen.length - 1].loaded, true);

    uploadedBuffers.length = 0;
    let prevented = false;
    listeners.webglcontextlost({ preventDefault: () => { prevented = true; } });
    assert.equal(prevented, true);
    assert.equal(app.renderer.isContextLost(), true);
    listeners.webglcontextrestored();
    assert.equal(app.renderer.isContextLost(), false);
    assert.ok(uploadedBuffers.length >= 2, "context restore re-uploaded meshes and redrew");

    assert.equal(app.start(), true);
    assert.equal(app.isRunning(), true);
    fakeNow = 16;
    const nextTick = rafQueue.shift();
    nextTick.fn();
    assert.equal(stepCalls, 2, "rAF loop drove session.step");
    app.stop();
    assert.equal(app.isRunning(), false);
    app.dispose();
    assert.equal(destroyedSession, true);
    assert.equal(listeners.webglcontextlost, undefined, "dispose removed webglcontextlost listener");
    assert.equal(listeners.webglcontextrestored, undefined, "dispose removed webglcontextrestored listener");

    renderer.handleContextLost();
    assert.equal(renderer.draw(pkt2), false);
    renderer.handleContextRestored();
    assert.equal(renderer.isContextLost(), false);
    renderer.dispose();
}

function testAudioBank() {
    let plays = 0;
    let interruptBegin = null;
    let interruptEnd = null;
    const mockDy = {
        getAudioContext: () => null,
        onAudioInterruptionBegin(fn) { interruptBegin = fn; },
        onAudioInterruptionEnd(fn) { interruptEnd = fn; },
        offAudioInterruptionBegin() {},
        offAudioInterruptionEnd() {},
        createInnerAudioContext() {
            return {
                paused: true,
                volume: 1,
                play() { this.paused = false; plays += 1; return Promise.resolve(); },
                pause() { this.paused = true; },
                stop() { this.paused = true; },
                seek() {},
                onEnded() {},
                destroy() {},
            };
        },
    };
    const bank = audioMod.createAudioBank({
        sfxMap: { 1: "assets/audio/click.mp3" },
        bgmSrc: "assets/audio/bgm.mp3",
        hostApi: mockDy,
    });
    assert.equal(bank.play(1), false, "locked bank ignores playback");
    bank.unlock();
    assert.ok(plays >= 1, "BGM started on unlock");
    assert.equal(bank.play(1), true, "unlocked bank plays SFX");
    interruptBegin();
    assert.equal(bank.play(1), false, "interrupted bank suppresses SFX");
    interruptEnd();
    assert.equal(bank.play(1), true, "resumed bank plays SFX");
    bank.setMuted(true);
    assert.equal(bank.play(1), false, "muted bank suppresses SFX");
    bank.dispose();
}

async function testMinigameHostRecommendBoundary() {
    const fakeWx = {
        createCanvas: () => ({}),
        createPageManager: () => ({
            load: () => Promise.resolve(),
            show: () => Promise.resolve({ isRecommended: true }),
            destroy: () => {},
        }),
    };
    const unconfigured = hostMod.createHostAdapter("wechat", { api: fakeWx, autoUpdate: false });
    assert.equal(unconfigured.RECOMMEND_OPENLINK, "");
    assert.equal(unconfigured.canRecommend(), false, "unconfigured openlink must disable recommend");
    let status = "";
    await unconfigured.showRecommend((res) => { status = res.status; });
    assert.equal(status, "unconfigured");

    const configured = hostMod.createHostAdapter("wechat", {
        api: fakeWx,
        autoUpdate: false,
        recommendOpenlink: "custom-openlink-token",
    });
    assert.equal(configured.canRecommend(), true);
    let okStatus = "";
    await configured.showRecommend((res) => { okStatus = res.status; });
    assert.equal(okStatus, "shown");
}

async function testWasmRaisedStateBudget() {
    assert.equal(wasmMod.MAX_STATE_BYTES, 524288);
    assert.equal(wasmMod.MAX_HOST_BYTES, 131072);

    const BIG_STATE = 256 * 1024;
    const state = new Uint8Array(BIG_STATE);
    const frame = new Uint8Array(0);
    const host = wasmMod.utf8Encode('{"ok":true}');
    const env = new Uint8Array(16 + BIG_STATE + host.byteLength);
    const edv = new DataView(env.buffer);
    edv.setUint32(0, wasmMod.ENVELOPE_MAGIC, true);
    edv.setUint32(4, BIG_STATE, true);
    edv.setUint32(8, frame.byteLength, true);
    edv.setUint32(12, host.byteLength, true);
    env.set(state, 16);
    env.set(host, 16 + BIG_STATE);
    const parsed = wasmMod.parseEnvelope(env);
    assert.equal(parsed.state.byteLength, BIG_STATE);
    assert.throws(() => wasmMod.parseEnvelope(env, { maxStateBytes: 131072 }), /越界/);
}

async function testAdManagerResilience() {
    // 1. DevTools simulator falls back to mock ads unless allowDevToolsLiveAds is explicitly enabled.
    let devRewardCreates = 0;
    let devInterCreates = 0;
    let devBannerCreates = 0;
    let devMockCalls = 0;
    const devWx = {
        createCanvas: () => ({}),
        getDeviceInfo: () => ({ platform: "devtools", system: "macOS" }),
        createRewardedVideoAd: () => {
            devRewardCreates += 1;
            return {
                onClose() {},
                offClose() {},
                onError() {},
                offError() {},
                load: () => Promise.resolve(),
                show: () => Promise.resolve(),
            };
        },
        createInterstitialAd: () => {
            devInterCreates += 1;
            return {
                onError() {},
                offError() {},
                show: () => Promise.resolve(),
            };
        },
        createBannerAd: () => {
            devBannerCreates += 1;
            return {
                onError() {},
                show: () => Promise.resolve(),
                hide() {},
                destroy() {},
            };
        },
    };
    const devHost = hostMod.createHostAdapter("wechat", { api: devWx, autoUpdate: false });
    const devAds = devHost.createAdManager({
        enableAds: true,
        preApprovalMode: "mock",
        rewardAdUnitId: "adunit-r",
        interstitialAdUnitId: "adunit-i",
        bannerAdUnitId: "adunit-b",
        interstitialMinRuns: 1,
        onMockAdRequest: (_slot, done) => {
            devMockCalls += 1;
            done(true);
        },
    });
    let devResult = null;
    assert.equal(devAds.showRewarded("hint", (r) => { devResult = r; }), true);
    assert.equal(devMockCalls, 1, "DevTools routes rewarded ad to mock handler");
    assert.equal(devResult.mode, "mock");
    assert.equal(devAds.maybeShowInterstitial(5, 100000), false, "DevTools skips live interstitial");
    assert.equal(devAds.setBannerVisible(true), false, "DevTools skips live banner");
    assert.equal(devRewardCreates, 0);
    assert.equal(devInterCreates, 0);
    assert.equal(devBannerCreates, 0);

    const optInAds = devHost.createAdManager({
        enableAds: true,
        allowDevToolsLiveAds: true,
        rewardAdUnitId: "adunit-r",
        interstitialAdUnitId: "adunit-i",
        bannerAdUnitId: "adunit-b",
        interstitialMinRuns: 1,
    });
    assert.equal(optInAds.maybeShowInterstitial(5, 100000), true, "allowDevToolsLiveAds opts into live interstitial");
    assert.equal(devInterCreates, 1);
    optInAds.destroy();
    devAds.destroy();

    // 2. Real device: interstitial binds onError, rewarded keeps persistent onError across close,
    //    and an onError settlement before show() rejection skips redundant load().
    let closeCb = null;
    let rewardErrCb = null;
    let rewardErrCount = 0;
    let rewardLoadCount = 0;
    let interErrCb = null;
    let rejectNextShow = false;
    const realWx = {
        createCanvas: () => ({}),
        getDeviceInfo: () => ({ platform: "ios", system: "iOS 18.0" }),
        createRewardedVideoAd: () => ({
            onClose(cb) { closeCb = cb; },
            offClose(cb) { if (closeCb === cb) closeCb = null; },
            onError(cb) { rewardErrCount += 1; rewardErrCb = cb; },
            offError(cb) { if (rewardErrCb === cb) rewardErrCb = null; },
            load: () => { rewardLoadCount += 1; return Promise.resolve(); },
            show: () => rejectNextShow
                ? new Promise((_resolve, reject) => {
                    rewardErrCb({ errMsg: "operateWXDataForAd:fail system apperror" });
                    reject({ errMsg: "show failed after onError" });
                })
                : Promise.resolve(),
        }),
        createInterstitialAd: () => ({
            onError(cb) { interErrCb = cb; },
            offError(cb) { if (interErrCb === cb) interErrCb = null; },
            show: () => Promise.resolve(),
        }),
    };
    const realHost = hostMod.createHostAdapter("wechat", { api: realWx, autoUpdate: false });
    const realAds = realHost.createAdManager({
        enableAds: true,
        rewardAdUnitId: "adunit-real-r",
        interstitialAdUnitId: "adunit-real-i",
        interstitialMinRuns: 1,
    });
    assert.equal(realAds.maybeShowInterstitial(3, 100000), true);
    assert.equal(typeof interErrCb, "function", "interstitial attaches onError handler on creation");
    assert.doesNotThrow(() => interErrCb({ errMsg: "interstitial error" }));

    const outcomes = [];
    realAds.showRewarded("slot1", (r) => outcomes.push(r));
    closeCb({ isEnded: true });
    assert.equal(outcomes[0].status, "rewarded");
    assert.equal(typeof rewardErrCb, "function", "rewarded ad keeps persistent onError after close");
    assert.equal(rewardErrCount, 1, "rewarded ad binds onError once per singleton");
    assert.doesNotThrow(() => rewardErrCb({ errMsg: "idle prefetch error" }));

    rejectNextShow = true;
    realAds.showRewarded("slot2", (r) => outcomes.push(r));
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(outcomes[1].status, "failed");
    assert.equal(rewardLoadCount, 0, "does not trigger redundant load() after onError already settled");
    realAds.destroy();
    assert.equal(rewardErrCb, null, "destroy detaches persistent rewarded onError");
    assert.equal(interErrCb, null, "destroy detaches interstitial onError");
}

async function main() {
    testRenderer3d();
    const r3 = require("../platform/webgl/renderer3d.js");
    const matte = r3.evaluateDefaultMaterialSample({ color: [0.52, 0.24, 0.18], matKind: 0, ndl: 0.85, ndv: 0.9, ndh: 0.98 });
    const gloss = r3.evaluateDefaultMaterialSample({ color: [0.52, 0.24, 0.18], matKind: 2, ndl: 0.85, ndv: 0.9, ndh: 0.98 });
    assert.ok(gloss[0] >= matte[0], "gloss highlight must be >= matte");
    const gold = r3.evaluateDefaultMaterialSample({ color: [0.96, 0.86, 0.56], matKind: 1, ndl: 0.8, ndv: 0.85, ndh: 0.8 });
    assert.ok(gold[0] > gold[1] && gold[1] > gold[2], "gold metal retains R>G>B ordering");
    const em = r3.evaluateDefaultMaterialSample({ color: [0.2, 0.9, 1.0], matKind: 3, param: 1.5 });
    assert.ok(em[2] > gold[2] && em[1] > 0.7, "emissive output dominates specular dielectric");
    const velvet = r3.evaluateDefaultMaterialSample({ color: [0.85, 0.55, 0.22], matKind: 6, param: 0.0, ndl: 0.7, ndv: 0.3, ndh: 0.5 });
    assert.ok(velvet[0] > 0.5 && velvet[0] > velvet[2], "charlie velvet sheen preserves warm tint");
    const skinnedPkt = r3.parseNx3dFrame(makeNx3dPacket({ withMesh: true, vfmt: 2, boneCount: 6, opaqueCount: 1, transCount: 0 }));
    assert.equal(skinnedPkt.meshes[0].vfmt, 2);
    assert.equal(skinnedPkt.boneCount, 6);
    assert.equal(skinnedPkt.bones.length, 72);
    testAudioBank();
    await testMinigameHostRecommendBoundary();
    await testWasmRaisedStateBudget();
    await testAdManagerResilience();
    console.log("PASS: webgl_sdk_runtime_checks (renderer3d, audio, host openlink boundary, 512KiB state budget, AdManager resilience)");
}

main().catch((err) => {
    console.error("FAIL:", err);
    process.exit(1);
});
