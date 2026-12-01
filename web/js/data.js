// 스냅샷 → 엔진 입력 변환 (순수 함수: 브라우저·Node 공용). 네트워크 로딩은 app.js 에서 한다.
//
// 스냅샷 항목: { s: 시작 인덱스, o,h,l,c,v,va,m20,m60,m120,m240: [...] }  (null = 결측)

const NAN = Number.NaN;

function fillArray(src, s, N) {
  const out = new Float32Array(N).fill(NAN);
  if (src) for (let i = 0; i < src.length; i++) out[s + i] = src[i] == null ? NAN : src[i];
  return out;
}

/** 스냅샷 항목을 길이 N 의 엔진 series 로 펼친다 (시작 전 구간은 NaN). */
export function expandSeries(entry, N) {
  const s = entry.s;
  return {
    open: fillArray(entry.o, s, N),
    high: fillArray(entry.h, s, N),
    low: fillArray(entry.l, s, N),
    close: fillArray(entry.c, s, N),
    volume: fillArray(entry.v, s, N),
    va: fillArray(entry.va, s, N),
    ma: {
      20: fillArray(entry.m20, s, N),
      60: fillArray(entry.m60, s, N),
      120: fillArray(entry.m120, s, N),
      240: fillArray(entry.m240, s, N),
    },
  };
}

function itemOf(stock, series) {
  return { code: stock.code, name: stock.name, market: stock.market, mcap: stock.mcap, ex: stock.ex, series };
}

/** latest.json → 최근일 탐지용 유니버스. 반환 t 는 마지막 거래일의 로컬 인덱스. */
export function universeFromLatest(meta, latest) {
  const byCode = new Map(meta.stocks.map((s) => [s.code, s]));
  const days = latest.days;
  const items = [];
  for (const [code, entry] of Object.entries(latest.stocks)) {
    const st = byCode.get(code);
    if (st) items.push(itemOf(st, expandSeries(entry, days)));
  }
  return { items, t: days - 1, dates: meta.dates.slice(meta.nDays - days) };
}

/** 샤드들 → 전체 이력 유니버스. 반환 t 는 전역 거래일 인덱스. */
export function universeFromShards(meta, shards) {
  const byCode = new Map(meta.stocks.map((s) => [s.code, s]));
  const items = [];
  for (const shard of shards) {
    for (const [code, entry] of Object.entries(shard.stocks)) {
      const st = byCode.get(code);
      if (st) items.push(itemOf(st, expandSeries(entry, meta.nDays)));
    }
  }
  return { items, t: meta.nDays - 1, dates: meta.dates };
}

/** 종목 한 개의 지표를 차트용 배열로 (결측 제외). from..to 인덱스 구간. */
export function chartRows(series, dates, from, to) {
  const rows = [];
  for (let i = Math.max(0, from); i <= to; i++) {
    const c = series.close[i];
    if (!Number.isFinite(c)) continue;
    rows.push({
      i, date: dates[i], open: series.open[i], high: series.high[i], low: series.low[i], close: c,
      volume: series.volume[i],
      ma: { 20: series.ma[20][i], 60: series.ma[60][i], 120: series.ma[120][i], 240: series.ma[240][i] },
    });
  }
  return rows;
}

/** 목록·백테스트 공통 필터. f = {market, minMcap(원), exPref, exEtf, exSpac}. 제외 코드: P 우선주 · S 스팩 · E/N/R ETF·ETN·리츠 */
export function passesFilter(it, f) {
  if (f.market !== 'ALL' && it.market !== f.market) return false;
  if (it.mcap < f.minMcap) return false;
  if (f.exPref && it.ex.includes('P')) return false;
  if (f.exSpac && it.ex.includes('S')) return false;
  if (f.exEtf && /[ENR]/.test(it.ex)) return false;
  return true;
}
