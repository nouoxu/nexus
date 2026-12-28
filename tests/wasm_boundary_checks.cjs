"use strict";
const assert = require("node:assert/strict");
const vm = require("node:vm");
const wasmHost = require("../platform/webgl/wasm.js");

function makeEnvelope(stateBytes, frameBytes, hostBytes) {
    const out = new Uint8Array(16 + stateBytes.byteLength + frameBytes.byteLength + hostBytes.byteLength);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, wasmHost.ENVELOPE_MAGIC, true);
    dv.setUint32(4, stateBytes.byteLength, true);
    dv.setUint32(8, frameBytes.byteLength, true);
    dv.setUint32(12, hostBytes.byteLength, true);
    let off = 16;
    out.set(stateBytes, off);
    off += stateBytes.byteLength;
    out.set(frameBytes, off);
    off += frameBytes.byteLength;
    out.set(hostBytes, off);
    return out;
}

async function runTests() {
    // 1. Unaligned pointers -> 21 (EFAULT)
    {
        const mem = new WebAssembly.Memory({ initial: 2 });
        const dv = new DataView(mem.buffer);
        let wasi = null;
        await wasmHost.loadGame((_src, imports) => {
            wasi = imports.wasi_snapshot_preview1;
            return {
                exports: {
                    memory: mem,
                    _start() {},
                    nexus_load_model(n) {
                        assert.equal(wasi.fd_read(0, 1, 1, 16), 21, "unaligned fd_read iovs");
                        assert.equal(wasi.fd_read(0, 8, 1, 17), 21, "unaligned fd_read result");
                        dv.setUint32(16, 64, true);
                        dv.setUint32(20, n, true);
                        wasi.fd_read(0, 16, 1, 4);
                        wasi.fd_write(1, 16, 1, 4);
                        return 0;
                    },
                },
            };
        }, null, new Uint8Array([1, 2, 3, 4]));

        assert.equal(wasi.args_sizes_get(1, 8), 21, "unaligned args_sizes_get count");
        assert.equal(wasi.args_sizes_get(8, 2), 21, "unaligned args_sizes_get size");
        assert.equal(wasi.fd_write(1, 3, 1, 16), 21, "unaligned fd_write iovs");
        assert.equal(wasi.fd_write(1, 8, 1, 18), 21, "unaligned fd_write result");
    }

    // 2. OOB, negative, 0xFFFFFFFF, count > 16, and fd_write written overflow -> 21
    {
        const mem = new WebAssembly.Memory({ initial: 1 });
        const dv = new DataView(mem.buffer);
        let wasi = null;
        await wasmHost.loadGame((_src, imports) => {
            wasi = imports.wasi_snapshot_preview1;
            return {
                exports: {
                    memory: mem,
                    _start() {},
                    nexus_load_model(n) {
                        assert.equal(wasi.fd_read(0, 8, 17, 4), 21, "fd_read count > 16");
                        assert.equal(wasi.fd_read(0, 8, -1, 4), 21, "fd_read count < 0");
                        dv.setUint32(16, 64, true);
                        dv.setUint32(20, n, true);
                        wasi.fd_read(0, 16, 1, 4);
                        wasi.fd_write(1, 16, 1, 4);
                        return 0;
                    },
                },
            };
        }, null, new Uint8Array([10, 20, 30, 40]));

        const size = mem.buffer.byteLength;
        assert.equal(wasi.args_sizes_get(-4, 8), 21, "negative ptr");
        assert.equal(wasi.args_sizes_get(size, 8), 21, "OOB ptr");
        assert.equal(wasi.args_sizes_get(0xffffffff, 8), 21, "0xFFFFFFFF ptr");
        assert.equal(wasi.fd_write(1, 8, 17, 4), 21, "fd_write count > 16");
        assert.equal(wasi.fd_write(1, 8, 1.5, 4), 21, "fd_write non-integer count");

        // fd_write iov overflowing size
        dv.setUint32(16, 100, true);
        dv.setUint32(20, 0xffffffff, true);
        assert.equal(wasi.fd_write(1, 16, 1, 4), 21, "fd_write iov size 0xFFFFFFFF");

        // fd_write written uint32 overflow check with 2 valid iovs (cannot exceed 65536 on 1-page mem;
        // verify written overflow guard directly with mock large ArrayBuffer)
        const fakeLarge = {
            memory: { buffer: new ArrayBuffer(128) },
            _start() {},
        };
        let sessWasi = null;
        await wasmHost.loadSession((_src, imports) => {
            sessWasi = imports.wasi_snapshot_preview1;
            return { exports: fakeLarge };
        }, null);
        const sdv = new DataView(fakeLarge.memory.buffer);
        // iov[0]: valid 4 bytes, iov[1]: ptr=0, size=0xFFFFFFFF -> returns 21
        sdv.setUint32(16, 64, true);
        sdv.setUint32(20, 4, true);
        sdv.setUint32(24, 68, true);
        sdv.setUint32(28, 0xffffffff, true);
        assert.equal(sessWasi.fd_write(1, 16, 2, 4), 21, "session fd_write overflow");
    }

    // 3. Malformed UTF-8 decodes to U+FFFD; valid ASCII + CJK + emoji round-trips cleanly
    {
        const badCases = [
            new Uint8Array([0xc0, 0xaf]),             // overlong '/'
            new Uint8Array([0xed, 0xa0, 0x80]),       // UTF-16 high surrogate
            new Uint8Array([0xe2, 0x82]),             // truncated 3-byte
            new Uint8Array([0xc2, 0x41]),             // bad continuation
            new Uint8Array([0xf4, 0x90, 0x80, 0x80]), // > U+10FFFF
        ];
        for (const seq of badCases) {
            const dec = wasmHost.utf8Decode(seq);
            assert.ok(dec.includes("\ufffd"), "malformed UTF-8 should emit U+FFFD: " + [...seq]);
        }
        const sample = "Hello 世界 🚀!";
        const enc = wasmHost.utf8Encode(sample);
        assert.equal(wasmHost.utf8Decode(enc), sample, "valid UTF-8 roundtrip");
    }

    // 4. Malicious host JSON in NXE1 envelope throws; valid JSON succeeds
    {
        const mem = new WebAssembly.Memory({ initial: 4 });
        const bytes = new Uint8Array(mem.buffer);
        const dv = new DataView(mem.buffer);
        let wasi = null;

        function writeEnvToStdout(envBytes) {
            bytes.set(envBytes, 1024);
            dv.setUint32(16, 1024, true);
            dv.setUint32(20, envBytes.byteLength, true);
            const rc = wasi.fd_write(1, 16, 1, 4);
            assert.equal(rc, 0);
        }

        let currentHostJson = "{}";
        const sess = await wasmHost.loadSession((_src, imports) => {
            wasi = imports.wasi_snapshot_preview1;
            return {
                exports: {
                    memory: mem,
                    _start() {},
                    nexus_session_init() {
                        const env = makeEnvelope(
                            new Uint8Array([1, 2, 3, 4]),
                            new Uint8Array([]),
                            wasmHost.utf8Encode(currentHostJson)
                        );
                        writeEnvToStdout(env);
                        return 0;
                    },
                },
            };
        }, null);

        currentHostJson = '{"ok":true,"msg":"hi"}';
        const okRes = sess.init();
        assert.deepEqual(okRes.host, { ok: true, msg: "hi" });

        // Depth > 32
        currentHostJson = "[".repeat(34) + "1" + "]".repeat(34);
        assert.throws(() => sess.init(), /嵌套深度超限/);

        // > 4096 nodes
        currentHostJson = "[" + "0,".repeat(4100) + "0]";
        assert.throws(() => sess.init(), /节点数超限/);

        // Prototype pollution key
        currentHostJson = '{"__proto__":{"polluted":true}}';
        assert.throws(() => sess.init(), /禁用键: __proto__/);

        // constructor / prototype keys
        currentHostJson = '{"constructor":{}}';
        assert.throws(() => sess.init(), /禁用键: constructor/);
        currentHostJson = '{"prototype":{}}';
        assert.throws(() => sess.init(), /禁用键: prototype/);
    }

    // 5. callRaw > 256 KiB returns full intact copy and shrinks internal auxPacket
    {
        const mem = new WebAssembly.Memory({ initial: 8 }); // 512 KiB
        const bytes = new Uint8Array(mem.buffer);
        const dv = new DataView(mem.buffer);
        const BIG = 300 * 1024;
        for (let i = 0; i < BIG; i += 1) bytes[4096 + i] = (i * 31) & 0xff;
        let wasi = null;

        const sess = await wasmHost.loadSession((_src, imports) => {
            wasi = imports.wasi_snapshot_preview1;
            return {
                exports: {
                    memory: mem,
                    _start() {},
                    big_call() {
                        dv.setUint32(16, 4096, true);
                        dv.setUint32(20, BIG, true);
                        const rc = wasi.fd_write(1, 16, 1, 4);
                        assert.equal(rc, 0);
                        return BIG;
                    },
                    small_call() {
                        bytes[256] = 0x5a;
                        bytes[257] = 0xa5;
                        dv.setUint32(16, 256, true);
                        dv.setUint32(20, 2, true);
                        const rc = wasi.fd_write(1, 16, 1, 4);
                        assert.equal(rc, 0);
                        return 2;
                    },
                },
            };
        }, null);

        const bigRes = sess.callRaw("big_call", []);
        assert.equal(bigRes.rc, BIG);
        assert.equal(bigRes.bytes.byteLength, BIG);
        assert.equal(bigRes.bytes[0], 0);
        assert.equal(bigRes.bytes[12345], (12345 * 31) & 0xff);
        assert.equal(bigRes.bytes[BIG - 1], ((BIG - 1) * 31) & 0xff);

        // Subsequent small call must NOT overwrite bigRes.bytes (proves copy + shrink to 64 KiB buffer!)
        const smallRes = sess.callRaw("small_call", []);
        assert.equal(smallRes.rc, 2);
        assert.deepEqual([...smallRes.bytes], [0x5a, 0xa5]);
        assert.equal(bigRes.bytes[0], 0, "returned >256 KiB copy remains intact after shrink");
        assert.equal(bigRes.bytes[1], 31, "returned >256 KiB copy byte[1] remains intact");
        assert.equal(smallRes.bytes.buffer.byteLength, 65536, "auxPacket shrunk back to 64 KiB");
    }

    // 6. Cross-realm ArrayBuffer is accepted; invalid memories still reject
    {
        const crossBuf = vm.runInNewContext("new ArrayBuffer(65536)");
        assert.equal(crossBuf instanceof ArrayBuffer, false, "test buffer must be from another realm");

        const gameInst = await wasmHost.loadGame(() => ({
            exports: {
                memory: { buffer: crossBuf },
                _start() {},
            },
        }), null);
        assert.equal(gameInst.memoryBytes(), 65536);

        const sessInst = await wasmHost.loadSession(() => ({
            exports: {
                memory: { buffer: crossBuf },
                _start() {},
            },
        }), null);
        assert.equal(sessInst.memoryBytes(), 65536);

        for (const badMem of [null, { buffer: null }, { buffer: { byteLength: 64 } }]) {
            await assert.rejects(
                () => wasmHost.loadGame(() => ({ exports: { memory: badMem, _start() {} } }), null),
                /Nexus Wasm 线性内存无效/
            );
            await assert.rejects(
                () => wasmHost.loadSession(() => ({ exports: { memory: badMem, _start() {} } }), null),
                /Nexus Wasm 线性内存无效/
            );
        }
    }

    // 7. Disabled Wasm capabilities (threads/atomics, SIMD, bulk memory) are rejected cleanly at load time
    {
        function uleb(n) {
            const out = [];
            let v = n >>> 0;
            do {
                let b = v & 0x7f;
                v >>>= 7;
                if (v !== 0) b |= 0x80;
                out.push(b);
            } while (v !== 0);
            return out;
        }
        function section(id, body) {
            return [id, ...uleb(body.length), ...body];
        }
        function makeWasm(sections) {
            return new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, ...sections.flat()]);
        }
        const typeVoid = section(1, [1, 0x60, 0, 0]);
        const fn0 = section(3, [1, 0]);
        const memPlain = section(5, [1, 0x00, 1]);
        const memShared = section(5, [1, 0x03, 1, 1]); // min=1, max=1, shared=1
        const codeAtomics = section(10, [
            1, 9, 0,
            0x41, 0x00, 0x41, 0x01, 0xfe, 0x00, 0x02, 0x00, 0x0b, // memory.atomic.notify
        ]);
        const codeSimdLocal = section(10, [
            1, 4, 1, 1, 0x7b, 0x0b, // local v128
        ]);
        const codeSimdOp = section(10, [
            1, 6, 0, 0x41, 0x00, 0xfd, 0x11, 0x1a, 0x0b, // i32x4.splat; drop
        ]);
        const codeBulkCopy = section(10, [
            1, 11, 0,
            0x41, 0x00, 0x41, 0x00, 0x41, 0x00, 0xfc, 0x0a, 0x00, 0x00, 0x0b, // memory.copy
        ]);
        const dataCountSec = section(12, [0]);

        // Integer LEBs and float payloads in consecutive globals may contain
        // the same bytes as end, SIMD and atomic opcodes.
        const globalConstants = section(6, [
            4,
            0x7f, 0, 0x41, 0xfe, 0x01, 0x0b,
            0x7e, 0, 0x42, 0xcd, 0x99, 0xb3, 0xe6, 0xcc, 0x99, 0xb3, 0xfe, 0x3f, 0x0b,
            0x7d, 0, 0x43, 0x0b, 0xfd, 0xfe, 0x3f, 0x0b,
            0x7c, 0, 0x44, 0xfd, 0xfe, 0x0b, 0, 0, 0, 0xf0, 0x3f, 0x0b,
        ]);
        const constants = makeWasm([globalConstants]);
        assert.ok(WebAssembly.validate(constants));
        assert.doesNotThrow(() => wasmHost.validateWasmCapabilities(constants, { threads: false, simd: false }));
        const noEnd = makeWasm([section(6, [1, 0x7f, 0, 0x41, 0x0b])]);
        assert.throws(() => wasmHost.validateWasmCapabilities(noEnd), /全局/);
        const vectorGlobal = makeWasm([section(6, [1, 0x7b, 0, 0xfd, 12, ...new Array(16).fill(0xfe), 0x0b])]);
        assert.doesNotThrow(() => wasmHost.validateWasmCapabilities(vectorGlobal, { simd: true, threads: false }));
        assert.throws(() => wasmHost.validateWasmCapabilities(vectorGlobal, { simd: false }), /simd/);

        const neverInstantiate = () => {
            throw new Error("instantiate must NOT be called when capability validation rejects module");
        };

        // (a) Threads/shared-memory and atomic notify rejected by default in both loadGame and loadSession
        const modShared = makeWasm([typeVoid, fn0, memShared, section(10, [1, 2, 0, 0x0b])]);
        const modAtomics = makeWasm([typeVoid, fn0, memPlain, globalConstants, codeAtomics]);
        for (const badMod of [modShared, modAtomics]) {
            await assert.rejects(() => wasmHost.loadGame(neverInstantiate, badMod), /threads/);
            await assert.rejects(() => wasmHost.loadSession(neverInstantiate, badMod), /threads/);
        }

        // (b) SIMD rejected when capabilities.simd === false
        const modSimdLocal = makeWasm([typeVoid, fn0, memPlain, codeSimdLocal]);
        const modSimdOp = makeWasm([typeVoid, fn0, memPlain, codeSimdOp]);
        for (const badSimd of [modSimdLocal, modSimdOp]) {
            await assert.rejects(
                () => wasmHost.loadSession(neverInstantiate, badSimd, { capabilities: { simd: false } }),
                /simd/
            );
            await assert.rejects(
                () => wasmHost.loadGame(neverInstantiate, badSimd, null, { capabilities: { simd: false } }),
                /simd/
            );
        }

        // (c) Bulk memory rejected when capabilities.bulkMemory === false
        const modBulkOp = makeWasm([typeVoid, fn0, memPlain, codeBulkCopy]);
        const modDataCount = makeWasm([typeVoid, fn0, memPlain, dataCountSec, section(10, [1, 2, 0, 0x0b])]);
        for (const badBulk of [modBulkOp, modDataCount]) {
            await assert.rejects(
                () => wasmHost.loadSession(neverInstantiate, badBulk, { capabilities: { bulkMemory: false } }),
                /bulk-memory/
            );
        }

        // (d) Valid MVP module with 0xFC/0xFD/0xFE payload bytes inside constants + data + 0xFC 0x00 trunc_sat loads cleanly
        const expStart = section(7, [
            2,
            6, 0x6d, 0x65, 0x6d, 0x6f, 0x72, 0x79, 0x02, 0,
            6, 0x5f, 0x73, 0x74, 0x61, 0x72, 0x74, 0x00, 0,
        ]);
        // Valid body with f32.const containing prefix bytes so WebAssembly.instantiate validates it strictly
        const validBody = [
            0,
            0x41, 0xfe, 0x01, 0x1a,
            0x43, 0xfc, 0xfd, 0xfe, 0x3f,
            0xfc, 0x00, 0x1a,
            0x0b,
        ];
        const codeValidStrict = section(10, [1, validBody.length, ...validBody]);
        const dataPayload = section(11, [1, 0, 0x41, 0x00, 0x0b, 3, 0xfc, 0xfd, 0xfe]);
        const modValid = makeWasm([typeVoid, fn0, memPlain, expStart, codeValidStrict, dataPayload]);
        const sessOk = await wasmHost.loadSession(
            (src, imports) => WebAssembly.instantiate(src, imports),
            modValid,
            { capabilities: { threads: false, simd: false, bulkMemory: false } }
        );
        assert.equal(sessOk.memoryBytes(), 65536);
    }

    console.log("PASS: wasm_boundary_checks (7/7)");
}

runTests().catch((err) => {
    console.error("FAIL:", err);
    process.exit(1);
});
