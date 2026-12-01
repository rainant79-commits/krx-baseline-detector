"""지표 사전계산: 파라미터와 무관한 값만 계산한다 (신호·점수는 web/js/engine.js 전용).

- MA20/60/120/240 (종가 단순이동평균, 이력 부족 구간은 NaN)
- va20: 직전 20일 평균 거래량 (오늘 제외)
- ma{L}_l5: 5거래일 전 MA값 (기울기 계산용)

거래정지(halted) 일은 이동평균·평균거래량 계산에서 제외하고, 그 날의 값은 직전 값을 이어 쓴다.
실행: python -m pipeline.features
"""
from __future__ import annotations

import sys

import numpy as np
import pandas as pd

from . import config as C


def _features_one(g: pd.DataFrame) -> pd.DataFrame:
    g = g.sort_values("date")
    live = g[~g["halted"]]
    out = pd.DataFrame(index=g.index)
    for L in C.MA_WINDOWS:
        ma = live["close"].rolling(L, min_periods=L).mean()
        out[f"ma{L}"] = ma.reindex(g.index).ffill()
    va = live["volume"].shift(1).rolling(C.VOLUME_AVG_DAYS, min_periods=C.VOLUME_AVG_DAYS).mean()
    out["va20"] = va.reindex(g.index).ffill()
    for L in C.MA_WINDOWS:
        out[f"ma{L}_l5"] = out[f"ma{L}"].shift(C.SLOPE_DAYS)
    return out


def compute_features(clean: pd.DataFrame) -> pd.DataFrame:
    df = clean.sort_values(["code", "date"]).reset_index(drop=True)
    parts = [_features_one(g) for _, g in df.groupby("code", sort=False)]
    feat = pd.concat(parts).sort_index()
    out = pd.concat([df[["date", "code"]], feat], axis=1)
    cols = [c for c in out.columns if c not in ("date", "code")]
    out[cols] = out[cols].astype("float64")
    return out


def main() -> int:
    if not C.CLEAN_OHLCV_PATH.exists():
        print(f"입력 없음: {C.CLEAN_OHLCV_PATH} (먼저 python -m pipeline.clean 실행)")
        return 1
    clean = pd.read_parquet(C.CLEAN_OHLCV_PATH)
    feat = compute_features(clean)
    C.DATA_CLEAN.mkdir(parents=True, exist_ok=True)
    feat.to_parquet(C.FEATURES_PATH, index=False)
    last = feat[feat["date"] == feat["date"].max()]
    print(f"저장: {C.FEATURES_PATH} ({len(feat):,}행)")
    print(f"최근일 {last['date'].iloc[0].date()} MA240 계산 가능 종목: "
          f"{int(last['ma240'].notna().sum())}/{len(last)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
