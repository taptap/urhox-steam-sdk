# UrhoX Steamworks
# Copyright (c) TapTap.
# SPDX-License-Identifier: MIT

"""Measure the Steamworks SDK's C++ layouts with the target compiler. Never guess packing."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]


def measure(sdk, compiler, check):
    meta = (sdk / 'public/steam/steam_api.json').read_bytes()
    spec = json.loads(meta)
    build = ROOT / 'build/layout'
    build.mkdir(parents=True, exist_ok=True)
    lines = [
        '#include <steam/steam_api_flat.h>', '#include <steam/steam_gameserver.h>',
        '#include <steam/steamnetworkingfakeip.h>', '#include <cstddef>', '#include <cstdio>', '#include <type_traits>',
        'static_assert(sizeof(void*) == 8 && sizeof(bool) == 1);',
        'static_assert(offsetof(SteamNetworkingIdentity, m_szUnknownRawString) == offsetof(SteamNetworkingIdentity, m_steamID64));',
        'static_assert(sizeof(((SteamNetworkingIdentity*)0)->m_steamID64) == 8);',
        'static_assert(STEAM_INPUT_MAX_COUNT == 16);',
        'int main() {',
    ]
    def valid(name):
        if not re.fullmatch(r'[a-zA-Z_][a-zA-Z_0-9]*', name):
            raise ValueError(name)
        return name

    for record in spec['structs'] + spec['callback_structs']:
        name = valid(record['struct'])
        if name in ('SteamDatagramHostedAddress', 'SteamDatagramGameCoordinatorServerLogin'):
            continue  # Forward declarations in the public SDK.
        args = [f'sizeof({name})']
        for f in record['fields']:
            field = valid(f['fieldname'])
            if name == 'servernetadr_t' or (name == 'gameserveritem_t' and field == 'm_szServerName'):
                args.extend(['size_t(0)', 'size_t(0)'])  # Private. Use the public accessors.
                continue
            if name == 'SteamNetworkingConfigValue_t' and field == 'm_int64':
                field = 'm_val.m_int64'
            args.extend([f'offsetof({name},{field})', f'sizeof((({name}*)0)->{field})'])
        fmt = ' '.join('%zu' for arg in args)
        lines.append(f'printf("{name} {fmt}\\n", {", ".join(args)});')
    for item in spec['consts']:
        name = valid(item['constname'])
        if 'SteamDatagram' in name and item['constval'].isdigit():
            lines.append(f'printf("@{name} {int(item["constval"])}\\n");')
            continue
        lines.append(f'printf("@{name} %lld\\n", (long long)({name}));')
    lines.append('}')
    src = build / 'layout.cpp'
    src.write_text('\n'.join(lines), encoding='utf8')
    exe = build / 'measure.exe'
    subprocess.run([compiler, '-std=c++17', '-Wno-invalid-offsetof', '-Wno-pragma-pack', '-D_CRT_SECURE_NO_WARNINGS', '-ferror-limit=80',
                    '-I', str(sdk / 'public'), str(src), '-o', str(exe)], cwd=build, check=True)
    vals = subprocess.check_output([str(exe)], cwd=build, text=True)
    output = dict(metadata=hashlib.sha256(meta).hexdigest(), records={}, constants={})
    for line in vals.splitlines():
        key, *values = line.split()
        if key.startswith('@'):
            output['constants'][key[1:]] = int(values[0])
        else:
            output['records'][key] = list(map(int, values))
    (ROOT / 'abi').mkdir(exist_ok=True)
    dest = ROOT / 'abi/win64.json'
    if check:
        if json.loads(dest.read_bytes()) != output:
            raise SystemExit('Win64 ABI measurements differ from abi/win64.json')
    else:
        dest.write_bytes((json.dumps(output, sort_keys=True, separators=(',', ':')) + '\n').encode())
    print(len(output['records']), 'record layouts,', len(output['constants']), 'constants')


if __name__ == '__main__':
    if sys.platform != 'win32':
        sys.exit('Win64 layouts must be measured with the Windows SDK on Windows.')
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('sdk', type=Path)
    p.add_argument('--compiler', default='clang++', help='Use Clang from Visual Studio (x86_64-pc-windows-msvc)')
    p.add_argument('--check', action='store_true')
    a = p.parse_args()
    measure(a.sdk.resolve(), a.compiler, a.check)
