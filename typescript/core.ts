// UrhoX Steamworks
// Copyright (c) TapTap.
// SPDX-License-Identifier: MIT

import { accessors, bridge, methods, results, layouts, type Raw, type Async, type CallbackName, type Records } from "./generated";
import { alloc, using, host, decode, bytes, type Library, type Pointer, type Buffer } from "./memory";

type Fn = (...args: any[]) => any;
export interface Options {
    /** A mismatch immediately shuts down the SDK. */
    appId?: number;
    /** Load the optional urhox_steam value and event adapter. */
    bridge?: boolean;
    /** Timeout in seconds accumulated from update(dt). */
    timeout?: number;
    server?: { ip: number; gamePort: number; queryPort: number; mode: number; version: string };
}
export interface SteamEvent<K extends CallbackName> { name: K; id: number; size: number; data?: Records[K] }
interface Pending { name: CallbackName; remaining: number; resolve: Fn; reject: Fn }
interface State {
    lib: Library;
    adapter?: Library;
    server: boolean;
    pipe: number;
    timeout: number;
    cleanup: Set<() => void>;
    calls: Map<bigint, Pending>;
    listeners: Map<string, Set<Fn>>;
    bound: Map<string, Fn>;
    receivers: Map<string, Pointer>;
    flag: Buffer;
    msg: Buffer;
    run: Fn;
    next: Fn;
    release: Fn;
    result: Fn;
    copy?: Fn;
    close: Fn;
    updating: boolean;
}

let current: State | undefined;
function active(): State {
    if (!current) throw new Error("Steam is not initialized");
    return current;
}
// Promise continuations may run after a game has closed and reopened the client.
export function guardSession() {
    const s = active();
    const check = () => { if (s !== current) throw new Error("Steam session ended"); };
    check.retain = (free: () => void) => {
        s.cleanup.add(free);
        return () => { if (s.cleanup.delete(free)) free(); };
    };
    return check;
}
function bind(lib: Library, name: string, returns: string, ...args: string[]): Fn {
    return lib.bind(name, { returns, args });
}

function resolve(s: State, cls: string, method: string): Fn {
    const symbol = "SteamAPI_" + cls + "_" + method;
    const cached = s.bound.get(symbol);
    if (cached) return cached;
    const access = accessors[cls];
    const getter = access[s.server ? "gameserver" : "user"] || access.global;
    if (!getter && Object.keys(access).length) throw new Error("Unavailable Steam interface in this mode: " + cls);
    let self = s.receivers.get(cls);
    if (getter && !self) {
        self = bind(s.lib, getter, "ptr")();
        if (!self) throw new Error("Steam interface unavailable: " + getter);
        s.receivers.set(cls, self);
    }
    const [ret, ...args] = methods[cls][method];
    if (self) args.unshift("ptr");
    const lib = bridge[symbol] ? s.adapter : s.lib;
    if (!lib) throw new Error(symbol + " requires init({bridge:true}) and the optional native adapter");
    const fn = bind(lib, bridge[symbol] ? "UX_" + symbol : symbol, ret, ...args);
    const bound = self ? fn.bind(null, self) : fn;
    s.bound.set(symbol, bound);
    return bound;
}

// Wrappers look up the current session even when a game retains a method across restarts.
function api(async: boolean) {
    const tables: Record<string, Record<string, Fn>> = {};
    const groups = async ? results : methods;
    for (const cls of Object.keys(groups)) {
        const table: Record<string, Fn> = tables[cls] = {};
        for (const name of Object.keys(groups[cls])) {
            table[name] = async ? (...args) => {
                try {
                    const handle = resolve(active(), cls, name)(...args);
                    return awaitCall(handle, results[cls][name] as CallbackName);
                } catch (e) { return Promise.reject(e); }
            } : (...args) => resolve(active(), cls, name)(...args);
        }
    }
    return tables;
}
export const raw = api(false) as unknown as Raw;
export const asyncAPI = api(true) as unknown as Async;

export function init(options: Options = {}): boolean {
    if (current) throw new Error("Steam already initialized");
    const timeout = options.timeout ?? 30;
    if (!Number.isFinite(timeout) || timeout <= 0) throw new RangeError("Invalid Steam timeout");
    const lib = host().load("steam_api64");
    const adapter = options.bridge ? host().load("urhox_steam") : undefined;
    const srv = options.server;
    const close = bind(lib, srv ? "SteamGameServer_Shutdown" : "SteamAPI_Shutdown", "void");
    const ok = srv
        ? bind(lib, "SteamInternal_GameServer_Init", "bool", "u32", "u16", "u16", "u16", "i32", "cstring")
            (srv.ip, 0, srv.gamePort, srv.queryPort, srv.mode, srv.version)
        : bind(lib, "SteamAPI_Init", "bool")();
    if (!ok) return false;
    let flag: Buffer | undefined, msg: Buffer | undefined;
    try {
        bind(lib, "SteamAPI_ManualDispatch_Init", "void")();
        const pipe = bind(lib, srv ? "SteamGameServer_GetHSteamPipe" : "SteamAPI_GetHSteamPipe", "i32")();
        if (!pipe) throw new Error("Missing Steam pipe");
        flag = alloc(1);
        msg = alloc(24);
        current = {
            lib, adapter, server: !!srv, pipe, timeout, flag, msg, close, updating: false,
            cleanup: new Set(), calls: new Map(), bound: new Map(), receivers: new Map(), listeners: new Map(),
            run: bind(lib, "SteamAPI_ManualDispatch_RunFrame", "void", "i32"),
            next: bind(lib, "SteamAPI_ManualDispatch_GetNextCallback", "bool", "i32", "ptr"),
            release: bind(lib, "SteamAPI_ManualDispatch_FreeLastCallback", "void", "i32"),
            result: bind(lib, "SteamAPI_ManualDispatch_GetAPICallResult", "bool", "i32", "u64", "ptr", "i32", "i32", "ptr"),
            copy: adapter && bind(adapter, "UX_CopyCallback", "bool", "ptr", "ptr", "i32"),
        };
        if (options.appId !== undefined && raw.ISteamUtils.GetAppID() !== options.appId)
            throw new Error("Steam AppID mismatch");
        return true;
    } catch (error) {
        current = undefined;
        flag?.free();
        msg?.free();
        close();
        throw error;
    }
}

export function on<K extends CallbackName>(name: K, listener: (event: SteamEvent<K>) => void): () => void {
    const s = active();
    if (name === "GSStatsUnloaded_t" && !s.server || name === "UserStatsUnloaded_t" && s.server)
        throw new Error("Steam stats callback unavailable in this mode");
    if (!layouts[name]?.id) throw new Error("Unknown callback " + name);
    const set = s.listeners.get(name) ?? new Set<Fn>();
    set.add(listener);
    s.listeners.set(name, set);
    return () => { set.delete(listener); if (!set.size && s.listeners.get(name) === set) s.listeners.delete(name); };
}
export function awaitCall<K extends CallbackName>(handle: bigint, name: K, timeout?: number): Promise<Records[K]> {
    return new Promise((resolve, reject) => {
        const s = active();
        const remaining = timeout ?? s.timeout;
        if (!layouts[name]?.id || typeof handle !== "bigint" || handle <= 0n || handle > 0xffffffffffffffffn)
            throw new Error("Invalid Steam request for " + name);
        if (s.calls.has(handle)) throw new Error("Duplicate Steam call handle");
        if (!Number.isFinite(remaining) || remaining <= 0) throw new RangeError("Invalid Steam timeout");
        s.calls.set(handle, { name, remaining, resolve, reject });
    });
}
function poll(s: State, dt: number) {
    for (const [handle, p] of Array.from(s.calls)) {
        p.remaining -= dt;
        try {
            s.flag.write("bool", 0, false);
            if (!raw.ISteamUtils.IsAPICallCompleted(handle, s.flag)) {
                if (p.remaining <= 0) throw new Error(p.name + " timed out");
                continue;
            }
            if (s.flag.read("bool", 0))
                throw new Error(p.name + " I/O failure " + raw.ISteamUtils.GetAPICallFailureReason(handle));
            const { size, id } = layouts[p.name];
            const data = using(size, b => {
                if (!s.result(s.pipe, handle, b, size, id, s.flag) || s.flag.read("bool", 0))
                    throw new Error("Could not read " + p.name);
                return decode(p.name, b);
            });
            s.calls.delete(handle);
            p.resolve(data);
        } catch (error) { s.calls.delete(handle); p.reject(error); }
    }
}

export function update(dt: number): void {
    const s = active();
    if (s.updating) throw new Error("Recursive Steam.update");
    if (!Number.isFinite(dt) || dt < 0) throw new RangeError("Pass elapsed seconds to Steam.update");
    s.updating = true;
    try {
        s.run(s.pipe);
        poll(s, dt);
        for (let n = 0; n < 256 && s.next(s.pipe, s.msg); n++) {
            const deliveries: (() => void)[] = [];
            try {
                const id = s.msg.read("i32", 4), size = s.msg.read("i32", 16);
                for (const [name, set] of s.listeners) {
                    const layout = layouts[name];
                    if (layout.id !== id || layout.size !== size) continue;
                    const data = s.copy && using(size, b => {
                        if (!s.copy!(s.msg, b, size)) throw new Error("Steam callback copy failed");
                        return decode(name as CallbackName, b);
                    });
                    for (const fn of set) deliveries.push(() => fn({ name, id, size, data }));
                }
            } finally { s.release(s.pipe); }
            for (const fire of deliveries) fire();
        }
    } finally { s.updating = false; }
}

export function shutdown(): void {
    const s = current;
    if (!s) return;
    if (s.updating) throw new Error("Call Steam.shutdown outside update");
    let failure: unknown;
    for (const free of s.cleanup) {
        try { free(); } catch (error) { failure ??= error; }
    }
    s.cleanup.clear();
    current = undefined;
    for (const p of s.calls.values()) p.reject(new Error("Steam shut down"));
    s.calls.clear();
    s.listeners.clear();
    s.flag.free();
    s.msg.free();
    s.close();
    if (failure) throw failure;
}
export const isInitialized = () => !!current;
export const isRunning = (): boolean => bind(host().load("steam_api64"), "SteamAPI_IsSteamRunning", "bool")();

/** Call before initialization. A true result means that the game should exit for relaunch. */
export function restartAppIfNecessary(appId: number): boolean {
    if (current) throw new Error("Check Steam relaunch before init");
    return bind(host().load("steam_api64"), "SteamAPI_RestartAppIfNecessary", "bool", "u32")(appId);
}

export function receive(read: (out: Buffer) => number) {
    const s = active();
    if (!s.adapter) throw new Error("Receiving Steam networking messages requires the optional native adapter");
    const take = bind(s.adapter, "UX_TakeMessage", "ptr", "ptr", "ptr");
    const copy = bind(s.adapter, "UX_CopyMessage", "bool", "ptr", "ptr", "i32");
    const release = resolve(s, "SteamNetworkingMessage_t", "Release");
    return using(8, slot => using(24, info => {
        const received = read(slot);
        if (received === 0) return null;
        if (received !== 1) throw new Error("Steam receive failed");
        const message = take(slot, info);
        if (!message) throw new Error("Missing Steam message");
        try {
            const n = info.read("i32", 16);
            if (n < 0 || n > 16 * 1024 * 1024) throw new Error("Invalid Steam message length");
            const data = using(Math.max(1, n), b => {
                if (!copy(message, b, n)) throw new Error("Steam message copy failed");
                return bytes(b, n);
            });
            return { peer: info.read("u64", 0), connection: info.read("u32", 8), channel: info.read("i32", 12),
                flags: info.read("i32", 20), data };
        } finally { release(message); }
    }));
}
