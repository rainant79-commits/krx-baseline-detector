import logging

import pandas as pd
import pytest

from pipeline import collect as K
from pipeline import config as C

KEY = "SECRET-TEST-KEY-123"


class FakeResp:
    def __init__(self, status=200, payload=None):
        self.status_code = status
        self._payload = payload

    def json(self):
        if self._payload is None:
            raise ValueError("no json")
        return self._payload


class FakeSession:
    """url·날짜별 응답을 돌려주는 가짜 세션. responses[(market, basDd)] = 응답 목록(차례로 소비)."""

    def __init__(self, responses=None, default=None):
        self.responses = responses or {}
        self.default = default
        self.calls = []

    def get(self, url, headers=None, params=None, timeout=None):
        market = next(m for m, u in C.KRX_ENDPOINTS.items() if u == url)
        day = params[C.KRX_DATE_PARAM]
        self.calls.append((market, day, dict(headers or {})))
        queue = self.responses.get((market, day))
        if queue:
            item = queue.pop(0) if len(queue) > 1 else queue[0]
        else:
            item = self.default if self.default is not None else FakeResp(200, {"OutBlock_1": []})
        if isinstance(item, Exception):
            raise item
        return item


def api_row(code="005930", name="가상A", day="20240102", close="70,000", **kw):
    row = {
        "BAS_DD": day, "ISU_CD": code, "ISU_NM": name,
        "TDD_OPNPRC": "69,000", "TDD_HGPRC": "71,000", "TDD_LWPRC": "68,500", "TDD_CLSPRC": close,
        "ACC_TRDVOL": "1,234,567", "ACC_TRDVAL": "86,000,000,000",
        "MKTCAP": "400,000,000,000,000", "LIST_SHRS": "5,969,782,550",
    }
    row.update(kw)
    return row


def ok(*rows):
    return FakeResp(200, {"OutBlock_1": list(rows)})


@pytest.fixture
def counter(tmp_path):
    return K.CallCounter(tmp_path / "counter.json", limit=1000, today="2024-01-02")


@pytest.fixture
def nosleep():
    return lambda s: None


# ── 파싱·매핑 ───────────────────────────────────────────────────────────
def test_parse_number():
    assert K.parse_number("1,234") == 1234
    assert K.parse_number(" 5 ") == 5
    assert K.parse_number("-") != K.parse_number("-")  # NaN
    assert pd.isna(K.parse_number(""))
    assert pd.isna(K.parse_number(None))
    assert K.parse_number(7) == 7


def test_rows_to_frame_mapping_and_types():
    df = K.rows_to_frame([api_row()], "KOSPI")
    assert list(df.columns) == C.SCHEMA_COLUMNS
    r = df.iloc[0]
    assert r["code"] == "005930" and r["market"] == "KOSPI"
    assert r["close"] == 70000 and r["volume"] == 1234567 and r["mcap"] == 400_000_000_000_000
    assert df["date"].iloc[0] == pd.Timestamp("2024-01-02")
    assert str(df["close"].dtype) == "int64"


def test_rows_to_frame_halted_stock_fills_prices():
    row = api_row(TDD_OPNPRC="0", TDD_HGPRC="-", TDD_LWPRC="", ACC_TRDVOL="0", ACC_TRDVAL="")
    df = K.rows_to_frame([row], "KOSDAQ")
    r = df.iloc[0]
    assert (r["open"], r["high"], r["low"]) == (70000, 70000, 70000)
    assert r["volume"] == 0 and r["value"] == 0


def test_rows_to_frame_missing_field_raises():
    row = api_row()
    del row["TDD_CLSPRC"]
    with pytest.raises(K.KrxApiError):
        K.rows_to_frame([row], "KOSPI")


def test_rows_to_frame_empty():
    assert K.rows_to_frame([], "KOSPI").empty


# ── 하루치 조회·휴장일 ──────────────────────────────────────────────────
def test_fetch_day_combines_markets_and_sends_key(counter, nosleep):
    s = FakeSession({
        ("KOSPI", "20240102"): [ok(api_row(code="000010"))],
        ("KOSDAQ", "20240102"): [ok(api_row(code="200010"))],
    })
    df = K.fetch_day("2024-01-02", session=s, key=KEY, counter=counter, sleep=nosleep)
    assert sorted(df["market"]) == ["KOSDAQ", "KOSPI"]
    assert all(h.get(C.KRX_AUTH_HEADER) == KEY for _, _, h in s.calls)


def test_fetch_day_holiday_returns_empty(counter, nosleep):
    df = K.fetch_day("2024-01-01", session=FakeSession(), key=KEY, counter=counter, sleep=nosleep)
    assert df.empty and list(df.columns) == C.SCHEMA_COLUMNS


# ── 재시도 ──────────────────────────────────────────────────────────────
def test_retry_then_success(counter):
    sleeps = []
    s = FakeSession({("KOSPI", "20240102"): [FakeResp(500), ConnectionError("x"), ok(api_row())]})
    rows = K._request(s, C.KRX_ENDPOINTS["KOSPI"], "20240102", KEY, counter, sleeps.append)
    assert len(rows) == 1
    assert sleeps == [C.RETRY_BASE_SEC, C.RETRY_BASE_SEC * 2]   # 지수 백오프


def test_retry_exhausted_raises_without_key(counter, nosleep):
    s = FakeSession(default=FakeResp(503))
    with pytest.raises(K.KrxApiError) as ei:
        K._request(s, C.KRX_ENDPOINTS["KOSPI"], "20240102", KEY, counter, nosleep)
    assert len(s.calls) == C.RETRY_MAX
    assert KEY not in str(ei.value)


def test_auth_error_not_retried(counter, nosleep):
    s = FakeSession(default=FakeResp(401))
    with pytest.raises(K.KrxApiError):
        K._request(s, C.KRX_ENDPOINTS["KOSPI"], "20240102", KEY, counter, nosleep)
    assert len(s.calls) == 1


# ── 백필·증분·한도 ──────────────────────────────────────────────────────
def two_market_session(days):
    resp = {}
    for d in days:
        resp[("KOSPI", d)] = [ok(api_row(code="000010", day=d))]
        resp[("KOSDAQ", d)] = [ok(api_row(code="200010", day=d))]
    return FakeSession(resp)


def test_backfill_skips_holiday_and_is_incremental(tmp_path, counter, nosleep):
    daily = tmp_path / "daily"
    # 01-01(월) 휴장, 01-02(화)·01-03(수) 영업
    s = two_market_session(["20240102", "20240103"])
    r1 = K.backfill("2024-01-01", "2024-01-03", session=s, key=KEY, daily_dir=daily,
                    counter=counter, sleep=nosleep)
    assert [d for d, _ in r1["fetched"]] == ["2024-01-02", "2024-01-03"]
    assert r1["holidays"] == ["2024-01-01"]
    n_calls = len(s.calls)

    s2 = two_market_session(["20240102", "20240103"])
    r2 = K.backfill("2024-01-01", "2024-01-03", session=s2, key=KEY, daily_dir=daily,
                    counter=counter, sleep=nosleep)
    assert r2["fetched"] == [] and len(r2["skipped"]) == 3
    assert s2.calls == []           # 재호출 없음 (휴장일도 기억)
    assert n_calls == 6

    merged = K.merge_daily(daily, tmp_path / "all.parquet")
    assert len(merged) == 4 and merged["date"].is_monotonic_increasing


def test_backfill_records_failed_dates(tmp_path, counter, nosleep):
    s = FakeSession({("KOSPI", "20240102"): [FakeResp(500)]}, default=None)
    s.responses[("KOSPI", "20240102")] = [FakeResp(500)]
    r = K.backfill("2024-01-02", "2024-01-02", session=s, key=KEY, daily_dir=tmp_path / "d",
                   counter=counter, sleep=nosleep)
    assert r["failed"] == ["2024-01-02"] and not r["fetched"]


def test_daily_limit_stops_and_resumes(tmp_path, nosleep):
    daily = tmp_path / "daily"
    cnt = K.CallCounter(tmp_path / "c.json", limit=2, today="2024-01-02")   # 하루치(2호출)만 가능
    s = two_market_session(["20240102", "20240103"])
    r = K.backfill("2024-01-02", "2024-01-03", session=s, key=KEY, daily_dir=daily,
                   counter=cnt, sleep=nosleep)
    assert r["limit_reached"] and [d for d, _ in r["fetched"]] == ["2024-01-02"]

    # 다음 날: 카운터 초기화, 이어받기
    cnt2 = K.CallCounter(tmp_path / "c.json", limit=2, today="2024-01-03")
    s2 = two_market_session(["20240102", "20240103"])
    r2 = K.backfill("2024-01-02", "2024-01-03", session=s2, key=KEY, daily_dir=daily,
                    counter=cnt2, sleep=nosleep)
    assert [d for d, _ in r2["fetched"]] == ["2024-01-03"] and not r2["limit_reached"]


def test_counter_persists_same_day(tmp_path):
    p = tmp_path / "c.json"
    a = K.CallCounter(p, limit=5, today="2024-01-02")
    a.hit(); a.hit()
    b = K.CallCounter(p, limit=5, today="2024-01-02")
    assert b.count == 2


# ── 키 비노출 ───────────────────────────────────────────────────────────
def test_key_not_in_logs(tmp_path, counter, nosleep, caplog):
    caplog.set_level(logging.DEBUG)
    s = FakeSession(default=FakeResp(500))
    K.backfill("2024-01-02", "2024-01-02", session=s, key=KEY, daily_dir=tmp_path / "d",
               counter=counter, sleep=nosleep)
    assert KEY not in caplog.text


# ── mock 경로 ───────────────────────────────────────────────────────────
def test_collect_mock_path(tmp_path, monkeypatch):
    out = tmp_path / "raw.parquet"
    mock_file = tmp_path / "mock.parquet"
    monkeypatch.setattr(C, "MOCK_OHLCV_PATH", mock_file)
    monkeypatch.setattr(C, "MOCK_META_PATH", tmp_path / "meta.json")
    monkeypatch.setattr(C, "DATA_RAW", tmp_path)
    df = K.collect_mock("2025-01-01", "2025-03-31", out)
    assert out.exists() and df["date"].min() >= pd.Timestamp("2025-01-01")
    assert df["date"].max() <= pd.Timestamp("2025-03-31")
    assert list(df.columns) == C.SCHEMA_COLUMNS
