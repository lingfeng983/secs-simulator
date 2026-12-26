#!/usr/bin/env python3
"""文档一致性门禁：活文档不能描述一个不存在的接口或已经下线的产物。

为什么需要它：手册里写过 `secs-sim-server-<版本>-linux.zip` + "目标机需 JDK"，
而实际上包早就换成自包含的 `secs-sim-<版本>-linux-<arch>.tar.gz`、目标机不需要 JDK。
用户照着文档去找文件、装 JDK，找不到还以为是发布漏了——这类错误只有人读到才会发现。

检查三件事：

1. 活文档里提到的每个完整 `/api/...` 路径都必须在 openapi.yaml 里存在
   （带 `...` 的缩写写法跳过：那是表格里的省略，无法逐字核对）。
2. 活文档不能提到已下线的产物名（`secs-sim-server-*`、`*-linux.zip`），
   也不能说目标机需要 JDK。
3. 根 README 必须写出当前的两种产物名形态——改了包名却忘了改文档时这里会红。

历史发版说明（`docs/reports/`）与决策记录（`docs/adr/`）不在检查范围内：
它们记录的是当时的状态，只追加不改写（ADR-0011 记的端点后来就改过名，
拿今天的 openapi 去核它只会逼人改历史）。
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OPENAPI = ROOT / "secs-simulator-service" / "scripts" / "openapi.yaml"

# 活文档：根 README、文档索引与指南。发版说明与 ADR 是"当时的状态"，
# 只追加不改写（ADR-0011 记的端点后来就改过名），不参与接口与产物名核对。
LIVE_DOC_DIRS = ["docs/guides"]
LIVE_DOC_FILES = ["README.md", "docs/README.md"]

# openapi.yaml 里 path 的形状：两格缩进、以 / 开头、以冒号结尾
PATH_KEY = re.compile(r"^  (/[^:\s]+):\s*$", re.MULTILINE)

# 反引号里的路径（含方法前缀的整段，如 `GET/PUT /api/v1/log-level`）
BACKTICK = re.compile(r"`([^`\n]+)`")

# 只是版本前缀、不是端点：文档里写 "/api/v1 是 2.x 时代的接口" 这种不算
PREFIX_ONLY = {"/api", "/api/v1", "/api/v2"}

# 下线产物与过时说法
RETIRED = [
    (re.compile(r"secs-sim-server"), "已下线的产物名 secs-sim-server-*"),
    (re.compile(r"-linux\.zip"), "已下线的包形态 *-linux.zip"),
    (re.compile(r"目标机(?:需|需要)\s*JDK"), "过时说法：目标机需要 JDK（现在的包是自包含可执行文件）"),
]

# README 里必须出现的当前产物名
REQUIRED_IN_README = [
    "secs-sim-<版本>-linux-<arch>.tar.gz",
    "SECS Simulator_<版本>_x64-setup.exe",
]


def openapi_paths() -> set[str]:
    """openapi.yaml 里的全部 path（占位符规整成 {}，便于与文档比对）。"""
    text = OPENAPI.read_text(encoding="utf-8")
    return {normalize(match.group(1)) for match in PATH_KEY.finditer(text)}


def normalize(path: str) -> str:
    """规整路径：去掉查询串与尾部标点，占位符统一成 {}。"""
    path = path.split("?", 1)[0]
    path = path.rstrip("，。；、：)）】」』\"'` ")
    path = re.sub(r"\{[^}]*\}", "{}", path)
    if len(path) > 1:
        path = path.rstrip("/")
    return path


def doc_paths(text: str) -> dict[str, str]:
    """文档里提到的完整 API 路径：规整后的路径 → 原文（报告时用）。

    带 `...` 的缩写写法与只有版本前缀的写法跳过。
    """
    found: dict[str, str] = {}
    for block in BACKTICK.findall(text):
        for token in block.split():
            if "/api/" not in token and not token.startswith("/api/"):
                continue
            start = token.find("/api/")
            candidate = token[start:]
            if "..." in candidate or "*" in candidate:
                continue
            normalized = normalize(candidate)
            if normalized in PREFIX_ONLY:
                continue
            found.setdefault(normalized, candidate)
    return found


def live_docs() -> list[Path]:
    files = [ROOT / name for name in LIVE_DOC_FILES]
    for directory in LIVE_DOC_DIRS:
        files.extend(sorted((ROOT / directory).glob("*.md")))
    return [path for path in files if path.is_file()]


def main() -> int:
    problems: list[str] = []
    known = openapi_paths()
    checked_paths = 0

    for path in live_docs():
        text = path.read_text(encoding="utf-8")
        rel = path.relative_to(ROOT).as_posix()

        for mentioned, raw in sorted(doc_paths(text).items()):
            checked_paths += 1
            if mentioned not in known:
                problems.append(f"{rel}: 文档里的接口在 openapi.yaml 里不存在: {raw}")

        for pattern, reason in RETIRED:
            for match in pattern.finditer(text):
                line = text.count("\n", 0, match.start()) + 1
                problems.append(f"{rel}:{line}: {reason}: {match.group(0)}")

    readme = (ROOT / "README.md").read_text(encoding="utf-8")
    for required in REQUIRED_IN_README:
        if required not in readme:
            problems.append(f"README.md: 缺少当前产物名 {required}")

    if problems:
        print("文档一致性检查失败：", file=sys.stderr)
        for problem in problems:
            print(f"  {problem}", file=sys.stderr)
        print("", file=sys.stderr)
        print("改法：文档跟着代码与 openapi.yaml 走；历史发版说明不改。", file=sys.stderr)
        return 1

    print(
        f"文档一致性检查通过：{len(live_docs())} 个活文档 / "
        f"{checked_paths} 处接口引用 / {len(known)} 条 openapi path"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
