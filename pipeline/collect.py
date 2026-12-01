"""KRX Open API 일별매매정보 수집기 (+ --mock 대체 경로).

실행:
  python -m pipeline.collect --start 2023-12-01 --end 2026-11-30 [--mock]

API 사양(엔드포인트·헤더·파라미터·필드명)은 config.py 의 '확인 필요' 값을 사용한다.
인증키는 환경변수 KRX_API_KEY 에서만 읽고 로그·예외 메시지에 남기지 않는다.
"""
from __future__ import annotations

import argparse
import json
import logging
import math
import os
import sys
import time
from datetime import date as _date
from pathlib import Path

import numpy as np
import pandas as pd

from . import config as C

log = logging.getLogger("collect")

INT_COLS = ["open", "high", "low", "close", "volume", "value", "mcap", "listed_shares"]


class KrxApiError(RuntimeError):
    """재시도해도 해결되지 않는 API 오류 (키는 메시지에 포함하지 않는다)."""


class DailyLimitReached(RuntimeError):
    """config.DAILY_LIMIT 도달. 다음 실행에서 이어받는다."""


# ── 파싱 ────────────────────────────────────────────────────────────────
def parse_number(x) -> float:
    """'1,234' → 1234.0. 빈값·'-'·None → NaN."""
    if x is None:
        return math.nan
    if isinstance(x, (int, float, np.integer, np.floating)):
        return float(x)
    s = str(x).strip().replace(",", "")
    if s in ("", "-", "--", "N/A"):
        return math.nan
    try:
        return float(s)
    except ValueError:
        return math.nan


def rows_to_frame(rows: list[dict], market: str) -> pd.DataFrame:
    """API 응답 행 목록 → 표준 스키마 DataFrame (FIELD_MAP 적용)."""
    if not rows:
        return pd.DataFrame(columns=C.SCHEMA_COLUMNS)
    df = pd.DataFrame(rows)
    missing = [k for k in C.FIELD_MAP if k not in df.columns]
    if missing:
        raise KrxApiError(f"응답에 필드 없음(FIELD_MAP 확인 필요): {missing}")
    df = df[list(C.FIELD_MAP)].rename(columns=C.FIELD_MAP)
    df["date"] = pd.to_datetime(df["date"].astype(str), format=C.KRX_DATE_FORMAT)
    df["code"] = df["code"].astype(str).str.strip()
    df["name"] = df["name"].astype(str).str.strip()
    df["market"] = market
    for col in INT_COLS:
        df[col] = df[col].map(parse_number)
    # 거래정지 등으로 시·고·저가가 비어 있거나 0이면 종가로 대체(표준 스키마는 결측 없음)
    for col in ["open", "high", "low"]:
        bad = df[col].isna() | (df[col] <= 0)
        df.loc[bad, col] = df.loc[bad, "close"]
    for col in ["volume", "value"]:
        df[col] = df[col].fillna(0)
    df = df.dropna(subset=["close", "mcap", "listed_shares"])
    df[INT_COLS] = df[INT_COLS].round().astype("int64")
    df["date"] = df["date"].astype("datetime64[ns]")
    return df[C.SCHEMA_COLUMNS].reset_index(drop=True)


# ── 호출 한도 ───────────────────────────────────────────────────────────
class CallCounter:
    """하루 단위 HTTP 호출 수를 파일에 저장해 재실행해도 이어서 센다."""

    def __init__(self, path: Path = C.RAW_CALL_COUNTER_PATH, limit: int = C.DAILY_LIMIT,
                 today: str | None = None):
        self.path, self.limit = Path(path), limit
        self.today = today or _date.today().isoformat()
        self.count = 0
        if self.path.exists():
            try:
                saved = json.loads(self.path.read_text(encoding="utf-8"))
                if saved.get("date") == self.today:
                    self.count = int(saved.get("count", 0))
            except (ValueError, OSError):
                pass

    def hit(self) -> None:
        if self.count >= self.limit:
            raise DailyLimitReached(f"일 호출 한도 {self.limit} 도달")
        self.count += 1
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.path.write_text(json.dumps({"date": self.today, "count": self.count}), encoding="utf-8")


# ── HTTP ────────────────────────────────────────────────────────────────
def _request(session, url: str, day: str, key: str, counter: CallCounter, sleep) -> list[dict]:
    last: Exception | None = None
    for attempt in range(C.RETRY_MAX):
        counter.hit()
        try:
            resp = session.get(url, headers={C.KRX_AUTH_HEADER: key},
                               params={C.KRX_DATE_PARAM: day}, timeout=C.REQUEST_TIMEOUT_SEC)
            status = resp.status_code
            if status in (401, 403):
                raise KrxApiError(f"인증 실패(HTTP {status}): 키·권한·이용신청 상태 확인")
            if status == 429 or status >= 500:
                last = RuntimeError(f"HTTP {status}")
            elif status >= 400:
                raise KrxApiError(f"요청 오류(HTTP {status})")
            else:
                data = resp.json()
                return list(data.get(C.KRX_RESPONSE_LIST_KEY) or [])
        except (KrxApiError, DailyLimitReached):
            raise
        except Exception as exc:  # 네트워크·JSON 오류
            last = exc
        if attempt < C.RETRY_MAX - 1:
            sleep(C.RETRY_BASE_SEC * (2 ** attempt))
    raise KrxApiError(f"{C.RETRY_MAX}회 재시도 실패: {type(last).__name__}")


def fetch_day(day: str | pd.Timestamp, *, session, key: str, counter: CallCounter,
              sleep=time.sleep) -> pd.DataFrame:
    """영업일 하루치 KOSPI+KOSDAQ 전 종목. 휴장일이면 빈 DataFrame."""
    d = pd.Timestamp(day).strftime(C.KRX_DATE_FORMAT)
    frames = []
    for i, (market, url) in enumerate(C.KRX_ENDPOINTS.items()):
        if i:
            sleep(C.REQUEST_DELAY_SEC)
        frames.append(rows_to_frame(_request(session, url, d, key, counter, sleep), market))
    frames = [f for f in frames if len(f)]
    if not frames:
        return pd.DataFrame(columns=C.SCHEMA_COLUMNS)
    return pd.concat(frames, ignore_index=True)


# ── 백필·증분 ───────────────────────────────────────────────────────────
def _read_holidays(path: Path) -> set[str]:
    return set(path.read_text(encoding="utf-8").split()) if path.exists() else set()


def backfill(start: str, end: str, *, session, key: str, daily_dir: Path = C.RAW_DAILY_DIR,
             counter: CallCounter | None = None, sleep=time.sleep) -> dict:
    """start~end 평일을 순회하며 날짜별 parquet 저장. 이미 있는 날짜는 건너뜀."""
    daily_dir = Path(daily_dir)
    daily_dir.mkdir(parents=True, exist_ok=True)
    counter = counter or CallCounter()
    hol_path = daily_dir / "_holidays.txt"
    holidays = _read_holidays(hol_path)
    result = {"fetched": [], "skipped": [], "holidays": [], "failed": [], "limit_reached": False}

    for ts in pd.bdate_range(start, end):
        iso = ts.strftime("%Y-%m-%d")
        out = daily_dir / f"{iso}.parquet"
        if out.exists() or iso in holidays:
            result["skipped"].append(iso)
            continue
        try:
            df = fetch_day(ts, session=session, key=key, counter=counter, sleep=sleep)
        except DailyLimitReached as exc:
            log.warning("%s — 이어받기 가능(%s 부터 다시 실행)", exc, iso)
            result["limit_reached"] = True
            break
        except KrxApiError as exc:
            log.error("%s 실패: %s", iso, exc)
            result["failed"].append(iso)
            continue
        if df.empty:
            holidays.add(iso)
            hol_path.write_text("\n".join(sorted(holidays)), encoding="utf-8")
            result["holidays"].append(iso)
            log.info("%s 휴장(빈 응답)", iso)
        else:
            df.to_parquet(out, index=False)
            result["fetched"].append((iso, len(df)))
            log.info("%s %d행", iso, len(df))
        sleep(C.REQUEST_DELAY_SEC)
    return result


def merge_daily(daily_dir: Path = C.RAW_DAILY_DIR, out_path: Path = C.RAW_COMBINED_PATH) -> pd.DataFrame:
    files = sorted(Path(daily_dir).glob("*.parquet"))
    if not files:
        raise FileNotFoundError(f"날짜별 파일 없음: {daily_dir}")
    df = pd.concat([pd.read_parquet(f) for f in files], ignore_index=True)
    df = df.sort_values(["date", "code"]).reset_index(drop=True)
    Path(out_path).parent.mkdir(parents=True, exist_ok=True)
    df.to_parquet(out_path, index=False)
    return df


def collect_mock(start: str, end: str, out_path: Path = C.RAW_COMBINED_PATH) -> pd.DataFrame:
    """모의 데이터를 start~end 로 잘라 통합 raw 파일로 저장."""
    from . import mock
    if C.MOCK_OHLCV_PATH.exists():
        df = pd.read_parquet(C.MOCK_OHLCV_PATH)
    else:
        df, meta = mock.generate()
        C.MOCK_OHLCV_PATH.parent.mkdir(parents=True, exist_ok=True)
        df.to_parquet(C.MOCK_OHLCV_PATH, index=False)
        C.MOCK_META_PATH.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    df = df[(df["date"] >= pd.Timestamp(start)) & (df["date"] <= pd.Timestamp(end))]
    df = df.sort_values(["date", "code"]).reset_index(drop=True)
    Path(out_path).parent.mkdir(parents=True, exist_ok=True)
    df.to_parquet(out_path, index=False)
    return df


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="KRX 일별매매정보 수집")
    ap.add_argument("--start", default=C.MOCK_START)
    ap.add_argument("--end", default=C.MOCK_END)
    ap.add_argument("--mock", action="store_true", help="모의 데이터 사용")
    args = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(message)s", stream=sys.stdout)

    try:
        from dotenv import load_dotenv
        load_dotenv()
    except ImportError:
        pass
    key = os.environ.get(C.KRX_API_KEY_ENV, "")

    if args.mock or not key:
        if not args.mock:
            log.warning("KRX_API_KEY 없음 → 모의 데이터로 대체")
        df = collect_mock(args.start, args.end)
        log.info("[mock] %d행, %d종목, %d거래일 → %s", len(df), df["code"].nunique(),
                 df["date"].nunique(), C.RAW_COMBINED_PATH)
        return 0

    import requests
    with requests.Session() as session:
        res = backfill(args.start, args.end, session=session, key=key)
    has_daily = C.RAW_DAILY_DIR.exists() and any(C.RAW_DAILY_DIR.glob("*.parquet"))
    df = merge_daily() if has_daily else None
    log.info("수집 %d일 / 건너뜀 %d일 / 휴장 %d일 / 실패 %d일",
             len(res["fetched"]), len(res["skipped"]), len(res["holidays"]), len(res["failed"]))
    if res["failed"]:
        log.warning("실패 날짜: %s", ", ".join(res["failed"]))
    if res["limit_reached"]:
        log.warning("일 호출 한도 도달 — 내일 같은 명령으로 이어받기")
    if df is not None:
        log.info("통합 %d행, %d종목 → %s", len(df), df["code"].nunique(), C.RAW_COMBINED_PATH)
    return 1 if res["failed"] else 0


if __name__ == "__main__":
    sys.exit(main())
