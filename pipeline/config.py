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

# ── KRX Open API (Stage 2) ──────────────────────────────────────────────
# ⚠ 아래 엔드포인트·헤더·파라미터·필드명은 모두 "확인 필요" 기본값이다.
#   공식 문서(openapi.krx.co.kr)로 검증하기 전에는 실데이터 결과를 신뢰하지 말 것.
#   점검 목록: docs/decisions.md 'KRX Open API 확인 필요 항목'
KRX_API_KEY_ENV = "KRX_API_KEY"
KRX_BASE_URL = "https://data-dbg.krx.co.kr/svc/apis"                 # 확인 필요
KRX_ENDPOINTS = {                                                    # 확인 필요
    "KOSPI": f"{KRX_BASE_URL}/sto/stk_bydd_trd",
    "KOSDAQ": f"{KRX_BASE_URL}/sto/ksq_bydd_trd",
}
KRX_AUTH_HEADER = "AUTH_KEY"                                         # 확인 필요
KRX_DATE_PARAM = "basDd"                                             # 확인 필요
KRX_DATE_FORMAT = "%Y%m%d"                                           # 확인 필요
KRX_RESPONSE_LIST_KEY = "OutBlock_1"                                 # 확인 필요
FIELD_MAP = {                                                        # 확인 필요: API 필드 → 표준 필드
    "BAS_DD": "date",
    "ISU_CD": "code",
    "ISU_NM": "name",
    "TDD_OPNPRC": "open",
    "TDD_HGPRC": "high",
    "TDD_LWPRC": "low",
    "TDD_CLSPRC": "close",
    "ACC_TRDVOL": "volume",
    "ACC_TRDVAL": "value",
    "MKTCAP": "mcap",
    "LIST_SHRS": "listed_shares",
}
REQUEST_TIMEOUT_SEC = 30
REQUEST_DELAY_SEC = 0.3          # 요청 간 지연
RETRY_MAX = 3                    # 재시도 횟수(지수 백오프)
RETRY_BASE_SEC = 1.0
DAILY_LIMIT = 10_000             # 확인 필요: 일 호출 한도(HTTP 요청 수 기준 카운트)

# ── 정제 (Stage 3) ──────────────────────────────────────────────────────
CLEAN_OHLCV_PATH = DATA_CLEAN / "ohlcv_clean.parquet"
CORPORATE_ACTIONS_PATH = DATA_CLEAN / "corporate_actions.csv"
FEATURES_PATH = DATA_CLEAN / "features.parquet"
MIN_SHARE_CHANGE = 0.05          # 상장주식수 변화율이 이보다 작으면 이벤트로 보지 않음
ADJUST_TOL = 0.25                # |종가갭×주식수비 − 1| 허용치 (일일 등락·제한폭 고려)
ADJUST_GAP_SHARE = 0.6           # 가격 갭이 주식수 변화의 최소 이 비율만큼 반대로 움직여야 조정
LIMIT_MOVE = 0.295               # 상·하한가 플래그 (전일 대비)
# 유니버스 제외 규칙 — 불확실하므로 decisions.md 참고, 실데이터에서 검증 필요
PREFERRED_CODE_REGEX = r"[^0]$"                     # 보통주는 코드 끝자리 0
PREFERRED_NAME_REGEX = r"우(?:B|C|\(전환\))?$"
SPAC_NAME_REGEX = r"스팩|SPAC"
ETF_NAME_REGEX = (r"^(?:KODEX|TIGER|KBSTAR|ARIRANG|KOSEF|HANARO|SOL|ACE|PLUS|RISE|"
                  r"TIMEFOLIO|WOORI|KIWOOM|1Q|HK|마이티|파워|히어로즈|FOCUS)\s")
ETN_NAME_REGEX = r"ETN|\(H\)"
REIT_NAME_REGEX = r"리츠|REIT"

RAW_DAILY_DIR = DATA_RAW / "daily"
RAW_COMBINED_PATH = DATA_RAW / "ohlcv_raw.parquet"
RAW_CALL_COUNTER_PATH = DATA_RAW / "_call_counter.json"

# ── 스냅샷 (Stage 5) ────────────────────────────────────────────────────
SNAPSHOT_VERSION = "0.1.0"
SNAPSHOT_SHARD_SIZE = 50         # 종목 상세·백테스트용 지연 로드 묶음 크기
SNAPSHOT_LATEST_DAYS = 7         # 최근일 탐지에 필요한 최소 일수 (t-6 ~ t)
SNAPSHOT_FIRST_LOAD_MAX_BYTES = 3 * 1024 * 1024
