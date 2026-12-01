// 백테스트 코어 (순수 함수: DOM·Worker 비의존). backtest.worker.js 와 node 테스트가 공유한다.
//
// 규칙
//  - 신호는 t일 종가까지의 데이터로 엔진(scanAll)이 판정한다. 이 파일은 신호 로직을 갖지 않는다.
//  - 진입가: 'nextOpen' = t+1 시가(기본), 'close' = t 종가.  성과 = 종가(t+N) / 진입가 − 1.
//  - 상장폐지 등으로 t+N 종가가 없으면 마지막 거래일 종가로 청산(생존편향 완화).
//  - 비용 차감: 신호 방향으로 포지션을 잡는다고 보고 상승군·기준선은 r − c, 하락군은 r + c (c = 왕복 비용률).
//  - 구간: 검증 대상 거래일의 앞 2/3 = 튜닝, 뒤 1/3 = 검증.
//  - 시장 국면: 시총 가중 시장지수의 직전 60거래일 수익률 (t일 종가 기준, 미래 비참조).
import { scanAll } from './engine.js';

export const BT_DEFAULTS = {
  holds: [1, 5, 20],
  entry: 'nextOpen',
  costRate: 0.002,
  warmup: 240,            // 240일선 워밍업 (전역 거래일 인덱스)
  regimeDays: 60,
  regimeThreshold: 0.05,  // ±5% 초과면 상승장/하락장, 이내는 횡보장
  minSample: 30,
  splitFrac: 2 / 3,
};
export const REGIMES = ['bull', 'bear', 'flat'];
const fin = Number.isFinite;

export function median(sorted) {
  const n = sorted.length;
  return n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
}

/** 수익률 배열 → 통계. dirSign: 상승군·기준선 +1, 하락군 −1. */
export function summarize(returns, costRate, dirSign) {
  const n = returns.length;
  if (!n) return { n: 0, mean: null, median: null, hit: null, meanNet: null, hitNet: null };
  const longSide = dirSign >= 0;
  let sum = 0, sumNet = 0, hit = 0, hitNet = 0;
  for (let i = 0; i < n; i++) {
    const r = returns[i];
    const net = r - costRate * dirSign;
    sum += r; sumNet += net;
    if (longSide ? r > 0 : r < 0) hit++;
    if (longSide ? net > 0 : net < 0) hitNet++;
  }
  const sorted = Float64Array.from(returns).sort();
  return { n, mean: sum / n, median: median(sorted), hit: hit / n, meanNet: sumNet / n, hitNet: hitNet / n };
}

/** 시총(정적) 가중 시장지수. idx[0] = 1. */
export function marketIndex(items, nDays) {
  const idx = new Float64Array(nDays);
  idx[0] = 1;
  for (let t = 1; t < nDays; t++) {
    let num = 0, den = 0;
    for (const it of items) {
      const s = it.series;
      const c = s.close[t], p = s.close[t - 1];
      if (fin(c) && fin(p) && p > 0 && s.volume[t] !== 0) {
        const w = it.mcap > 0 ? it.mcap : 1;
        num += w * (c / p - 1); den += w;
      }
    }
    idx[t] = idx[t - 1] * (1 + (den ? num / den : 0));
  }
  return idx;
}

export function regimeAt(idx, t, days, threshold) {
  if (t < days) return null;
  const r = idx[t] / idx[t - days] - 1;
  return r > threshold ? 'bull' : r < -threshold ? 'bear' : 'flat';
}

/** 보유 수익률. 계산 불가면 NaN. */
export function holdReturn(it, t, N, entry) {
  const s = it.series;
  const nextOpen = entry !== 'close';
  const e = nextOpen ? t + 1 : t;
  const px0 = nextOpen ? s.open[t + 1] : s.close[t];
  if (!(px0 > 0)) return NaN;
  if (nextOpen && s.volume[t + 1] === 0) return NaN;      // 거래정지일 진입 불가
  let px1 = s.close[t + N];
  if (!(px1 > 0)) {
    if (it.lastIdx >= e) px1 = s.close[it.lastIdx];        // 상장폐지: 마지막 종가로 청산
    else return NaN;
  }
  return px1 / px0 - 1;
}

const defaultYield = () => new Promise((r) => setTimeout(r, 0));

/**
 * @param {{items:Array, dates:string[], params?:object, opts?:object, scan?:Function}} input
 *   items: [{code, mcap, series}]  (series 는 전역 거래일 인덱스)
 * @param {{onProgress?:Function, isCancelled?:Function, yielder?:Function, yieldEvery?:number}} hooks
 */
export async function runBacktest(input, hooks = {}) {
  const o = { ...BT_DEFAULTS, ...(input.opts || {}) };
  const { items, dates, params } = input;
  const scan = input.scan || scanAll;
  const { onProgress, isCancelled = () => false, yielder = defaultYield, yieldEvery = 4 } = hooks;
  const G = dates.length - 1;
  const holds = [...o.holds].sort((a, b) => a - b);
  const tStart = o.warmup;
  const tEnd = G - holds[0];
  if (tEnd < tStart) return { error: '검증할 거래일이 부족합니다.', range: { tStart, tEnd, nDays: dates.length } };

  for (const it of items) {
    let li = -1;
    for (let i = G; i >= 0; i--) if (fin(it.series.close[i])) { li = i; break; }
    it.lastIdx = li;
  }
  const byCode = new Map(items.map((it) => [it.code, it]));
  const idx = marketIndex(items, dates.length);
  const split = tStart + Math.floor((tEnd - tStart + 1) * o.splitFrac);

  const store = new Map();   // `${group}|${N}|${seg}|${regime}|${grade}` → number[]
  const bucket = (k) => {
    let a = store.get(k);
    if (!a) store.set(k, (a = []));
    return a;
  };
  /** (집단·보유기간·구간·국면·등급)에 해당하는 모든 집계 배열. 키 문자열은 날짜·보유기간당 한 번만 만든다. */
  const targets = (group, N, seg, regime, grade) => {
    const out = [];
    for (const sg of [seg, 'all']) {
      for (const rg of regime ? ['all', regime] : ['all']) {
        for (const gr of grade ? ['all', grade] : ['all']) out.push(bucket(`${group}|${N}|${sg}|${rg}|${gr}`));
      }
    }
    return out;
  };

  const regimeDays = { bull: 0, bear: 0, flat: 0 };
  const detected = { up: 0, down: 0 };
  let evaluatedDays = 0;
  const t0 = Date.now();

  for (let t = tStart; t <= tEnd; t++) {
    if (isCancelled()) return { cancelled: true };
    const seg = t < split ? 'tune' : 'valid';
    const regime = regimeAt(idx, t, o.regimeDays, o.regimeThreshold);
    if (regime) regimeDays[regime]++;
    const res = scan(items, t, params, { lite: true });
    evaluatedDays++;
    detected.up += res.up.length; detected.down += res.down.length;

    for (const N of holds) {
      if (t + N > G) continue;
      const baseT = targets('base', N, seg, regime, null);
      for (const it of items) {                                  // 기준선: 그날 평가된 전 종목
        const s = it.series;
        if (!fin(s.close[t]) || s.volume[t] === 0) continue;
        const r = holdReturn(it, t, N, o.entry);
        if (fin(r)) for (let i = 0; i < baseT.length; i++) baseT[i].push(r);
      }
      for (const [group, rows] of [['up', res.up], ['down', res.down]]) {
        if (!rows.length) continue;
        const tg = { strong: targets(group, N, seg, regime, 'strong'), normal: targets(group, N, seg, regime, 'normal') };
        for (const row of rows) {
          const r = holdReturn(byCode.get(row.code), t, N, o.entry);
          if (!fin(r)) continue;
          const arrs = tg[row.grade === '강' ? 'strong' : 'normal'];
          for (let i = 0; i < arrs.length; i++) arrs[i].push(r);
        }
      }
    }
    if ((t - tStart) % yieldEvery === yieldEvery - 1) {
      onProgress?.({ done: t - tStart + 1, total: tEnd - tStart + 1 });
      await yielder();
    }
  }
  onProgress?.({ done: tEnd - tStart + 1, total: tEnd - tStart + 1 });

  const stats = {};
  for (const [key, arr] of store) {
    if (!arr.length) continue;           // 표본이 없는 버킷은 만들지 않는다
    const [group, N, seg, regime, grade] = key.split('|');
    const dir = group === 'down' ? -1 : 1;
    ((((stats[group] ||= {})[N] ||= {})[seg] ||= {})[regime] ||= {})[grade] = summarize(arr, o.costRate, dir);
  }
  for (const group of ['up', 'down']) {            // 초과수익 = 탐지군 − 기준선 (같은 구간·국면·보유기간)
    for (const N of Object.keys(stats[group] || {})) {
      for (const seg of Object.keys(stats[group][N])) {
        for (const rg of Object.keys(stats[group][N][seg])) {
          const base = stats.base?.[N]?.[seg]?.[rg]?.all;
          for (const st of Object.values(stats[group][N][seg][rg])) {
            st.excess = base && st.mean != null && base.mean != null ? st.mean - base.mean : null;
            // 비용은 탐지군에만 부과 (기준선은 시장 평균으로 비용 없음)
            st.excessNet = base && st.meanNet != null && base.mean != null ? st.meanNet - base.mean : null;
          }
        }
      }
    }
  }

  return {
    config: o,
    range: {
      tStart, tEnd, split, nDays: dates.length,
      start: dates[tStart], end: dates[tEnd], splitDate: dates[split],
      tuneDays: split - tStart, validDays: tEnd - split + 1,
    },
    regimeDays, detected, evaluatedDays, stats,
    elapsedMs: Date.now() - t0,
  };
}
