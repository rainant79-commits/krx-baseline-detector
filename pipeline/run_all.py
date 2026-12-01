"""전체 배치: collect → clean → features → build_snapshot.

실행: python -m pipeline.run_all [--mock] [--start YYYY-MM-DD] [--end YYYY-MM-DD]
키(KRX_API_KEY)가 없으면 collect 가 자동으로 모의 데이터로 대체한다.
"""
from __future__ import annotations

import argparse
import os
import sys

from . import build_snapshot, clean, collect, config as C, features


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--mock", action="store_true")
    ap.add_argument("--start", default=C.MOCK_START)
    ap.add_argument("--end", default=C.MOCK_END)
    args = ap.parse_args(argv)

    use_mock = args.mock or not os.environ.get(C.KRX_API_KEY_ENV)
    steps = [
        ("collect", lambda: collect.main(["--start", args.start, "--end", args.end] + (["--mock"] if use_mock else []))),
        ("clean", clean.main),
        ("features", features.main),
        ("build_snapshot", lambda: build_snapshot.main(["--mock"] if use_mock else [])),
    ]
    for name, fn in steps:
        print(f"\n=== {name} ===")
        rc = fn()
        if rc:
            print(f"{name} 실패(코드 {rc}) — 중단. web/data 의 이전 스냅샷은 유지됩니다.")
            return rc
    return 0


if __name__ == "__main__":
    sys.exit(main())
