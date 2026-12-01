"""브라우저가 읽을 JSON 스냅샷 생성 → web/data/

구성 (근거는 docs/decisions.md 'Stage 5'):
  meta.json            기준일·소스·버전·거래일 목록·종목 마스터   (첫 화면 로드)
  latest.json          전 종목 최근 N일(기본 7일) 지표 — 최근일 탐지에 충분     (첫 화면 로드)
  series/shard-NNN.json 종목 50개씩 묶은 전체 이력 — 종목 상세·기준일 변경·백테스트 때 지연 로드

값: 가격·거래량은 정수(조정 가격은 소수 2자리), MA는 소수 2자리. 결측은 null.
실행: python -m pipeline.build_snapshot [--mock]
"""
from __future__ import annotations

import argparse
import json
import shutil
import sys
from datetime import datetime, timezone, timedelta
from pathlib import Path

import numpy as np
import pandas as pd

from . import config as C

# JSON 키 ← (정제/지표 컬럼, 소수 자리)
FIELDS = [
    ("o", "open", 2), ("h", "high", 2), ("l", "low", 2), ("c", "close", 2),
    ("v", "volume", 0), ("va", "va20", 0),
    ("m20", "ma20", 2), ("m60", "ma60", 2), ("m120", "ma120", 2), ("m240", "ma240", 2),
]
EXCLUDE_LETTERS = [("is_preferred", "P"), ("is_spac", "S"), ("is_etf", "E"), ("is_etn", "N"), ("is_reit", "R")]


def _num_list(arr: np.ndarray, decimals: int) -> list:
    out = []
    for x in arr:
        if x != x:                      # NaN
            out.append(None)
        elif decimals == 0:
            out.append(int(round(x)))
        else:
            r = round(float(x), decimals)
            out.append(int(r) if r == int(r) else r)
    return out


def _dump(obj, path: Path) -> int:
    path.parent.mkdir(parents=True, exist_ok=True)
    data = json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    path.write_bytes(data)
    return len(data)


def build(clean: pd.DataFrame, feat: pd.DataFrame, out_dir: Path = C.WEB_DATA, *,
          source: str = "mock", now: datetime | None = None) -> dict:
    """스냅샷을 out_dir 에 쓰고 파일별 크기를 반환한다."""
    out_dir = Path(out_dir)
    df = clean.merge(feat, on=["code", "date"], how="left").sort_values(["code", "date"])
    dates = sorted(df["date"].unique())
    date_idx = {d: i for i, d in enumerate(dates)}
    n_days = len(dates)
    iso = [pd.Timestamp(d).strftime("%Y-%m-%d") for d in dates]
    last_date = dates[-1]
    L = C.SNAPSHOT_LATEST_DAYS

    # 오래된 스냅샷 제거 (이전 shard 가 남지 않게)
    if (out_dir / "series").exists():
        shutil.rmtree(out_dir / "series")

    stocks, entries = [], {}
    for code, g in df.groupby("code", sort=True):
        g = g.drop_duplicates("date")
        s = date_idx[g["date"].iloc[0]]
        e = date_idx[g["date"].iloc[-1]]
        full = g.set_index("date").reindex(dates[s:e + 1])
        entry = {"s": s}
        for key, col, nd in FIELDS:
            entry[key] = _num_list(full[col].to_numpy(dtype="float64"), nd)
        entries[code] = entry
        last = g.iloc[-1]
        ex = "".join(letter for col, letter in EXCLUDE_LETTERS if bool(last[col]))
        stocks.append({
            "code": code, "name": str(last["name"]), "market": str(last["market"]),
            "mcap": int(last["mcap"]), "ex": ex, "s": s, "e": e,
        })

    # 샤드
    codes = [s["code"] for s in stocks]
    n_shards = (len(codes) + C.SNAPSHOT_SHARD_SIZE - 1) // C.SNAPSHOT_SHARD_SIZE
    sizes = {}
    for i in range(n_shards):
        chunk = codes[i * C.SNAPSHOT_SHARD_SIZE:(i + 1) * C.SNAPSHOT_SHARD_SIZE]
        for c in chunk:
            stocks[codes.index(c)]["shard"] = i
        sizes[f"series/shard-{i:03d}.json"] = _dump({"stocks": {c: entries[c] for c in chunk}},
                                                    out_dir / "series" / f"shard-{i:03d}.json")

    # 최근 L일 묶음 (마지막 거래일에 거래 중인 종목만)
    w0 = max(0, n_days - L)
    latest = {}
    for c, ent in entries.items():
        st = next(x for x in stocks if x["code"] == c)
        if st["e"] != n_days - 1:
            continue
        lo = max(ent["s"], w0)
        sl = {"s": lo - w0}
        for key, _, _ in FIELDS:
            sl[key] = ent[key][lo - ent["s"]:]
        latest[c] = sl
    sizes["latest.json"] = _dump({"days": min(L, n_days), "t0": w0, "stocks": latest}, out_dir / "latest.json")

    kst = timezone(timedelta(hours=9))
    meta = {
        "version": C.SNAPSHOT_VERSION,
        "source": source,
        "asOf": iso[-1],
        "generatedAt": (now or datetime.now(kst)).isoformat(timespec="seconds"),
        "nDays": n_days,
        "latestDays": min(L, n_days),
        "shards": n_shards,
        "dates": iso,
        "stocks": stocks,
    }
    sizes["meta.json"] = _dump(meta, out_dir / "meta.json")
    return sizes


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--mock", action="store_true", help="meta.source 를 mock 으로 기록")
    args = ap.parse_args(argv)
    for p in (C.CLEAN_OHLCV_PATH, C.FEATURES_PATH):
        if not p.exists():
            print(f"입력 없음: {p} (clean → features 먼저 실행)")
            return 1
    clean = pd.read_parquet(C.CLEAN_OHLCV_PATH)
    feat = pd.read_parquet(C.FEATURES_PATH)
    sizes = build(clean, feat, C.WEB_DATA, source="mock" if args.mock else "KRX Open API")
    first = sizes["meta.json"] + sizes["latest.json"]
    print(f"스냅샷 → {C.WEB_DATA}")
    for name, sz in sorted(sizes.items()):
        print(f"  {name:28s} {sz / 1024:9.1f} KB")
    print(f"첫 화면 로드(meta+latest): {first / 1024:.1f} KB (한도 {C.SNAPSHOT_FIRST_LOAD_MAX_BYTES // 1024} KB)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
