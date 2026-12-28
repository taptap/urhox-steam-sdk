# UrhoX Steamworks
# Copyright (c) TapTap.
# SPDX-License-Identifier: MIT

"""Have Clang check the generated FFI types against the actual C++ declarations (no DLL calls)."""
import argparse
from pathlib import Path
import subprocess
import sys

from generate import generate, ROOT

TYPES = dict(void="v", bool="b", ptr="p", cstring="s", f32="f", f64="d",
             i8="a", u8="A", i16="h", u16="H", i32="i", u32="I", i64="l", u64="L")

CHECK = r"""
#include "adapter.cpp"
#include <steam/steam_gameserver.h>
#include <type_traits>
#include <string_view>
#if !defined(_WIN64) || !defined(_M_X64)
#error Expected Windows x64
#endif
template<class T> constexpr char code() {
    if constexpr (std::is_same_v<T, void>) return 'v';
    else if constexpr (std::is_same_v<T, bool>) return 'b';
    else if constexpr (std::is_same_v<T, const char*>) return 's';
    else if constexpr (std::is_reference_v<T> || std::is_pointer_v<T>) return 'p';
    else if constexpr (std::is_same_v<T, float>) return 'f';
    else if constexpr (std::is_same_v<T, double>) return 'd';
    else if constexpr (std::is_enum_v<T>) return sizeof(T) == 4 ? 'i' : '?';
    else if constexpr (!std::is_integral_v<T>) return '?';
    else if constexpr (sizeof(T) == 1) return std::is_signed_v<T> ? 'a' : 'A';
    else if constexpr (sizeof(T) == 2) return std::is_signed_v<T> ? 'h' : 'H';
    else if constexpr (sizeof(T) == 4) return std::is_signed_v<T> ? 'i' : 'I';
    else if constexpr (sizeof(T) == 8) return std::is_signed_v<T> ? 'l' : 'L';
    else return '?';
}

template<class R, class... Args>
constexpr bool matches(R (*)(Args...), std::string_view expected) {
    const char actual[] = { code<R>(), code<Args>()... };
    return std::string_view(actual, sizeof(actual)) == expected;
}
"""


def verify(sdk, compiler):
    methods, accessors, bridge = generate(sdk, True)
    build = ROOT / 'build/layout'
    build.mkdir(parents=True, exist_ok=True)
    lines = [CHECK]

    def check(name, ret, *args):
        if len(args) > 16:
            raise ValueError('Too many FFI arguments for ' + name)
        expected = ''.join(TYPES[item] for item in (ret, *args))
        lines.append(f'static_assert(matches(&{name}, "{expected}"), "{name}");')

    for cls, group in methods.items():
        for getter in accessors[cls].values():
            check(getter, 'ptr')
        for key, (ret, *args) in group.items():
            name = f'SteamAPI_{cls}_{key}'
            if accessors[cls]:
                args.insert(0, 'ptr')
            check(('UX_' if name in bridge else '') + name, ret, *args)
    check('SteamAPI_Init', 'bool')
    check('SteamAPI_Shutdown', 'void')
    check('SteamAPI_IsSteamRunning', 'bool')
    check('SteamAPI_RestartAppIfNecessary', 'bool', 'u32')
    check('SteamInternal_GameServer_Init', 'bool', 'u32', 'u16', 'u16', 'u16', 'i32', 'cstring')
    check('SteamGameServer_Shutdown', 'void')
    check('SteamGameServer_GetHSteamPipe', 'i32')
    check('SteamAPI_GetHSteamPipe', 'i32')
    check('SteamAPI_ManualDispatch_Init', 'void')
    check('SteamAPI_ManualDispatch_RunFrame', 'void', 'i32')
    check('SteamAPI_ManualDispatch_GetNextCallback', 'bool', 'i32', 'ptr')
    check('SteamAPI_ManualDispatch_FreeLastCallback', 'void', 'i32')
    check('SteamAPI_ManualDispatch_GetAPICallResult', 'bool', 'i32', 'u64', 'ptr', 'i32', 'i32', 'ptr')
    check('UX_CopyCallback', 'bool', 'ptr', 'ptr', 'i32')
    check('UX_TakeMessage', 'ptr', 'ptr', 'ptr')
    check('UX_CopyMessage', 'bool', 'ptr', 'ptr', 'i32')
    src = build / 'verify.cpp'
    src.write_text('\n'.join(lines), encoding='utf8')
    subprocess.run([compiler, '-std=c++17', '-fsyntax-only', '-Wno-pragma-pack', '-D_CRT_SECURE_NO_WARNINGS', '-Wno-invalid-source-encoding',
                    '-ferror-limit=30', '-I', str(ROOT / 'native'), '-I', str(sdk / 'public'), str(src)], check=True)
    print('Verified', len(lines) - 1, 'native signatures including accessors and helpers')


if __name__ == '__main__':
    if sys.platform != 'win32':
        sys.exit('Use the target Windows x64 compiler to verify these bindings.')
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('sdk', type=Path)
    parser.add_argument('--compiler', default='clang++')
    options = parser.parse_args()
    verify(options.sdk.resolve(), options.compiler)
