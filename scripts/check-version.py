#!/usr/bin/env python3
"""版本号一致性校验（单一来源：secs-simulator-service/pom.xml 顶层 project/version）。

必须相等的 16 处：
  1-9. 根 POM + 8 个模块 POM 的 project/version
  10.  secs-runtime BuildInfo.VERSION
  11-12. secs-simulator-ui / secs-simulator-gui 的 package.json
  13-14. 两个 package-lock.json（顶层 version 与 packages[""].version）
  15.  secs-simulator-gui/src-tauri/tauri.conf.json
  16.  secs-simulator-gui/src-tauri/Cargo.toml 与 Cargo.lock 中 secs-sim-gui 的版本

用法：python scripts/check-version.py [--print]
退出码 0 表示全部一致，1 表示有漂移。
"""
from __future__ import annotations

import json
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SERVICE = ROOT / "secs-simulator-service"
UI = ROOT / "secs-simulator-ui"
GUI = ROOT / "secs-simulator-gui"

POM_NS = "{http://maven.apache.org/POM/4.0.0}"


def pom_version(path: Path) -> str:
    root = ET.parse(path).getroot()
    node = root.find(f"{POM_NS}version")
    if node is None:
        node = root.find("version")
    if node is None:
        # 模块 POM 继承父 POM 的版本：读 <parent><version>
        node = root.find(f"{POM_NS}parent/{POM_NS}version")
    if node is None:
        node = root.find("parent/version")
    if node is None or not (node.text or "").strip():
        raise SystemExit(f"无法从 {path} 读到顶层 project/version 或 parent/version")
    return node.text.strip()


def main() -> int:
    version = pom_version(SERVICE / "pom.xml")
    failures: list[str] = []
    checked = 0

    def check(label: str, actual: str) -> None:
        nonlocal checked
        checked += 1
        if actual != version:
            failures.append(f"{label}: 期望 {version}，实际 {actual!r}")

    for pom in sorted(SERVICE.glob("secs-*/pom.xml")):
        check(str(pom.relative_to(ROOT)), pom_version(pom))
    check("secs-simulator-service/pom.xml", version)

    build_info = SERVICE / "secs-runtime/src/main/java/com/shimizukenta/secssim/runtime/BuildInfo.java"
    match = re.search(r'VERSION\s*=\s*"([^"]+)"', build_info.read_text(encoding="utf-8"))
    check(str(build_info.relative_to(ROOT)), match.group(1) if match else "<missing>")

    for pkg in (UI / "package.json", GUI / "package.json"):
        check(str(pkg.relative_to(ROOT)), json.loads(pkg.read_text(encoding="utf-8")).get("version", "<missing>"))

    for lock in (UI / "package-lock.json", GUI / "package-lock.json"):
        data = json.loads(lock.read_text(encoding="utf-8"))
        check(str(lock.relative_to(ROOT)), data.get("version", "<missing>"))
        check(f"{lock.relative_to(ROOT)}#packages[''].version", data.get("packages", {}).get("", {}).get("version", "<missing>"))

    conf = GUI / "src-tauri/tauri.conf.json"
    check(str(conf.relative_to(ROOT)), json.loads(conf.read_text(encoding="utf-8")).get("version", "<missing>"))

    cargo_toml = GUI / "src-tauri/Cargo.toml"
    match = re.search(r'(?m)^version\s*=\s*"([^"]+)"', cargo_toml.read_text(encoding="utf-8"))
    check(str(cargo_toml.relative_to(ROOT)), match.group(1) if match else "<missing>")

    cargo_lock = GUI / "src-tauri/Cargo.lock"
    lock_text = cargo_lock.read_text(encoding="utf-8")
    match = re.search(r'(?ms)^name\s*=\s*"secs-sim-gui"\s*\nversion\s*=\s*"([^"]+)"', lock_text)
    check(f"{cargo_lock.relative_to(ROOT)}#secs-sim-gui", match.group(1) if match else "<missing>")

    if failures:
        for failure in failures:
            print(f"版本不一致：{failure}", file=sys.stderr)
        return 1
    print(f"版本号一致（16 个同步点 / {checked} 个版本声明）：{version}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
