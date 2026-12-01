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

## 로컬 확인 (Stage 6 이후)

```bash
python -m http.server -d web 8000
```
