# UrhoX Steamworks
# Copyright (c) TapTap.
# SPDX-License-Identifier: MIT

"""Run isolated dual-language tests. By default no Steam client or Steam library is needed."""
from pathlib import Path
import argparse
import hashlib
import json
import re
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
p = argparse.ArgumentParser(description=__doc__)
p.add_argument("--runtime", type=Path, required=True)
p.add_argument("--esbuild", required=True)
p.add_argument("--live", action="store_true", help="Use a signed-in client with Spacewar AppID 480, read-only")
p.add_argument("--example", action="store_true", help="Run the read-only quickstarts with --live")
p.add_argument("--sdk", type=Path)
p.add_argument("--bridge", type=Path)
p.add_argument("--timeout", type=int, default=6)
a = p.parse_args()
exe = a.runtime.resolve(strict=True)
if a.live and not a.sdk:
    p.error("--live requires --sdk")
if a.bridge and not a.live:
    p.error("--bridge requires --live")
if a.example and (not a.live or a.bridge):
    p.error("--example needs --live without an adapter")
if a.timeout < 1:
    p.error("--timeout must be positive")
name = "main" if a.example else ("live" if a.live else "offline")
source = ROOT / ("examples" if a.example else "tests")
success = "Steam leaderboard Feet Traveled has" if a.example else "SDK_TEST PASS"
build = ROOT / "build"
build.mkdir(exist_ok=True)
with tempfile.TemporaryDirectory(dir=build) as folder:
    root = Path(folder)
    native = root / "Native"
    native.mkdir()
    shutil.copy2(exe, root / exe.name)
    for dll in exe.parent.glob("*.dll"):
        if dll.name.lower() not in ("steam_api64.dll", "urhox_steam.dll"):
            shutil.copy2(dll, root / dll.name)
    if a.live:
        data = (a.sdk / "public/steam/steam_api.json").read_bytes()
        if hashlib.sha256(data).hexdigest() != json.loads((ROOT / "abi/win64.json").read_bytes())["metadata"]:
            raise SystemExit("Wrong SDK metadata")
        shutil.copy2(a.sdk / "redistributable_bin/win64/steam_api64.dll", native)
        (root / "steam_appid.txt").write_text("480", encoding="ascii")
        if a.bridge:
            shutil.copy2(a.bridge, native / "urhox_steam.dll")
    project = root / "game"
    scripts = project / "scripts"
    shutil.copytree(ROOT / "lua", scripts)
    use_bridge = "true" if a.bridge else "false"
    code = (source / (name + ".lua")).read_text(encoding="utf8")
    (scripts / "main.lua").write_text("local WITH_BRIDGE = " + use_bridge + "\n" + code, encoding="utf8")
    subprocess.run([a.esbuild, str(source / (name + ".ts")), "--format=iife", "--global-name=__uxEntry",
                    "--bundle", "--target=es2020", "--platform=neutral", "--log-level=error",
                    "--define:WITH_BRIDGE=" + use_bridge, "--outfile=" + str(scripts / "main.js")], check=True)
    failed = []
    for entry in ("main.js", "main.lua"):
        timeout = a.timeout if a.live else 1
        result = subprocess.run([str(root / exe.name), entry, "-project=" + str(project), "-pp", str(exe.parent),
                                 "-graphicsheadless", "-timeout=" + str(timeout), "-exit-on-script-error"],
                                cwd=root, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=timeout+35)
        out = result.stdout.decode("utf8", "replace")
        print(name, entry, "bridge=" + use_bridge, "exit", result.returncode)
        for line in out.splitlines():
            if any(k in line for k in (success, "SDK_TEST", "ERROR", "main.js:", "main.lua:")):
                print(re.sub(r"\d{16,}", "[private]", line[:300]))
        if result.returncode or success not in out:
            failed.append(entry)
    if failed:
        raise SystemExit("Failed: " + ", ".join(failed))
