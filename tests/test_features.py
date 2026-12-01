import numpy as np
import pandas as pd
import pytest

from pipeline import features as F


def frame(closes, volumes=None, code="000010", halted=None):
    n = len(closes)
    return pd.DataFrame({
        "date": pd.bdate_range("2024-01-01", periods=n),
        "code": code,
        "close": np.array(closes, dtype=float),
        "volume": np.array(volumes if volumes is not None else [100] * n, dtype="int64"),
        "halted": halted if halted is not None else [False] * n,
    })


def test_ma_values_and_warmup():
    closes = list(range(1, 301))
    f = F.compute_features(frame(closes))
    assert f["ma20"].iloc[:19].isna().all()
    assert f["ma20"].iloc[19] == pytest.approx(np.mean(closes[:20]))
    assert f["ma60"].iloc[59] == pytest.approx(np.mean(closes[:60]))
    assert f["ma120"].iloc[119] == pytest.approx(np.mean(closes[:120]))
    assert f["ma240"].iloc[:239].isna().all()
    assert f["ma240"].iloc[239] == pytest.approx(np.mean(closes[:240]))
    assert f["ma240"].iloc[299] == pytest.approx(np.mean(closes[60:300]))


def test_prev20_volume_excludes_today():
    vols = [100] * 30
    vols[25] = 100_000          # 25일의 급증은 25일 자신의 평균에 들어가면 안 됨
    f = F.compute_features(frame([10] * 30, vols))
    assert f["va20"].iloc[25] == pytest.approx(100.0)
    assert f["va20"].iloc[26] == pytest.approx((19 * 100 + 100_000) / 20)
    assert f["va20"].iloc[:20].isna().all()
    assert f["va20"].iloc[20] == pytest.approx(100.0)


def test_l5_is_ma_five_days_ago():
    f = F.compute_features(frame(list(range(1, 61))))
    assert f["ma20_l5"].iloc[30] == pytest.approx(f["ma20"].iloc[25])
    assert np.isnan(f["ma20_l5"].iloc[23])      # ma20은 19부터 존재 → 24부터 l5 존재


def test_halted_days_excluded_from_ma():
    closes = [10.0] * 25
    halted = [False] * 25
    closes[22] = 999.0            # 거래정지일의 (무의미한) 값은 평균에 들어가면 안 됨
    halted[22] = True
    f = F.compute_features(frame(closes, halted=halted))
    assert f["ma20"].iloc[24] == pytest.approx(10.0)
    assert f["ma20"].iloc[22] == f["ma20"].iloc[21]     # 직전 값 유지


def test_stocks_independent():
    a = frame([1.0] * 30, code="000010")
    b = frame([100.0] * 30, code="000020")
    f = F.compute_features(pd.concat([a, b], ignore_index=True))
    assert f[f["code"] == "000010"]["ma20"].iloc[-1] == pytest.approx(1.0)
    assert f[f["code"] == "000020"]["ma20"].iloc[-1] == pytest.approx(100.0)
