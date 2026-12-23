#!/usr/bin/env python3
"""覆盖率下限护栏（按模块行覆盖，只升不降）。

mvn test 之后各模块会产出 <module>/target/site/jacoco/jacoco.csv。
这里把行覆盖率与 scripts/coverage-baseline.json 里的基线比较：
低于 基线 - tolerance 就失败，防止核心模块（尤其 secs-runtime）的覆盖被悄悄稀释。

基线只升不降：补了测试、覆盖率提高后，请顺手把 baseline 调高到新的水位。
用法：python scripts/check-coverage.py [--print]
"""
from __future__ import annotations

import csv
import json
import sys
from pathlib import Path

SERVICE = Path(__file__).resolve().parent.parent
BASELINE = Path(__file__).resolve().parent / "coverage-baseline.json"
MODULES = [
    "secs-json",
    "secs-protocol",
    "secs-core",
    "secs-store",
    "secs-app",
    "secs-api-http",
    "secs-runtime",
    "secs-cli",
]


def line_ratio(path: Path) -> float | None:
    if not path.exists():
        return None
    covered = 0
    total = 0
    with path.open(encoding="utf-8", newline="") as handle:
        for row in csv.DictReader(handle):
            covered += int(row["LINE_COVERED"])
            total += int(row["LINE_COVERED"]) + int(row["LINE_MISSED"])
    return 100.0 * covered / total if total else None


def main() -> int:
    config = json.loads(BASELINE.read_text(encoding="utf-8"))
    tolerance = float(config.get("tolerance", 0.2))
    expected = config["modules"]
    failures: list[str] = []
    tot_covered = 0
    tot_all = 0

    print(f"{'模块':<16}{'当前行覆盖':>10}{'基线':>10}{'容差':>8}")
    for module in MODULES:
        csv_path = SERVICE / module / "target/site/jacoco/jacoco.csv"
        ratio = line_ratio(csv_path)
        if ratio is None:
            failures.append(f"{module}: 缺少 {csv_path.relative_to(SERVICE)}（先跑 mvn -B test）")
            continue
        # 汇总总覆盖率
        with csv_path.open(encoding="utf-8", newline="") as handle:
            for row in csv.DictReader(handle):
                tot_covered += int(row["LINE_COVERED"])
                tot_all += int(row["LINE_COVERED"]) + int(row["LINE_MISSED"])
        floor = float(expected.get(module, 0.0))
        print(f"{module:<16}{ratio:>9.1f}%{floor:>9.1f}%{tolerance:>8.1f}")
        if ratio + tolerance < floor:
            failures.append(f"{module}: 行覆盖 {ratio:.1f}% 低于基线 {floor:.1f}%（容差 {tolerance}）")

    overall = 100.0 * tot_covered / tot_all if tot_all else 0.0
    overall_floor = float(config.get("overall", 0.0))
    print(f"{'合计':<16}{overall:>9.1f}%{overall_floor:>9.1f}%{tolerance:>8.1f}")
    if overall + tolerance < overall_floor:
        failures.append(f"合计: 行覆盖 {overall:.1f}% 低于基线 {overall_floor:.1f}%")

    if failures:
        for failure in failures:
            print(f"覆盖率回归：{failure}", file=sys.stderr)
        return 1
    print("覆盖率基线通过（只升不降；补测后请同步调高 scripts/coverage-baseline.json）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
