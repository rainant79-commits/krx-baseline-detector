import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, scanAll, detectionsOf, DEFAULT_PARAMS } from '../web/js/engine.js';

const N = 8;
const T = 7;
const fill = (v, n = N) => Array(n).fill(v);

/** 짧은 손제작 시계열. 지정하지 않은 기준선은 NaN. */
function mk(o = {}) {
  const n = o.n ?? N;
  return {
    close: o.close ?? fill(50, n),
    high: o.high ?? o.close ?? fill(50, n),
    low: o.low ?? o.close ?? fill(50, n),
    volume: o.volume ?? fill(1000, n),
    va: o.va ?? fill(1000, n),
    ma: { 20: o.ma20 ?? fill(NaN, n), 60: o.ma60 ?? fill(NaN, n), 120: o.ma120 ?? fill(NaN, n), 240: o.ma240 ?? fill(NaN, n) },
  };
}
const ev = (s, p) => evaluate(s, T, p);
const keys = (r) => r.events.map((e) => e.key);
const pts = (r, key) => r.events.find((e) => e.key === key)?.points;
const withVol = (R) => ({ volume: [...fill(1000, 7), 1000 * R], va: fill(1000) });

// ── A 돌파·이탈 ────────────────────────────────────────────────────────
test('A: 60일선 상향 돌파, 거래량 배율에 따른 계수 1.0 / 0.5', () => {
  const base = { ma60: fill(100), close: [...fill(100, 7), 102] };
  const hi = ev(mk({ ...base, ...withVol(2) }));
  assert.deepEqual(keys(hi), ['A60']);
  assert.equal(pts(hi, 'A60'), 1.5);
  const lo = ev(mk({ ...base, ...withVol(1) }));
  assert.equal(pts(lo, 'A60'), 0.75);
  const edge = ev(mk({ ...base, ...withVol(1.5) }));      // R = 1.5 는 고계수
  assert.equal(pts(edge, 'A60'), 1.5);
});

test('A: 가중치는 기준선별로 다르다 (20:1.0 60:1.5 120:2.0 240:2.5)', () => {
  for (const [L, w] of [[20, 1.0], [60, 1.5], [120, 2.0], [240, 2.5]]) {
    const r = ev(mk({ [`ma${L}`]: fill(100), close: [...fill(100, 7), 103], ...withVol(2) }));
    assert.equal(pts(r, `A${L}`), w, `L=${L}`);
  }
});

test('A: 버퍼 0.5% — 선 위 0.3%는 돌파가 아님, 이미 버퍼 위였으면 돌파 아님', () => {
  const noBreak = ev(mk({ ma60: fill(100), close: [...fill(100, 7), 100.3] }));
  assert.deepEqual(keys(noBreak), []);
  const already = ev(mk({ ma60: fill(100), close: [...fill(100, 6), 100.6, 102] }));
  assert.deepEqual(keys(already), []);
});

test('A: 하향 이탈은 대칭 (부호만 반대)', () => {
  const up = ev(mk({ ma60: fill(100), close: [...fill(100, 7), 102], ...withVol(2) }));
  const dn = ev(mk({ ma60: fill(100), close: [...fill(100, 7), 98], ...withVol(2) }));
  assert.equal(pts(dn, 'A60'), -pts(up, 'A60'));
  const bufDn = ev(mk({ ma60: fill(100), close: [...fill(100, 7), 99.7] }));
  assert.deepEqual(keys(bufDn), []);
  assert.match(dn.events[0].label, /하향 이탈/);
});

test('A: 라벨에 거래량 배율 표시', () => {
  const r = ev(mk({ ma60: fill(100), close: [...fill(100, 7), 102], ...withVol(1.8) }));
  assert.equal(r.events[0].label, '60일선 상향 돌파 (거래량 1.8배)');
});

// ── B 크로스 ───────────────────────────────────────────────────────────
for (const [[s, l], w] of [[[20, 60], 1.0], [[60, 120], 1.5], [[120, 240], 2.0]]) {
  test(`B: ${s}/${l} 골든·데드`, () => {
    const golden = ev(mk({ [`ma${s}`]: [...fill(100, 6), 99, 101], [`ma${l}`]: fill(100) }));
    assert.equal(pts(golden, `B${s}/${l}`), w);
    assert.equal(golden.events.find((e) => e.key === `B${s}/${l}`).label, `${s}/${l} 골든크로스`);
    const dead = ev(mk({ [`ma${s}`]: [...fill(100, 6), 101, 99], [`ma${l}`]: fill(100) }));
    assert.equal(pts(dead, `B${s}/${l}`), -w);
    assert.equal(dead.events.find((e) => e.key === `B${s}/${l}`).label, `${s}/${l} 데드크로스`);
  });
}

// ── C 기울기 전환 ──────────────────────────────────────────────────────
test('C: 60일선 5일 기울기 ≤0 → >0 이면 +1, 반대는 -1', () => {
  const up = ev(mk({ ma60: [100, 100, 100, 100, 100, 100, 99.9, 100.1] }));
  assert.equal(pts(up, 'C60'), 1.0);
  const dn = ev(mk({ ma60: [100, 100, 100, 100, 100, 100, 100.1, 99.9] }));
  assert.equal(pts(dn, 'C60'), -1.0);
  const keep = ev(mk({ ma60: [96, 97, 98, 99, 100, 101, 102, 103] }));   // 계속 상승 → 전환 아님
  assert.equal(pts(keep, 'C60'), undefined);
});

test('C: 120일선도 같은 규칙', () => {
  const r = ev(mk({ ma120: [100, 100, 100, 100, 100, 100, 99.9, 100.1] }));
  assert.equal(pts(r, 'C120'), 1.0);
});

// ── D 지지·저항 ────────────────────────────────────────────────────────
test('D: 상승 중인 60일선 지지 +1 (저가 ≤ 선×1.01, 종가 > 선)', () => {
  const ma60 = [98, 98.5, 99, 99.5, 100, 100.5, 101, 101.5];
  const r = ev(mk({ ma60, close: [...fill(103, 7), 102], low: [...fill(103, 7), 101.8], high: fill(104) }));
  assert.equal(pts(r, 'D60'), 1.0);
  const far = ev(mk({ ma60, close: [...fill(103, 7), 104], low: [...fill(103, 7), 103] }));   // 저가가 선×1.01 위
  assert.equal(pts(far, 'D60'), undefined);
});

test('D: 하락 중인 선 저항 -1 (고가 ≥ 선×0.99, 종가 < 선)', () => {
  const ma60 = [105, 104.5, 104, 103.5, 103, 102.5, 102, 101.5];
  const r = ev(mk({ ma60, close: [...fill(99, 7), 100], high: [...fill(99, 7), 101], low: fill(98) }));
  assert.equal(pts(r, 'D60'), -1.0);
});

// ── E 배열 ─────────────────────────────────────────────────────────────
test('E: 배열 점수 −2 ~ +2', () => {
  const lines = (a, b, c, d) => mk({ ma20: fill(a), ma60: fill(b), ma120: fill(c), ma240: fill(d), close: fill(2.5) });
  assert.equal(ev(lines(4, 3, 2, 1)).states.find((s) => s.key === 'E').points, 2);
  assert.equal(ev(lines(1, 2, 3, 4)).states.find((s) => s.key === 'E').points, -2);
  const mixed = ev(lines(4, 3, 5, 1));       // 20>60, 60<120, 120>240
  const e = mixed.states.find((s) => s.key === 'E');
  assert.equal(e.points, 0.67);
  assert.equal(e.label, '배열 20>60·60<120·120>240');
});

// ── F 기울기 상태 ──────────────────────────────────────────────────────
test('F: 20·60일선 5일 기울기 모두 상승 +0.5 / 모두 하락 -0.5 / 혼조 0', () => {
  const rise = [90, 91, 92, 93, 94, 95, 96, 97];
  const fall = [97, 96, 95, 94, 93, 92, 91, 90];
  const f = (r) => r.states.find((s) => s.key === 'F').points;
  assert.equal(f(ev(mk({ ma20: rise, ma60: rise }))), 0.5);
  assert.equal(f(ev(mk({ ma20: fall, ma60: fall }))), -0.5);
  assert.equal(f(ev(mk({ ma20: rise, ma60: fall }))), 0);
});

// ── G 이격도 ───────────────────────────────────────────────────────────
test('G: 이격도 ≥115 과열, ≤85 침체 — 점수에는 영향 없음', () => {
  const hot = ev(mk({ ma20: fill(100), close: fill(120) }));
  assert.ok(hot.warnings.some((w) => w.startsWith('과열')));
  assert.equal(hot.lineStatus[20].disparity, 120);
  const cold = ev(mk({ ma20: fill(100), close: fill(80) }));
  assert.ok(cold.warnings.some((w) => w.startsWith('침체')));
  const normal = ev(mk({ ma20: fill(100), close: fill(110) }));
  assert.ok(!normal.warnings.some((w) => /과열|침체/.test(w)));
  assert.equal(hot.score, 0);
});

// ── 결측·경고 ──────────────────────────────────────────────────────────
test('결측 기준선은 건너뛰고 "240일선 없음" 경고', () => {
  const r = ev(mk({ ma20: fill(100), ma60: fill(100), ma120: fill(100), close: [...fill(100, 7), 103], ...withVol(2) }));
  assert.ok(r.warnings.includes('240일선 없음'));
  assert.ok(keys(r).includes('A20'));
  assert.equal(r.lineStatus[240], null);
});

test('종가가 없으면 null', () => {
  assert.equal(ev(mk({ close: [...fill(100, 7), NaN] })), null);
});

// ── 신호 on/off, 파라미터 ──────────────────────────────────────────────
test('신호별 on/off 와 가중치 파라미터', () => {
  const s = mk({ ma60: fill(100), close: [...fill(100, 7), 102], ...withVol(2) });
  assert.equal(ev(s, { signals: { A: false } }).events.length, 0);
  assert.equal(pts(ev(s, { weights: { 60: 3 } }), 'A60'), 3);
  assert.equal(pts(ev(s, { buf: 0.03 }), 'A60'), undefined);
});

// ── PRD 예시 ───────────────────────────────────────────────────────────
function prdExample() {
  return mk({
    close: [96, 97, 98, 99, 99, 99, 100, 105],
    high: [97, 98, 99, 100, 100, 100, 101, 106],
    low: [95, 96, 97, 98, 98, 98, 99, 103],
    ma20: [90, 91, 92, 93, 94, 95, 99, 100.2],
    ma60: [95, 96, 97, 98, 99, 100, 100, 100.1],
    ma120: fill(110),
    ma240: fill(50),
    volume: [...fill(1000, 7), 1800], va: fill(1000),
  });
}

test('PRD 예시: 60일선 1.8배 돌파 + 20/60 골든 + 배열 +0.67 + 기울기 +0.5 → S=3.67 보통 상승', () => {
  const r = ev(prdExample());
  assert.deepEqual(keys(r).sort(), ['A60', 'B20/60']);
  assert.equal(pts(r, 'A60'), 1.5);
  assert.equal(pts(r, 'B20/60'), 1.0);
  assert.equal(r.states.find((s) => s.key === 'E').points, 0.67);
  assert.equal(r.states.find((s) => s.key === 'F').points, 0.5);
  assert.equal(r.score, 3.67);
  assert.equal(r.grade, '보통');
  assert.equal(r.direction, 'up');
});

test('등급 경계: 3.0 이상 보통, 5.0 이상 강, 상태만으로는 탐지 안 됨', () => {
  const r = ev(prdExample(), { weights: { 60: 3.0 } });   // 3.0+1+0.67+0.5 = 5.17
  assert.equal(r.grade, '강');
  const stateOnly = ev(mk({
    ma20: [90, 91, 92, 93, 94, 95, 96, 97], ma60: [80, 81, 82, 83, 84, 85, 86, 87], ma120: [70, 71, 72, 73, 74, 75, 76, 77],
    ma240: [60, 61, 62, 63, 64, 65, 66, 67], close: fill(50),
  }));
  assert.equal(stateOnly.score, 2.5);          // 완전 정배열 + 기울기 상승 = 상태 최대치
  assert.equal(stateOnly.direction, 'none');
  assert.equal(stateOnly.grade, null);
});

test('하락 대칭: PRD 예시를 위아래 반전하면 S=-3.67 하락', () => {
  const s = prdExample();
  const m = (x) => 200 - x;
  const mirror = {
    close: s.close.map(m), high: s.low.map(m), low: s.high.map(m),
    volume: s.volume, va: s.va,
    ma: Object.fromEntries(Object.entries(s.ma).map(([k, v]) => [k, v.map(m)])),
  };
  const r = ev(mirror);
  assert.equal(r.direction, 'down');
  assert.equal(r.score, -3.67);
});

// ── 누수 ───────────────────────────────────────────────────────────────
test('누수 없음: t+1 이후 데이터를 바꿔도 evaluate(t) 결과가 같다', () => {
  const n = 300, t = 250;
  let seed = 7;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
  const close = [100];
  for (let i = 1; i < n; i++) close.push(close[i - 1] * (1 + (rnd() - 0.5) * 0.04));
  const ma = (L) => close.map((_, i) => (i < L - 1 ? NaN : close.slice(i - L + 1, i + 1).reduce((a, b) => a + b, 0) / L));
  const volume = close.map(() => 1000 + rnd() * 1000);
  const va = volume.map((_, i) => (i < 20 ? NaN : volume.slice(i - 20, i).reduce((a, b) => a + b, 0) / 20));
  const build = () => ({
    close: [...close], high: close.map((c) => c * 1.01), low: close.map((c) => c * 0.99),
    volume: [...volume], va: [...va], ma: { 20: ma(20), 60: ma(60), 120: ma(120), 240: ma(240) },
  });
  const a = build();
  const b = build();
  for (let i = t + 1; i < n; i++) {
    b.close[i] = rnd() * 1e6; b.high[i] = rnd() * 1e6; b.low[i] = rnd() * 1e6;
    b.volume[i] = rnd() * 1e9; b.va[i] = rnd() * 1e9;
    for (const L of [20, 60, 120, 240]) b.ma[L][i] = rnd() * 1e6;
  }
  assert.deepEqual(evaluate(a, t), evaluate(b, t));
  // 구간 탐지도 동일
  assert.deepEqual(detectionsOf(a, 241, t), detectionsOf(b, 241, t));
});

// ── scanAll ────────────────────────────────────────────────────────────
test('scanAll: |S| 내림차순, 동점이면 R 내림차순, 통계', () => {
  const strong = prdExample();
  const mid = prdExample();
  mid.volume = [...fill(1000, 7), 2500];          // 같은 점수(R≥1.5), R 더 큼
  const weak = mk({ ma60: fill(100), close: [...fill(100, 7), 102] });   // 탐지 안 됨
  const halted = prdExample();
  halted.volume = [...fill(1000, 7), 0];
  const big = prdExample();
  const universe = [
    { code: 'A', name: 'a', series: strong }, { code: 'B', name: 'b', series: mid },
    { code: 'C', name: 'c', series: weak }, { code: 'D', name: 'd', series: halted },
    { code: 'E', name: 'e', series: big, mcap: 1 },
  ];
  const r = scanAll(universe, T, { weights: { 60: 3.0 } });
  assert.equal(r.up.length, 3);
  assert.deepEqual(r.up.map((x) => x.code), ['B', 'A', 'E']);   // 점수 같음 → R 큰 순(B), 이후 입력 순서 유지
  assert.equal(r.stats.total, 4);                                // 거래정지 제외
  assert.equal(r.stats.up, 3);
  assert.equal(r.stats.strong, 3);
  const r2 = scanAll(universe, T);
  assert.equal(r2.stats.strong, 0);
  assert.equal(r2.up[0].grade, '보통');
});

test('기본 파라미터는 PRD 확정안', () => {
  assert.equal(DEFAULT_PARAMS.buf, 0.005);
  assert.equal(DEFAULT_PARAMS.threshold, 3);
  assert.equal(DEFAULT_PARAMS.strong, 5);
  assert.deepEqual(DEFAULT_PARAMS.weights, { 20: 1.0, 60: 1.5, 120: 2.0, 240: 2.5 });
});

test('lite 모드: 라벨·기준선 상태를 생략해도 점수·등급·방향·이벤트 점수는 동일', () => {
  const n = 300;
  let seed = 3;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
  const close = [100];
  for (let i = 1; i < n; i++) close.push(close[i - 1] * (1 + (rnd() - 0.5) * 0.05));
  const ma = (L) => close.map((_, i) => (i < L - 1 ? NaN : close.slice(i - L + 1, i + 1).reduce((a, b) => a + b, 0) / L));
  const volume = close.map(() => 1000 + rnd() * 2000);
  const va = volume.map((_, i) => (i < 20 ? NaN : volume.slice(i - 20, i).reduce((a, b) => a + b, 0) / 20));
  const s = { close, high: close.map((c) => c * 1.01), low: close.map((c) => c * 0.99), volume, va, ma: { 20: ma(20), 60: ma(60), 120: ma(120), 240: ma(240) } };
  let detected = 0;
  for (let t = 245; t < n; t++) {
    const full = evaluate(s, t), lite = evaluate(s, t, undefined, { lite: true });
    assert.equal(lite.score, full.score, `t=${t}`);
    assert.equal(lite.grade, full.grade);
    assert.equal(lite.direction, full.direction);
    assert.deepEqual(lite.events.map((e) => [e.key, e.points]), full.events.map((e) => [e.key, e.points]));
    assert.equal(lite.lineStatus, null);
    if (full.direction !== 'none') detected++;
  }
  assert.ok(detected > 0);
});
