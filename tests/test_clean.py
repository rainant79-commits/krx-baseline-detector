import numpy as np
import pandas as pd
import pytest

from pipeline import clean as CL
from pipeline import config as C
from pipeline import mock


@pytest.fixture(scope="module")
def mock_all():
    df, meta = mock.generate()
    cleaned, events = CL.clean(df)
    return df, meta, cleaned, events


def make(code, name, closes, shares, volumes=None, start="2024-01-01"):
    n = len(closes)
    dates = pd.bdate_range(start, periods=n)
    closes = np.array(closes, dtype=float)
    return pd.DataFrame({
        "date": dates, "code": code, "name": name, "market": "KOSPI",
        "open": closes, "high": closes, "low": closes, "close": closes,
        "volume": volumes if volumes is not None else [1000] * n,
        "value": 0, "mcap": closes * np.array(shares), "listed_shares": shares,
    })


def test_mock_split_detected_and_adjusted(mock_all):
    raw, meta, cleaned, events = mock_all
    sp = meta["split"]
    ev = events[events["code"] == sp["code"]]
    assert len(ev) == 1 and ev.iloc[0]["action"] == "adjusted"
    assert ev.iloc[0]["date"] == pd.Timestamp(sp["date"])
    assert ev.iloc[0]["shares_ratio"] == pytest.approx(sp["ratio"])
    assert ev.iloc[0]["factor"] == pytest.approx(1 / sp["ratio"])

    d = cleaned[cleaned["code"] == sp["code"]].sort_values("date").reset_index(drop=True)
    i = d.index[d["date"] == pd.Timestamp(sp["date"])][0]
    jump = d.loc[i, "close"] / d.loc[i - 1, "close"] - 1
    assert abs(jump) <= 0.30                         # 조정 후 가격 연속
    raw_jump = d.loc[i, "close_raw"] / d.loc[i - 1, "close_raw"]
    assert raw_jump < 0.5                            # 원본은 불연속
    # 거래량도 조정: 분할 전 거래량이 비율만큼 커짐
    r = raw[raw["code"] == sp["code"]].sort_values("date").reset_index(drop=True)
    assert d.loc[i - 1, "volume"] == pytest.approx(r.loc[i - 1, "volume"] * sp["ratio"], rel=1e-6)
    # 분할 후 데이터는 그대로
    assert d.loc[i, "close"] == r.loc[i, "close"]


def test_mock_has_no_false_events(mock_all):
    _, meta, _, events = mock_all
    assert set(events["code"]) == {meta["split"]["code"]}


def test_delisted_stock_kept(mock_all):
    raw, meta, cleaned, _ = mock_all
    code, last = meta["delisted"]["code"], pd.Timestamp(meta["delisted"]["last_date"])
    d = cleaned[cleaned["code"] == code]
    assert len(d) == len(raw[raw["code"] == code])
    assert d["date"].max() == last < cleaned["date"].max()


def test_new_listings_not_truncated(mock_all):
    _, meta, cleaned, _ = mock_all
    for nl in meta["new_listings"]:
        assert (cleaned["code"] == nl["code"]).sum() == C.MOCK_NEW_LISTING_DAYS


def test_row_count_preserved(mock_all):
    raw, _, cleaned, _ = mock_all
    assert len(cleaned) == len(raw)


def test_halt_flagged(mock_all):
    _, meta, cleaned, _ = mock_all
    h = meta["halts"][0]
    d = cleaned[cleaned["code"] == h["code"]]
    assert d["halted"].sum() == h["days"]
    assert cleaned["halted"].sum() == h["days"]


def test_limit_flags_exist(mock_all):
    _, _, cleaned, _ = mock_all
    assert cleaned["limit_up"].sum() >= 1 and cleaned["limit_down"].sum() >= 1
    assert (cleaned.loc[cleaned["limit_up"], "ret"] >= C.LIMIT_MOVE).all()


def test_merge_is_adjusted():
    df = make("000010", "가상", [100, 100, 100, 400, 400], [1000, 1000, 1000, 250, 250])
    out, ev = CL.clean(df)
    assert ev.iloc[0]["action"] == "adjusted" and ev.iloc[0]["factor"] == pytest.approx(4.0)
    assert out["close"].tolist() == pytest.approx([400, 400, 400, 400, 400])
    assert out["volume"].tolist() == [250, 250, 250, 1000, 1000]


def test_rights_issue_flag_only():
    # 주식수 +20%, 종가는 거의 변화 없음 → 조정하지 않고 플래그만
    df = make("000010", "가상", [100, 100, 99, 98, 98], [1000, 1000, 1200, 1200, 1200])
    out, ev = CL.clean(df)
    assert len(ev) == 1 and ev.iloc[0]["action"] == "flagged"
    assert out["close"].tolist() == [100, 100, 99, 98, 98]


def test_small_share_change_ignored():
    df = make("000010", "가상", [100, 101, 102], [1000, 1020, 1020])
    assert CL.detect_corporate_actions(df).empty


def test_two_events_cumulative():
    closes = [1000, 1000, 500, 500, 100, 100]
    shares = [100, 100, 200, 200, 1000, 1000]
    out, ev = CL.clean(make("000010", "가상", closes, shares))
    assert len(ev) == 2
    assert out["close"].tolist() == pytest.approx([100] * 6)


def test_universe_flags():
    names = {
        "000010": "가상전자", "000015": "가상전자", "000020": "가상전자우", "000030": "가상제3호스팩",
        "000040": "KODEX 가상200", "000050": "가상 ETN", "000060": "가상리츠",
    }
    frames = [make(c, n, [100, 101], [1000, 1000]) for c, n in names.items()]
    out, _ = CL.clean(pd.concat(frames, ignore_index=True))
    f = out.groupby("code").first()
    assert not f.loc["000010", "exclude"]
    assert f.loc["000015", "is_preferred"]        # 코드 끝자리 규칙
    assert f.loc["000020", "is_preferred"]        # 이름 규칙
    assert f.loc["000030", "is_spac"]
    assert f.loc["000040", "is_etf"]
    assert f.loc["000050", "is_etn"]
    assert f.loc["000060", "is_reit"]
    assert f.loc[["000015", "000020", "000030", "000040", "000050", "000060"], "exclude"].all()


def test_mock_universe_not_excluded(mock_all):
    _, _, cleaned, _ = mock_all
    assert not cleaned["exclude"].any()
