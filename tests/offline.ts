// UrhoX Steamworks
// Copyright (c) TapTap.
// SPDX-License-Identifier: MIT

import { Steam, type Buffer } from "../typescript";
import { accessors } from "../typescript/generated";
import { host } from "../typescript/memory";

declare const console: { info(text: string): void };
function check(ok: unknown, message: string) { if (!ok) throw new Error(message); }
function throws(fn: () => unknown, expected: string) {
    try { fn(); } catch (e) { if (String(e).includes(expected)) return; throw e; }
    throw new Error("Missing error " + expected);
}
function rejected(p: Promise<unknown>, expected: string) {
    return p.then(() => { throw new Error("Expected rejection " + expected); },
        e => check(String(e).includes(expected), String(e)));
}

// Retain the Runtime's real FFI buffers. Only the Steam DLL is simulated.
const ffi = host();
const id = 0xffffffffffffffffn;
let startup = false, pendingEvent = false, releases = 0, closes = 0, queries = 0, frame = 0;
const files = new Map<string, Uint8Array>();
const calls: Record<string, (...x: any[]) => any> = {
    SteamAPI_Init: () => startup,
    SteamAPI_Shutdown: () => ++closes,
    SteamAPI_ManualDispatch_Init: () => {},
    SteamAPI_GetHSteamPipe: () => 5,
    SteamAPI_ManualDispatch_RunFrame: () => ++frame,
    SteamAPI_ManualDispatch_GetNextCallback: (_pipe, msg: Buffer) => {
        if (!pendingEvent) return false;
        msg.write("i32", 4, 1101);
        msg.write("i32", 16, 24);
        pendingEvent = false;
        return true;
    },
    SteamAPI_ManualDispatch_FreeLastCallback: () => ++releases,
    SteamAPI_ISteamUtils_GetAppID: () => 480,
    SteamAPI_ISteamUser_GetSteamID: () => id,
    SteamAPI_ISteamUtils_IsAPICallCompleted: (_self, h, flag: Buffer) => {
        if (h === 4n) flag.write("bool", 0, true);
        return h === 2n || (h === 1n && frame > 1) || h === 4n;
    },
    SteamAPI_ISteamUtils_GetAPICallFailureReason: () => 3,
    SteamAPI_ManualDispatch_GetAPICallResult: (pipe, h, b: Buffer, size, callback) => {
        check(pipe === 5 && callback === 1107 && size === 8, "wrong result layout");
        b.write("u8", 0, 1);
        b.write("i32", 4, Number(h));
        return true;
    },
    SteamAPI_ISteamUserStats_GetAchievement: (_self, name, b: Buffer) => {
        b.write("bool", 0, false);
        return name === "locked";
    },
    SteamAPI_ISteamRemoteStorage_FileExists: (_self, name) => files.has(name),
    SteamAPI_ISteamRemoteStorage_GetFileSize: (_self, name) => files.get(name)!.length,
    SteamAPI_ISteamRemoteStorage_FileWrite: (_self, name, b, n) => !!files.set(name, Steam.memory.bytes(b, n)),
    SteamAPI_ISteamRemoteStorage_FileRead: (_self, name, b, n) => {
        Steam.memory.write(b, files.get(name)!);
        return name === "partial" ? n - 1 : n;
    },
    SteamAPI_ISteamUGC_CreateQueryUGCDetailsRequest: (_self, b: Buffer, n) => {
        check(n === 1 && b.read("u64", 0) === id, "UGC request");
        return 9n;
    },
    SteamAPI_ISteamUGC_SendQueryUGCRequest: () => 10n,
    SteamAPI_ISteamUGC_ReleaseQueryUGCRequest: (_self, h) => { check(h === 9n, "UGC release"); ++queries; },
    SteamAPI_ISteamInventory_GetResultItems: (_self, _h, b: Buffer | null, n: Buffer) => {
        if (!b) n.write("u32", 0, 2);
        else {
            check(n.read("u32", 0) === 2, "capacity");
            b.write("u64", 16, id);
            b.write("u16", 28, 65535);
        }
        return true;
    },
};

async function run() {
    check(!Steam.isInitialized(), "unexpected init");
    throws(() => Steam.user.getSteamID(), "not initialized");
    Steam.memory.using(24, b => {
        b.write("u64", 12, id);
        check(Steam.memory.decode("UserStatsReceived_t", b).m_steamIDUser === id, "unaligned uint64");
        Steam.memory.write(b, new Uint8Array([37, 0xe4, 0xb8, 0xad, 0]));
        check(Steam.memory.text(b, 0, 5) === "%中", "UTF-8 text");
    });
    const getters = new Set(Object.values(accessors).flatMap(x => Object.values(x)));
    (globalThis as any).FFI = {
        alloc: ffi.alloc,
        load: () => ({ bind(symbol: string) {
            if (getters.has(symbol)) return () => ({});
            if (!calls[symbol]) throw new Error("Unexpected binding " + symbol);
            return calls[symbol];
        }}),
    };
    check(!Steam.init(), "init failure");
    startup = true;
    throws(() => Steam.init({appId: 123}), "mismatch");
    check(!Steam.isInitialized() && closes === 1, "initialization rollback");
    check(Steam.init({appId: 480}), "initialization");
    throws(() => Steam.init(), "already");
    throws(() => Steam.update(-1), "elapsed");
    throws(() => Steam.input.motion(1n), "adapter");
    throws(() => Steam.raw.ISteamGameServer.BLoggedOn(), "mode");
    check(Steam.achievements.get("locked") === false && Steam.achievements.get("missing") === null, "achievement states");
    check(Steam.cloud.read("missing") === null && Steam.cloud.write("empty", new Uint8Array()) && Steam.cloud.read("empty")?.length === 0, "empty file");
    const bytes = new Uint8Array([0, 255, 0, 1]);
    check(Steam.cloud.write("save", bytes) && Steam.cloud.read("save")?.join() === bytes.join(), "binary file");
    Steam.cloud.write("partial", bytes);
    throws(() => Steam.cloud.read("partial"), "Incomplete");
    const item = Steam.inventory.items(33)?.[1];
    check(item?.m_itemId === id && item?.m_unQuantity === 65535, "inventory array");
    const order: number[] = [];
    const wait = (h: bigint, t?: number) => Steam.awaitCall(h, "NumberOfCurrentPlayers_t", t);
    const a = wait(1n).then(r => order.push(r.m_cPlayers));
    const b = wait(2n).then(r => order.push(r.m_cPlayers));
    const failures = [rejected(wait(0n), "Invalid"), rejected(wait(2n), "Duplicate"),
        rejected(wait(3n, 0.5), "timed out"), rejected(wait(4n), "I/O failure")];
    const off = Steam.on("UserStatsReceived_t", e => {
        check(!e.data && releases === 1, "release before delivery");
        throws(() => Steam.update(0), "Recursive");
        throws(() => Steam.shutdown(), "outside update");
        throw new Error("listener error");
    });
    pendingEvent = true;
    throws(() => Steam.update(0.25), "listener error");
    off();
    pendingEvent = true;
    Steam.update(0.25);
    await Promise.all([a, b, ...failures]);
    check(order.join() === "2,1" && releases === 2, "out-of-order results");
    const pending = rejected(Steam.ugc.queryDetails([id]), "shut down");
    const getter = Steam.user.getSteamID;
    Steam.shutdown();
    Steam.shutdown();
    check(queries === 1 && closes === 2, "cleanup on shutdown");
    check(Steam.init() && getter() === id, "reinit");
    await pending;
    check(queries === 1, "stale UGC continuation");
    Steam.shutdown();
}
export function Start() {
    run().then(() => console.info("SDK_TEST PASS"), err => console.info("SDK_TEST FAILED " + String(err)))
        .finally(() => { (globalThis as any).FFI = ffi; });
}
