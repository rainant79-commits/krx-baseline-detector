# KRX 기준선 탐지 PoC

KOSPI·KOSDAQ 전 종목 일봉에서 20·60·120·240일 이동평균(기준선) 신호로 상승·하락 종목을 탐지하는 정적 HTML 웹 PoC.
상세 규칙은 [CLAUDE.md](CLAUDE.md), 구현 중 결정 사항은 [docs/decisions.md](docs/decisions.md) 참고.

> 과거 성과는 미래 수익을 보장하지 않습니다. 투자 판단의 책임은 이용자에게 있습니다.

## 준비

```bash
python -m venv .venv && . .venv/Scripts/activate   # 선택
pip install -r requirements.txt
```

## 현재 단계 (Stage 1): 모의 데이터

```bash
python -m pipeline.mock      # → data/raw/mock_ohlcv.parquet, data/raw/mock_meta.json
python -m pytest             # 테스트
```

모의 데이터: KOSPI 120 + KOSDAQ 180 가상 종목(`모의종목001`…), 약 3년 영업일 일봉.
액면분할 1건, 신규 상장 2종목(150거래일), 상장폐지 1종목, 거래정지 1종목 포함. 시드 고정.

## 수집 (Stage 2)

```bash
python -m pipeline.collect --start 2023-12-01 --end 2026-11-30 --mock   # 모의 데이터 → data/raw/ohlcv_raw.parquet
python -m pipeline.collect --start 2023-12-01 --end 2026-11-30          # 실데이터 (KRX_API_KEY 필요)
```

키는 환경변수 `KRX_API_KEY` 또는 `.env`(커밋 금지)에 둔다. 키가 없으면 자동으로 모의 데이터를 쓴다.
API 사양은 `pipeline/config.py`의 '확인 필요' 값이므로 **실데이터 전에 `docs/decisions.md` 체크리스트를 먼저 확인**한다.

**실데이터 1일 스모크 테스트** (키가 있을 때, 영업일 하루만):

```bash
KRX_API_KEY=발급키 python -m pipeline.collect --start 2026-11-30 --end 2026-11-30
python -c "import pandas as pd; d=pd.read_parquet('data/raw/ohlcv_raw.parquet'); print(d.groupby('market').size()); print(d.head())"
```

KOSPI 약 950·KOSDAQ 약 1,750행 안팎이면 정상. 응답 필드 오류가 나면 `FIELD_MAP`부터 확인한다.

## 정제·지표·스냅샷·화면 (Stage 3~6)

```bash
python -m pipeline.run_all --mock     # collect → clean → features → build_snapshot (web/data 생성)
node scripts/scan_cli.mjs             # 최근일 탐지 수·상위 종목 (콘솔)
node scripts/scan_cli.mjs --days 30   # 최근 30거래일 일별 탐지 수
python -m pytest                      # Python 테스트
node --test tests/                    # 엔진·백테스트 테스트
node scripts/bt_cli.mjs --hold 5      # 백테스트 결과·소요 시간 (콘솔)
```

## 로컬 확인 (화면)

PC `http://localhost:8000/` · 모바일 `http://localhost:8000/m/` (폭 720px 이하는 자동으로 모바일 화면으로 이동, `?pc=1`로 PC 화면 고정)


```bash
python -m http.server -d web 8000
```
