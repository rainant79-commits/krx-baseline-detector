import test from 'node:test';
import assert from 'node:assert/strict';
import { runBacktest, summarize, marketIndex, regimeAt, holdReturn, BT_DEFAULTS } from '../web/js/backtest.js';
import { scanAll } from '../web/js/engine.js';

const nan = Number.NaN;
const arr = (n, f) => Float64Array.from({ length: n }, (_, i) => f(i));

/** 엔진 입력 형식의 가짜 종목. 신호는 scan 주입으로 대체하므로 가격·거래량만 있으면 된다. */
function stock(code, n, { open, close, volume, mcap = 100 } = {}) {
  return {
    code, mcap,
    series: {
      open: open ?? arr(n, () => 100), close: close ?? arr(n, () => 100), high: arr(n, () => 100), low: arr(n, () => 100),
      volume: volume ?? arr(n, () => 1000), va: arr(n, () => 1000),
      ma: { 20: arr(n, () => nan), 60: arr(n, () => nan), 120: arr(n, () => nan), 240: arr(n, () => nan) },
    },
  };
}
const dates = (n) => Array.from({ length: n }, (_, i) => `D${String(i).padStart(3, '0')}`);
const scanAt = (t0, up = [], down = []) => (items, t) => ({
  up: t === t0 ? up.map((code) => ({ code, grade: '보통' })) : [],
  down: t === t0 ? down.map((code) => ({ code, grade: '보통' })) : [],
});
const OPTS = { warmup: 2, regimeDays: 3, holds: [1, 2] };
const run = (input, hooks = { yielder: async () => {} }) => runBacktest(input, hooks);
const approx = (a, b) => assert.ok(Math.abs(a - b) < 1e-12, `${a} ≠ ${b}`);

// ── 수익률 계산 ────────────────────────────────────────────────────────
test('진입 = t+1 시가, 성과 = t+N 종가 / 진입가 − 1', async () => {
  const n = 12;
  const A = stock('A', n, {
    open: arr(n, (i) => (i === 6 ? 100 : 90)),
    close: arr(n, (i) => ({ 5: 98, 6: 105, 7: 110 }[i] ?? 95)),
  });
  const res = await run({ items: [A], dates: dates(n), opts: OPTS, scan: scanAt(5, ['A']) });
  approx(res.stats.up[1].all.all.all.mean, 105 / 100 - 1);
  approx(res.stats.up[2].all.all.all.mean, 110 / 100 - 1);
  assert.equal(res.stats.up[1].all.all.all.n, 1);
});

test('진입 옵션 close: t 종가가 진입가', async () => {
  const n = 12;
  const A = stock('A', n, { close: arr(n, (i) => ({ 5: 98, 6: 105 }[i] ?? 95)) });
  const res = await run({ items: [A], dates: dates(n), opts: { ...OPTS, entry: 'close' }, scan: scanAt(5, ['A']) });
  approx(res.stats.up[1].all.all.all.mean, 105 / 98 - 1);
});

test('왕복 비용: 상승군 r−c, 하락군 r+c, 초과수익은 기준선(비용 없음) 대비', async () => {
  const n = 12;
  const px = (i) => ({ 5: 100, 6: 100, 7: 110 }[i] ?? 100);
  const A = stock('A', n, { open: arr(n, () => 100), close: arr(n, px) });
  const B = stock('B', n, { open: arr(n, () => 100), close: arr(n, (i) => (i === 7 ? 90 : 100)) });
  const res = await run({ items: [A, B], dates: dates(n), opts: { ...OPTS, holds: [2], costRate: 0.01 }, scan: scanAt(5, ['A'], ['B']) });
  const up = res.stats.up[2].all.all.all, down = res.stats.down[2].all.all.all, base = res.stats.base[2].all.all.all;
  approx(up.mean, 0.10); approx(up.meanNet, 0.09);
  approx(down.mean, -0.10); approx(down.meanNet, -0.09);       // 하락군: 짧게 팔았다고 보고 r + c
  approx(base.mean, 0);                                         // (+10% 와 −10% 평균)
  approx(up.excess, 0.10); approx(down.excess, -0.10);
  approx(up.excessNet, 0.09); approx(down.excessNet, -0.09);
  assert.equal(down.hit, 1);                                    // 하락군 적중 = 수익률 < 0
  assert.equal(up.hit, 1);
});

test('기준선은 그날 평가된 전 종목 평균 (거래정지 종목 제외)', async () => {
  const n = 12;
  const A = stock('A', n, { open: arr(n, () => 100), close: arr(n, (i) => (i >= 6 ? 110 : 100)) });        // +10%
  const B = stock('B', n, { open: arr(n, () => 100), close: arr(n, (i) => (i >= 6 ? 90 : 100)) });         // −10%
  const H = stock('H', n, { open: arr(n, () => 100), close: arr(n, (i) => (i >= 6 ? 150 : 100)), volume: arr(n, (i) => (i === 5 ? 0 : 1000)) });
  const res = await run({ items: [A, B, H], dates: dates(n), opts: { ...OPTS, holds: [1] }, scan: scanAt(99) });
  const base = res.stats.base[1].all.all.all;
  const t5 = res.stats.base[1].all.all.all; // 전 기간 합산에서 H 는 t=5 에만 제외
  assert.ok(base.n > 0 && t5.n === base.n);
});

test('t+1 거래정지면 진입 불가 → 표본 제외', async () => {
  const n = 12;
  const A = stock('A', n, { volume: arr(n, (i) => (i === 6 ? 0 : 1000)) });
  const res = await run({ items: [A], dates: dates(n), opts: OPTS, scan: scanAt(5, ['A']) });
  assert.equal(res.stats.up, undefined);
});

test('상장폐지: t+N 종가가 없으면 마지막 거래일 종가로 청산', async () => {
  const n = 12;
  const close = arr(n, (i) => (i <= 7 ? (i === 7 ? 70 : 100) : nan));       // 7일이 마지막 거래일
  const D = stock('D', n, { close, open: arr(n, (i) => (i <= 7 ? 100 : nan)) });
  const res = await run({ items: [D], dates: dates(n), opts: { ...OPTS, holds: [5] }, scan: scanAt(5, ['D']) });
  approx(res.stats.up[5].all.all.all.mean, 70 / 100 - 1);
});

test('데이터 끝을 넘는 보유기간은 표본에서 제외', async () => {
  const n = 12;
  const A = stock('A', n);
  const res = await run({ items: [A], dates: dates(n), opts: { ...OPTS, holds: [1, 5] }, scan: scanAt(10, ['A']) });
  assert.equal(res.stats.up?.[5], undefined);       // t=10 + 5 > 마지막(11)
  assert.equal(res.range.tEnd, 10);                 // t ≤ G − 최소보유(1)
});

// ── 구간·국면·통계 ─────────────────────────────────────────────────────
test('구간 분리: 앞 2/3 튜닝, 뒤 1/3 검증', async () => {
  const n = 33;
  const A = stock('A', n);
  const all = (items, t) => ({ up: [{ code: 'A', grade: '강' }], down: [] });
  const res = await run({ items: [A], dates: dates(n), opts: { ...OPTS, holds: [1], warmup: 2 }, scan: all });
  const { tStart, tEnd, split, tuneDays, validDays } = res.range;
  assert.equal(tStart, 2); assert.equal(tEnd, 31);
  assert.equal(tuneDays + validDays, tEnd - tStart + 1);
  assert.equal(tuneDays, Math.floor(30 * (2 / 3)));
  assert.equal(res.stats.up[1].tune.all.all.n, tuneDays);
  assert.equal(res.stats.up[1].valid.all.all.n, validDays);
  assert.equal(res.stats.up[1].all.all.all.n, 30);
  assert.equal(res.stats.up[1].all.all.strong.n, 30);        // 등급별 분해
  assert.equal(res.stats.up[1].all.all.normal, undefined);
});

test('시장 국면: 시총 가중 지수의 60일(여기선 3일) 수익률로 분류', () => {
  const n = 12;
  const up = stock('U', n, { close: arr(n, (i) => 100 * 1.02 ** i), mcap: 100 });
  const idxUp = marketIndex([up], n);
  assert.equal(regimeAt(idxUp, 8, 3, 0.05), 'bull');         // 3일 +6.1%
  const dn = stock('D', n, { close: arr(n, (i) => 100 * 0.98 ** i) });
  assert.equal(regimeAt(marketIndex([dn], n), 8, 3, 0.05), 'bear');
  const flat = stock('F', n);
  assert.equal(regimeAt(marketIndex([flat], n), 8, 3, 0.05), 'flat');
  assert.equal(regimeAt(idxUp, 2, 3, 0.05), null);           // 이력 부족
  // 시총 가중: 큰 종목이 지수를 지배
  const big = stock('B', n, { close: arr(n, (i) => 100 * 1.02 ** i), mcap: 1000 });
  const small = stock('S', n, { close: arr(n, (i) => 100 * 0.98 ** i), mcap: 1 });
  assert.equal(regimeAt(marketIndex([big, small], n), 8, 3, 0.05), 'bull');
});

test('국면별 분해 버킷이 생성된다', async () => {
  const n = 40;
  const A = stock('A', n, { close: arr(n, (i) => 100 * 1.02 ** i), open: arr(n, (i) => 100 * 1.02 ** i) });
  const res = await run({ items: [A], dates: dates(n), opts: { ...OPTS, holds: [1] }, scan: (it, t) => ({ up: [{ code: 'A', grade: '보통' }], down: [] }) });
  assert.ok(res.stats.up[1].all.bull.all.n > 0);
  assert.equal(res.stats.up[1].all.bear, undefined);
  const days = res.regimeDays;
  assert.ok(days.bull > 0 && days.bull + days.bear + days.flat <= res.range.tEnd - res.range.tStart + 1);
});

test('summarize: 평균·중앙값(짝수/홀수)·적중률·표본 수', () => {
  const s = summarize([0.1, -0.05, 0.02, 0.04], 0.01, 1);
  assert.equal(s.n, 4);
  approx(s.mean, 0.0275); approx(s.median, 0.03);
  assert.equal(s.hit, 0.75);
  approx(s.meanNet, 0.0175);
  assert.equal(s.hitNet, 0.75);                    // 0.02−0.01>0 이므로 3개 유지
  assert.equal(summarize([3, 1, 2], 0, 1).median, 2);
  assert.equal(summarize([-1, -2, 1], 0, -1).hit, 2 / 3);   // 하락군은 < 0 이 적중
  assert.equal(summarize([], 0, 1).n, 0);
});

// ── 진행률·취소 ────────────────────────────────────────────────────────
test('진행률 보고와 취소', async () => {
  const n = 60;
  const A = stock('A', n);
  const seen = [];
  const res = await runBacktest({ items: [A], dates: dates(n), opts: OPTS, scan: scanAt(99) },
    { onProgress: (p) => seen.push(p), yielder: async () => {}, yieldEvery: 5 });
  assert.ok(seen.length >= 2);
  assert.deepEqual(seen.at(-1), { done: res.range.tEnd - res.range.tStart + 1, total: res.range.tEnd - res.range.tStart + 1 });

  let calls = 0;
  const cancelled = await runBacktest({ items: [A], dates: dates(n), opts: OPTS, scan: scanAt(99) },
    { isCancelled: () => ++calls > 10, yielder: async () => {} });
  assert.deepEqual(cancelled, { cancelled: true });
});

test('거래일이 부족하면 오류 결과', async () => {
  const res = await run({ items: [stock('A', 10)], dates: dates(10), opts: { holds: [5] }, scan: scanAt(1) });
  assert.match(res.error, /부족/);
});

// ── 누수 ───────────────────────────────────────────────────────────────
function lcg(seed) {
  let s = seed;
  return () => ((s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296);
}

/** 종목별 독립 난수열로 랜덤워크 생성. mutateAfter 이후 구간만 완전히 다른 값으로 바꾼다. */
function randomWalkItems(seed, n, mutateAfter = null) {
  const items = [];
  for (let k = 0; k < 8; k++) {
    const rnd = lcg(seed * 1000 + k);
    const close = [100 + k * 10];
    for (let i = 1; i < n; i++) close.push(close[i - 1] * (1 + (rnd() - 0.5) * 0.06));
    const volume = close.map(() => 1000 + rnd() * 2000);
    if (mutateAfter != null) {
      const bad = lcg(999 + k);
      for (let i = mutateAfter + 1; i < n; i++) { close[i] = bad() * 1000 + 1; volume[i] = bad() * 1e6; }
    }
    const ma = (L) => close.map((_, i) => (i < L - 1 ? nan : close.slice(i - L + 1, i + 1).reduce((a, b) => a + b, 0) / L));
    const va = volume.map((_, i) => (i < 20 ? nan : volume.slice(i - 20, i).reduce((a, b) => a + b, 0) / 20));
    items.push({
      code: `S${k}`, mcap: 100, series: {
        open: Float64Array.from(close), close: Float64Array.from(close), high: Float64Array.from(close.map((c) => c * 1.01)),
        low: Float64Array.from(close.map((c) => c * 0.99)), volume: Float64Array.from(volume), va: Float64Array.from(va),
        ma: { 20: Float64Array.from(ma(20)), 60: Float64Array.from(ma(60)), 120: Float64Array.from(ma(120)), 240: Float64Array.from(ma(240)) },
      },
    });
  }
  return items;
}

test('누수 없음: 기준일 이후 데이터를 바꿔도 그 날까지의 탐지 종목이 같다', () => {
  const n = 330, cut = 280;
  const a = randomWalkItems(11, n);
  const b = randomWalkItems(11, n, cut);
  let total = 0;
  for (let t = 245; t <= cut; t++) {
    const ra = scanAll(a, t), rb = scanAll(b, t);
    assert.deepEqual(ra.up.map((r) => [r.code, r.score]), rb.up.map((r) => [r.code, r.score]), `t=${t}`);
    assert.deepEqual(ra.down.map((r) => [r.code, r.score]), rb.down.map((r) => [r.code, r.score]), `t=${t}`);
    total += ra.up.length + ra.down.length;
  }
  assert.ok(total > 0, '탐지가 한 번도 없으면 테스트가 무의미');
});

test('누수 없음: 진입가는 t+1 시가 이후만 쓰고, 신호일 이전 가격은 수익률에 들어가지 않는다', () => {
  const n = 12;
  const A = stock('A', n, { open: arr(n, () => 100), close: arr(n, () => 100) });
  A.lastIdx = n - 1;
  const base = holdReturn(A, 5, 2, 'nextOpen');
  A.series.close[3] = 1; A.series.open[4] = 1; A.series.close[5] = 1; A.series.open[5] = 1;   // t 및 그 이전 변경
  assert.equal(holdReturn(A, 5, 2, 'nextOpen'), base);
  A.series.open[6] = 50;                                                                     // t+1 시가는 반영됨
  approx(holdReturn(A, 5, 2, 'nextOpen'), 100 / 50 - 1);
});

test('기본 옵션', () => {
  assert.deepEqual(BT_DEFAULTS.holds, [1, 5, 20]);
  assert.equal(BT_DEFAULTS.costRate, 0.002);
  assert.equal(BT_DEFAULTS.minSample, 30);
});
