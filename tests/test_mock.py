import json

import numpy as np
import pandas as pd
import pytest

from pipeline import config as C
from pipeline import mock


@pytest.fixture(scope="module")
def generated():
    return mock.generate()


@pytest.fixture(scope="module")
def df(generated):
    return generated[0]


@pytest.fixture(scope="module")
def meta(generated):
    return generated[1]


def test_schema(df):
    assert list(df.columns) == C.SCHEMA_COLUMNS
    assert str(df["date"].dtype) == "datetime64[ns]"
    for col in ["open", "high", "low", "close", "volume", "value", "mcap", "listed_shares"]:
        assert df[col].dtype == np.int64, col
    assert set(df["market"]) == set(C.MARKETS)


def test_no_missing(df):
    assert not df.isna().any().any()
    assert (df[["open", "high", "low", "close", "mcap", "listed_shares"]] > 0).all().all()
    assert (df["volume"] >= 0).all() and (df["value"] >= 0).all()


def test_universe_size_and_names(df):
    counts = df.groupby("market")["code"].nunique()
    assert counts["KOSPI"] == C.MOCK_N_KOSPI
    assert counts["KOSDAQ"] == C.MOCK_N_KOSDAQ
    assert df["name"].str.fullmatch(r"모의종목\d{3}").all()
    assert df.groupby("code")["name"].nunique().max() == 1


def test_ohlc_consistency(df):
    assert (df["high"] >= df[["open", "close"]].max(axis=1)).all()
    assert (df["low"] <= df[["open", "close"]].min(axis=1)).all()
    assert (df["high"] >= df["low"]).all()


def test_tick_size_multiples(df):
    for col in ["open", "high", "low", "close"]:
        ticks = df[col].map(mock.tick_size)
        assert (df[col] % ticks == 0).all(), col


def test_tick_size_table():
    assert mock.tick_size(1_999) == 1
    assert mock.tick_size(2_000) == 5
    assert mock.tick_size(5_000) == 10
    assert mock.tick_size(20_000) == 50
    assert mock.tick_size(50_000) == 100
    assert mock.tick_size(200_000) == 500
    assert mock.tick_size(500_000) == 1_000


def test_price_limit(df):
    d = df.sort_values(["code", "date"])
    g = d.groupby("code")
    split_day = g["listed_shares"].diff().fillna(0) != 0   # 액면분할일은 기준가 조정
    prev = g["close"].shift()
    ok = prev.notna() & ~split_day
    for col in ["open", "high", "low", "close"]:
        chg = (d.loc[ok, col] / prev[ok] - 1).abs()
        assert (chg <= C.PRICE_LIMIT + 1e-9).all(), col


def test_split_event(df, meta):
    sp = meta["split"]
    d = df[df["code"] == sp["code"]].sort_values("date").reset_index(drop=True)
    idx = d.index[d["date"] == pd.Timestamp(sp["date"])][0]
    ratio = sp["ratio"]
    assert d.loc[idx, "listed_shares"] == d.loc[idx - 1, "listed_shares"] * ratio
    # 종가 갭이 분할 비율 부근 (미분할 가격과 비교)
    assert d.loc[idx, "close"] / d.loc[idx - 1, "close"] < 0.5
    # 시가총액은 분할 전후 연속
    jump = d.loc[idx, "mcap"] / d.loc[idx - 1, "mcap"]
    assert 0.6 < jump < 1.5


def test_new_listings(df, meta):
    assert len(meta["new_listings"]) == 2
    last = df["date"].max()
    for nl in meta["new_listings"]:
        d = df[df["code"] == nl["code"]]
        assert len(d) == C.MOCK_NEW_LISTING_DAYS
        assert d["date"].max() == last


def test_delisting(df, meta):
    dl = meta["delisted"]
    d = df[df["code"] == dl["code"]]
    assert d["date"].max() == pd.Timestamp(dl["last_date"]) < df["date"].max()


def test_trading_halt(df, meta):
    h = meta["halts"][0]
    d = df[df["code"] == h["code"]]
    assert (d["volume"] == 0).sum() == h["days"]


def test_reproducible(generated):
    again, meta2 = mock.generate()
    pd.testing.assert_frame_equal(generated[0], again)
    assert generated[1] == meta2


def test_seed_changes_output(df):
    other, _ = mock.generate(seed=C.MOCK_SEED + 1)
    assert not df["close"].equals(other["close"])


def test_kosdaq_more_volatile(df):
    s = mock.summarize(df)["daily_vol"]
    assert s["KOSDAQ"] > s["KOSPI"]


def test_meta_serializable(meta):
    json.dumps(meta, ensure_ascii=False)
