"""모의(mock) 일봉 데이터 생성기.

실데이터와 같은 스키마(config.SCHEMA_COLUMNS)로 KOSPI/KOSDAQ 가상 종목을 만든다.
시드가 같으면 결과가 항상 같다. 종목명은 '모의종목001' 형식의 가상 이름이다.

실행: python -m pipeline.mock
"""
from __future__ import annotations

import json
import math
import sys

import numpy as np
import pandas as pd

from . import config as C

# ── 호가단위 ────────────────────────────────────────────────────────────
_TICK_BOUNDS = ((2_000, 1), (5_000, 5), (20_000, 10), (50_000, 50),
                (200_000, 100), (500_000, 500))


def tick_size(price: float) -> int:
    """가격대별 호가단위: 2천 미만 1원 … 50만원 이상 1,000원."""
    for bound, tick in _TICK_BOUNDS:
        if price < bound:
            return tick
    return 1_000


def tick_round(price: float) -> int:
    t = tick_size(price)
    return int(math.floor(price / t + 0.5)) * t


def tick_floor(price: float) -> int:
    t = tick_size(price)
    return int(math.floor(price / t)) * t


def tick_ceil(price: float) -> int:
    t = tick_size(price)
    return int(math.ceil(price / t)) * t


# ── 거래일 ──────────────────────────────────────────────────────────────
def trading_days(start: str = C.MOCK_START, end: str = C.MOCK_END) -> pd.DatetimeIndex:
    days = pd.bdate_range(start, end)
    mmdd = days.strftime("%m-%d")
    return days[~np.isin(mmdd, C.MOCK_FIXED_HOLIDAYS)]


# ── 수익률·거래량 시나리오 주입 ─────────────────────────────────────────
def _inject(kind: str, d: int, r: np.ndarray, vm: np.ndarray, rng: np.random.Generator) -> None:
    """d번째 거래일 부근에 탐지가 일어나도록 수익률 r, 거래량 배수 vm을 수정한다."""
    n = len(r)

    def seg(a: int, b: int) -> slice:
        return slice(max(0, a), max(0, min(n, b)))

    if kind == "surge":          # 하락·횡보 후 거래량 동반 급등
        r[seg(d - int(rng.integers(25, 50)), d)] -= rng.uniform(0.001, 0.003)
        r[d] += rng.uniform(0.06, 0.12)
        vm[d] *= rng.uniform(2.5, 5.0)
        r[seg(d + 1, d + 10)] += rng.uniform(0.001, 0.004)
        vm[seg(d + 1, d + 4)] *= 1.5
    elif kind == "crash":        # 상승 후 거래량 동반 급락
        r[seg(d - int(rng.integers(25, 50)), d)] += rng.uniform(0.001, 0.003)
        r[d] -= rng.uniform(0.06, 0.15)
        vm[d] *= rng.uniform(2.5, 5.0)
        r[seg(d + 1, d + 10)] -= rng.uniform(0.001, 0.004)
        vm[seg(d + 1, d + 4)] *= 1.5
    elif kind == "reversal":     # 장기 하락 → 거래량 급증과 함께 추세 전환
        r[seg(d - 70, d)] -= 0.003
        r[seg(d, d + 90)] += 0.004
        vm[seg(d - 3, d + 3)] *= 2.0
        vm[d] *= 2.0
    elif kind == "limit_up":     # 상한가
        r[d] = 0.30
        vm[d] *= 6.0
    elif kind == "limit_down":   # 하한가
        r[d] = -0.30
        vm[d] *= 6.0
    else:  # pragma: no cover
        raise ValueError(kind)


def _market_factor(n: int, rng: np.random.Generator) -> np.ndarray:
    m = rng.normal(0.0, 0.009, n)
    i = 0
    while i < n:
        length = int(rng.integers(60, 180))
        m[i:i + length] += rng.choice([-0.0015, -0.0005, 0.0, 0.0005, 0.0010])
        i += length
    return m


def _stock_drift(n: int, rng: np.random.Generator) -> np.ndarray:
    d = np.zeros(n)
    i = 0
    while i < n:
        length = int(rng.integers(40, 160))
        d[i:i + length] = rng.normal(0.0, 0.0018)
        i += length
    return d


# ── 가격 경로 ───────────────────────────────────────────────────────────
def _build_prices(p0: float, r: np.ndarray, gap: np.ndarray, hu: np.ndarray,
                  hd: np.ndarray, scale: np.ndarray, halt: np.ndarray) -> np.ndarray:
    """종가→시가·고가·저가·종가를 호가단위·가격제한폭을 지켜 순차 생성. (n,4) int64."""
    n = len(r)
    out = np.zeros((n, 4), dtype=np.int64)
    prev = tick_round(p0)
    for i in range(n):
        # 액면분할: 기준가격이 분할 비율만큼 조정되어 제한폭의 기준이 된다
        ref = tick_round(prev * scale[i] / scale[i - 1]) if i > 0 and scale[i] != scale[i - 1] else prev
        if halt[i]:
            out[i] = (ref, ref, ref, ref)
            prev = ref
            continue
        rr = r[i]
        if ref < 1_500 and rr < 0:
            rr = -rr            # 동전주화 방지
        elif ref > 800_000 and rr > 0:
            rr = -rr
        hi = tick_floor(ref * (1 + C.PRICE_LIMIT))
        lo = max(tick_ceil(ref * (1 - C.PRICE_LIMIT)), 1)
        c = min(max(tick_round(ref * (1 + rr)), lo), hi)
        o = min(max(tick_round(ref * (1 + gap[i])), lo), hi)
        top, bot = max(o, c), min(o, c)
        h = min(max(top, tick_round(top * (1 + hu[i]))), hi)
        l = max(min(bot, tick_round(bot * (1 - hd[i]))), lo)
        out[i] = (o, h, l, c)
        prev = c
    return out


# ── 생성 ────────────────────────────────────────────────────────────────
def generate(seed: int = C.MOCK_SEED) -> tuple[pd.DataFrame, dict]:
    """모의 데이터와 특수 사건 메타(분할·신규상장·상장폐지·거래정지)를 반환한다."""
    rng = np.random.default_rng(seed)
    days = trading_days()
    n = len(days)
    m = _market_factor(n, rng)

    n_k, n_q = C.MOCK_N_KOSPI, C.MOCK_N_KOSDAQ
    specs = [("KOSPI", i) for i in range(n_k)] + [("KOSDAQ", j) for j in range(n_q)]
    total = len(specs)

    # 특수 종목 선정 (정해진 순서로 뽑아 재현성 유지)
    perm = rng.permutation(total)
    split_idx = int(perm[0])
    listing_idx = [int(perm[1]), int(perm[2])]
    delist_idx = int(perm[3])
    halt_idx = int(perm[4])
    rest = [int(x) for x in perm[5:]]

    # 최근일 탐지 보장용 시나리오 (최근 3거래일 이내)
    forced: dict[int, list[tuple[str, int]]] = {}
    pool = list(rng.permutation(rest))
    plan = [("surge", 14), ("crash", 14), ("reversal", 6)]
    for kind, cnt in plan:
        for _ in range(cnt):
            idx = int(pool.pop())
            forced.setdefault(idx, []).append((kind, n - 1 - int(rng.integers(0, 3))))

    split_day = int(n * 0.55)
    delist_day = n - 200
    halt_start = int(n * 0.6)
    halt_len = 5

    meta: dict = {"seed": seed, "n_days": n, "new_listings": [], "halts": []}
    frames = []

    for k, (market, num) in enumerate(specs):
        code = f"{(num + 1) * 10:06d}" if market == "KOSPI" else f"{200_000 + (num + 1) * 10:06d}"
        name = f"모의종목{k + 1:03d}"
        kosdaq = market == "KOSDAQ"

        sigma = rng.uniform(0.020, 0.032) if kosdaq else rng.uniform(0.012, 0.020)
        beta = rng.normal(1.15, 0.25) if kosdaq else rng.normal(1.0, 0.2)
        idio = rng.standard_t(4, n) / math.sqrt(2.0) * sigma
        r = beta * m + idio + _stock_drift(n, rng)
        vm = np.ones(n)

        # 일반 시나리오: 약 절반의 종목에 2~4건
        if k not in (split_idx, *listing_idx, delist_idx, halt_idx) and rng.random() < 0.5:
            for _ in range(int(rng.integers(2, 5))):
                kind = str(rng.choice(["surge", "crash", "reversal", "surge", "crash"]))
                _inject(kind, int(rng.integers(80, n - 3)), r, vm, rng)
        for kind, d in forced.get(k, []):
            _inject(kind, d, r, vm, rng)
        if k in rest[:4]:  # 상·하한가 표본 (Stage 3 플래그 검증용)
            _inject("limit_up", int(rng.integers(100, n - 3)), r, vm, rng)
        if k in rest[4:8]:
            _inject("limit_down", int(rng.integers(100, n - 3)), r, vm, rng)

        # 시작가·발행주식수
        p0 = float(np.clip(rng.lognormal(math.log(20_000), 0.9), 2_500, 400_000))
        shares0 = int(math.exp(rng.uniform(math.log(2e7), math.log(5e8)))) if not kosdaq \
            else int(math.exp(rng.uniform(math.log(5e6), math.log(1.5e8))))
        shares0 = max(shares0 // 1000 * 1000, 1000)

        scale = np.ones(n)
        shares = np.full(n, shares0, dtype=np.int64)
        if k == split_idx:
            p0 *= C.MOCK_SPLIT_RATIO * 2   # 분할 전 고가주
            scale[split_day:] = 1.0 / C.MOCK_SPLIT_RATIO
            shares[split_day:] = shares0 * C.MOCK_SPLIT_RATIO
        if k == delist_idx:
            r[delist_day - 60:delist_day + 1] -= 0.004       # 부실화
            vm[delist_day - 3:delist_day + 1] *= 3.0
        halt = np.zeros(n, dtype=bool)
        if k == halt_idx:
            halt[halt_start:halt_start + halt_len] = True

        gap = rng.normal(0.0, sigma * 0.35, n)
        hu = np.abs(rng.normal(0.0, sigma * 0.4, n))
        hd = np.abs(rng.normal(0.0, sigma * 0.4, n))
        ohlc = _build_prices(p0, r, gap, hu, hd, scale, halt)

        turnover = rng.uniform(0.002, 0.012)
        vol = shares * turnover * np.exp(rng.normal(0.0, 0.4, n)) * (1.0 + 6.0 * np.abs(r)) * vm
        volume = np.maximum(vol.astype(np.int64), 1)
        volume[halt] = 0
        avg_px = ohlc.mean(axis=1)
        value = (volume * avg_px).astype(np.int64)

        df = pd.DataFrame({
            "date": days,
            "code": code,
            "name": name,
            "market": market,
            "open": ohlc[:, 0], "high": ohlc[:, 1], "low": ohlc[:, 2], "close": ohlc[:, 3],
            "volume": volume,
            "value": value,
            "mcap": ohlc[:, 3] * shares,
            "listed_shares": shares,
        })

        if k in listing_idx:
            df = df.iloc[n - C.MOCK_NEW_LISTING_DAYS:]
            meta["new_listings"].append({"code": code, "first_date": str(df["date"].iloc[0].date()),
                                         "days": len(df)})
        if k == delist_idx:
            df = df.iloc[:delist_day + 1]
            meta["delisted"] = {"code": code, "last_date": str(df["date"].iloc[-1].date())}
        if k == split_idx:
            meta["split"] = {"code": code, "date": str(days[split_day].date()),
                             "ratio": C.MOCK_SPLIT_RATIO}
        if k == halt_idx:
            meta["halts"].append({"code": code, "start": str(days[halt_start].date()),
                                  "days": halt_len})
        frames.append(df)

    out = pd.concat(frames, ignore_index=True)
    out["date"] = pd.to_datetime(out["date"]).astype("datetime64[ns]")
    out = out[C.SCHEMA_COLUMNS].sort_values(["date", "code"]).reset_index(drop=True)
    return out, meta


def summarize(df: pd.DataFrame) -> dict:
    """종목 수, 거래일 수, 시장별 평균 일간 변동성(종가 수익률 표준편차의 종목 평균)."""
    d = df.sort_values(["code", "date"]).copy()
    d["ret"] = d.groupby("code")["close"].pct_change()
    shares_chg = d.groupby("code")["listed_shares"].diff().fillna(0) != 0
    d = d[~shares_chg & d["ret"].notna() & (d["volume"] > 0)]
    vol = d.groupby(["market", "code"])["ret"].std().groupby("market").mean()
    return {
        "stocks": int(df["code"].nunique()),
        "stocks_by_market": df.groupby("market")["code"].nunique().to_dict(),
        "days": int(df["date"].nunique()),
        "rows": len(df),
        "start": str(df["date"].min().date()),
        "end": str(df["date"].max().date()),
        "daily_vol": {k: float(v) for k, v in vol.items()},
    }


def main() -> int:
    df, meta = generate()
    C.DATA_RAW.mkdir(parents=True, exist_ok=True)
    df.to_parquet(C.MOCK_OHLCV_PATH, index=False)
    C.MOCK_META_PATH.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    s = summarize(df)
    print(f"저장: {C.MOCK_OHLCV_PATH}")
    print(f"종목 수: {s['stocks']} {s['stocks_by_market']}")
    print(f"거래일 수: {s['days']} ({s['start']} ~ {s['end']}), 행 수: {s['rows']:,}")
    for mk, v in s["daily_vol"].items():
        print(f"평균 일간 변동성 {mk}: {v * 100:.2f}%")
    return 0


if __name__ == "__main__":
    sys.exit(main())
