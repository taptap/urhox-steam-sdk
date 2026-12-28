// UrhoX Steamworks
// Copyright (c) TapTap.
// SPDX-License-Identifier: MIT

import { enums, layouts, type Records } from "./generated";

/** Structural contract of the UrhoX NativeFFI extension. */
export interface Pointer { readonly __nativeFFIPointer: symbol }
type Scalar = "bool" | "i8" | "u8" | "i16" | "u16" | "i32" | "u32" | "i64" | "u64" | "f32" | "f64";
type Value<T> = T extends "bool" ? boolean : T extends "u64" | "i64" ? bigint : number;
export interface Buffer extends Pointer {
    read<T extends Scalar>(type: T, offset: number): Value<T>;
    write<T extends Scalar>(type: T, offset: number, value: Value<T>): void;
    free(): void;
}
export interface Library {
    bind(name: string, signature: { returns: string; args: string[] }): (...args: any[]) => any;
}
export function host() {
    const ffi = (globalThis as any).FFI as { load(name: string): Library; alloc(size: number): Buffer } | undefined;
    if (!ffi) throw new Error("Steam requires a trusted UrhoX desktop Runtime with URHO3D_FFI=ON");
    return ffi;
}

export function alloc(size: number): Buffer {
    if (!Number.isSafeInteger(size) || size < 1 || size > 0xffffffff) throw new RangeError("Invalid Steam buffer size");
    return host().alloc(size);
}
export function using<T>(size: number, fn: (buffer: Buffer) => T): T {
    const b = alloc(size);
    try { return fn(b); } finally { b.free(); }
}
export function bytes(b: Buffer, count: number, offset = 0): Uint8Array {
    if (!Number.isSafeInteger(count) || count < 0) throw new RangeError("Invalid byte count");
    const data = new Uint8Array(count);
    for (let i = 0; i < count; i++) data[i] = b.read("u8", offset + i);
    return data;
}
export function write(b: Buffer, data: Uint8Array, offset = 0) {
    for (let i = 0; i < data.length; i++) b.write("u8", offset + i, data[i]);
}
function text(b: Buffer, start: number, capacity: number) {
    // Bare V8 does not supply the DOM TextDecoder.
    let s = "";
    for (let i = 0; i < capacity; i++) {
        const byte = b.read("u8", start + i);
        if (!byte) break;
        s += byte < 128 && byte !== 37 ? String.fromCharCode(byte) : "%" + byte.toString(16).padStart(2, "0");
    }
    try { return decodeURIComponent(s); } catch { return s; }
}

const widths: Record<string, number> = { bool: 1, i8: 1, u8: 1, i16: 2, u16: 2, i32: 4, u32: 4, f32: 4, u64: 8, i64: 8, f64: 8 };
export function decode<K extends keyof Records>(name: K, buffer: Buffer, offset = 0): Records[K] {
    const layout = layouts[name];
    if (!layout) throw new Error("Unknown Steam structure " + name);
    const obj: Record<string, unknown> = {};
    for (const [key, [kind, at, count]] of Object.entries(layout.fields)) {
        if (kind === "text") obj[key] = text(buffer, offset + at, count);
        else {
            const read = (i: number) => widths[kind]
                ? buffer.read(kind as Scalar, offset + at + i * widths[kind])
                : decode(kind as keyof Records, buffer, offset + at + i * layouts[kind].size);
            obj[key] = count === 1 ? read(0) : Array.from({ length: count }, (_, i) => read(i));
        }
    }
    if (name === "SteamNetworkingIdentity" && obj.m_cbSize === 8 &&
        obj.m_eType === enums.ESteamNetworkingIdentityType.k_ESteamNetworkingIdentityType_SteamID) {
        obj.steamID = buffer.read("u64", offset + layout.fields.m_szUnknownRawString[1]);
        obj.m_szUnknownRawString = "";
    }
    return obj as Records[K];
}
export const memory = { alloc, using, bytes, write, text, decode, sizeOf: (name: keyof Records) => layouts[name].size };
