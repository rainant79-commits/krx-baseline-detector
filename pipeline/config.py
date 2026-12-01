"""프로젝트 공통 설정: 알고리즘 상수, 경로, 모의 데이터 파라미터.

알고리즘 상수의 정답 출처는 CLAUDE.md '탐지 알고리즘' 절이다.
실제 신호·점수 계산은 web/js/engine.js 에서만 수행하며, 이 값들은
문서화·파이프라인 검증·스냅샷 meta 기록 용도로 둔다.
"""
from __future__ import annotations

from pathlib import Path

# ── 경로 ────────────────────────────────────────────────────────────────
ROOT = Path(__file__).resolve().parent.parent
DATA_RAW = ROOT / "data" / "raw"
DATA_CLEAN = ROOT / "data" / "clean"
WEB_DIR = ROOT / "web"
WEB_DATA = WEB_DIR / "data"
DOCS_DIR = ROOT / "docs"

MOCK_OHLCV_PATH = DATA_RAW / "mock_ohlcv.parquet"
MOCK_META_PATH = DATA_RAW / "mock_meta.json"

# ── 표준 스키마 (종목 × 거래일) ─────────────────────────────────────────
SCHEMA_COLUMNS = [
    "date", "code", "name", "market",
    "open", "high", "low", "close",
    "volume", "value", "mcap", "listed_shares",
]
MARKETS = ("KOSPI", "KOSDAQ")

# ── 탐지 알고리즘 상수 (CLAUDE.md) ──────────────────────────────────────
MA_WINDOWS = (20, 60, 120, 240)
WEIGHTS = {20: 1.0, 60: 1.5, 120: 2.0, 240: 2.5}   # A 돌파 가중치 w_L
BREAKOUT_BUFFER = 0.005                              # A 버퍼 buf
VOLUME_AVG_DAYS = 20                                 # 거래량 배율 R 기준 평균 일수
VOLUME_RATIO_THRESHOLD = 1.5                         # R ≥ 1.5 → k = 1.0
VOLUME_K_HIGH = 1.0
VOLUME_K_LOW = 0.5
CROSS_POINTS = {(20, 60): 1.0, (60, 120): 1.5, (120, 240): 2.0}  # B
SLOPE_DAYS = 5                                       # C·F 기울기 기간
SLOPE_TURN_LINES = (60, 120)                         # C 대상
SLOPE_TURN_POINTS = 1.0
SUPPORT_LINES = (60, 120)                            # D 대상
SUPPORT_TOLERANCE = 0.01                             # D 허용폭 1%
SUPPORT_POINTS = 1.0
ALIGNMENT_PAIRS = ((20, 60), (60, 120), (120, 240))  # E
ALIGNMENT_SCALE = 2.0 / 3.0
SLOPE_STATE_LINES = (20, 60)                         # F 대상
SLOPE_STATE_POINTS = 0.5
DISPARITY_HOT = 115.0                                # G 과열
DISPARITY_COLD = 85.0                                # G 침체
DETECT_THRESHOLD = 3.0                               # |S| ≥ 3 탐지
STRONG_THRESHOLD = 5.0                               # |S| ≥ 5 '강'

# ── 적재 기간 ───────────────────────────────────────────────────────────
HISTORY_YEARS = 3

# ── 모의 데이터 (pipeline/mock.py) ──────────────────────────────────────
MOCK_SEED = 20261201
MOCK_START = "2023-12-01"
MOCK_END = "2026-11-30"
MOCK_N_KOSPI = 120
MOCK_N_KOSDAQ = 180
MOCK_NEW_LISTING_DAYS = 150          # 신규 상장 종목 이력 길이(거래일)
MOCK_SPLIT_RATIO = 5                 # 액면분할 1:5
PRICE_LIMIT = 0.30                   # 가격제한폭 ±30%
# 월-일 고정 휴장일(대체공휴일 등 변동 휴일은 모의 데이터이므로 생략)
MOCK_FIXED_HOLIDAYS = ("01-01", "03-01", "05-05", "06-06", "08-15",
                       "10-03", "10-09", "12-25")
