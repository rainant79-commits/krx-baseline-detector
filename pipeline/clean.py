"""원시 일봉 정제: 수정주가, 거래정지·상하한가·유니버스 플래그.

실행: python -m pipeline.clean   (입력 data/raw/ohlcv_raw.parquet)

가정: KRX 일별 시세는 수정주가가 아니다. 상장주식수(listed_shares)가 바뀐 날에
종가가 반대 방향으로 비례해 움직였으면 분할·병합·무상증자로 보고 과거 가격·거래량을 조정한다.
비율이 애매하면(유상증자 등) 조정하지 않고 'flagged'로만 기록한다.
상장폐지 종목은 마지막 거래일까지 그대로 유지한다(생존편향 방지).
"""
from __future__ import annotations

import sys

import numpy as np
import pandas as pd

from . import config as C

PRICE_COLS = ["open", "high", "low", "close"]


def detect_corporate_actions(df: pd.DataFrame) -> pd.DataFrame:
    """주식수 변화 + 종가 갭으로 기업 이벤트 후보를 찾는다."""
    d = df.sort_values(["code", "date"])
    g = d.groupby("code", sort=False)
    prev_sh = g["listed_shares"].shift()
    prev_close = g["close"].shift()
    ok = prev_sh.notna() & prev_close.notna() & (prev_close > 0)
    ratio = d["listed_shares"] / prev_sh
    gap = d["close"] / prev_close
    hit = ok & ((ratio - 1).abs() >= C.MIN_SHARE_CHANGE)
    ev = d.loc[hit, ["code", "name", "date"]].copy()
    ev["shares_ratio"] = ratio[hit]
    ev["price_gap"] = gap[hit]
    ln_r, ln_g = np.log(ev["shares_ratio"]), np.log(ev["price_gap"])
    adjustable = (
        ((ev["price_gap"] * ev["shares_ratio"] - 1).abs() <= C.ADJUST_TOL)
        & (ln_r * ln_g < 0)
        & (ln_g.abs() >= C.ADJUST_GAP_SHARE * ln_r.abs())
    )
    ev["type"] = np.where(ev["shares_ratio"] > 1, "분할·무상증자 후보", "병합 후보")
    ev["action"] = np.where(adjustable, "adjusted", "flagged")
    ev["factor"] = np.where(adjustable, 1.0 / ev["shares_ratio"], 1.0)   # 과거 가격에 곱할 값
    return ev.reset_index(drop=True)


def apply_adjustments(df: pd.DataFrame, events: pd.DataFrame) -> pd.DataFrame:
    """adjusted 이벤트 이전의 OHLC·거래량을 역산 조정. 원 종가는 close_raw에 보존."""
    out = df.sort_values(["code", "date"]).reset_index(drop=True)
    out["close_raw"] = out["close"]
    factor = np.ones(len(out))
    for e in events[events["action"] == "adjusted"].itertuples():
        mask = ((out["code"] == e.code) & (out["date"] < e.date)).to_numpy()
        factor[mask] *= e.factor
    out["adj_factor"] = factor
    for col in PRICE_COLS:
        out[col] = out[col].astype("float64") * factor
    out["volume"] = np.round(out["volume"] / factor).astype("int64")
    return out


def add_flags(df: pd.DataFrame) -> pd.DataFrame:
    out = df
    out["halted"] = out["volume"] == 0
    ret = out.groupby("code", sort=False)["close"].pct_change()
    out["ret"] = ret
    out["limit_up"] = ret >= C.LIMIT_MOVE
    out["limit_down"] = ret <= -C.LIMIT_MOVE
    name = out["name"].astype(str)
    out["is_preferred"] = out["code"].str.contains(C.PREFERRED_CODE_REGEX, regex=True) | \
        name.str.contains(C.PREFERRED_NAME_REGEX, regex=True)
    out["is_spac"] = name.str.contains(C.SPAC_NAME_REGEX, regex=True)
    out["is_etf"] = name.str.contains(C.ETF_NAME_REGEX, regex=True)
    out["is_etn"] = name.str.contains(C.ETN_NAME_REGEX, regex=True)
    out["is_reit"] = name.str.contains(C.REIT_NAME_REGEX, regex=True)
    out["exclude"] = out[["is_preferred", "is_spac", "is_etf", "is_etn", "is_reit"]].any(axis=1)
    return out


def clean(raw: pd.DataFrame) -> tuple[pd.DataFrame, pd.DataFrame]:
    """(정제 데이터, 기업 이벤트 표)."""
    events = detect_corporate_actions(raw)
    adj = apply_adjustments(raw, events)
    return add_flags(adj), events


def summarize(df: pd.DataFrame, events: pd.DataFrame) -> dict:
    flag_cols = ["is_preferred", "is_spac", "is_etf", "is_etn", "is_reit", "exclude"]
    per_code = df.groupby("code")[flag_cols].any()
    return {
        "events_total": len(events),
        "events_adjusted": int((events["action"] == "adjusted").sum()),
        "events_flagged": int((events["action"] == "flagged").sum()),
        "excluded_by_flag": {c: int(per_code[c].sum()) for c in flag_cols},
        "halted_days": int(df["halted"].sum()),
        "limit_up_days": int(df["limit_up"].sum()),
        "limit_down_days": int(df["limit_down"].sum()),
        "stocks": int(df["code"].nunique()),
        "rows": len(df),
    }


def main() -> int:
    if not C.RAW_COMBINED_PATH.exists():
        print(f"입력 없음: {C.RAW_COMBINED_PATH} (먼저 python -m pipeline.collect 실행)")
        return 1
    raw = pd.read_parquet(C.RAW_COMBINED_PATH)
    df, events = clean(raw)
    C.DATA_CLEAN.mkdir(parents=True, exist_ok=True)
    df.to_parquet(C.CLEAN_OHLCV_PATH, index=False)
    events.to_csv(C.CORPORATE_ACTIONS_PATH, index=False, encoding="utf-8-sig")
    s = summarize(df, events)
    print(f"저장: {C.CLEAN_OHLCV_PATH} ({s['rows']:,}행, {s['stocks']}종목)")
    print(f"기업 이벤트: {s['events_total']}건 (조정 {s['events_adjusted']}, 플래그만 {s['events_flagged']})"
          f" → {C.CORPORATE_ACTIONS_PATH}")
    print("제외 플래그별 종목 수:", s["excluded_by_flag"])
    print(f"거래정지 일수: {s['halted_days']}, 상한가 {s['limit_up_days']}일, 하한가 {s['limit_down_days']}일")
    return 0


if __name__ == "__main__":
    sys.exit(main())
