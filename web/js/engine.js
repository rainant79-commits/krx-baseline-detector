// 신호·점수 엔진 — 탐지 로직은 이 파일 한 곳에만 둔다. (DOM 의존 없음: 브라우저·Node 공용)
//
// series: { close, high, low, volume, va, ma: {20:[], 60:[], 120:[], 240:[]} }
//   - 모든 배열은 같은 거래일 인덱스를 공유한다. 값이 없으면 NaN(또는 null/undefined).
//   - va[t] = t일을 제외한 직전 20일 평균 거래량.
// 모든 계산은 t일 종가까지의 값(인덱스 ≤ t)만 사용한다.

export const LINES = [20, 60, 120, 240];
export const PAIRS = [[20, 60], [60, 120], [120, 240]];

export const DEFAULT_PARAMS = {
  signals: { A: true, B: true, C: true, D: true, E: true, F: true, G: true },
  weights: { 20: 1.0, 60: 1.5, 120: 2.0, 240: 2.5 }, // A 돌파 가중치
  buf: 0.005,                // A 버퍼
  ratioThreshold: 1.5,       // 거래량 배율 기준
  kHigh: 1.0,                // R ≥ 기준일 때 거래량 계수
  kLow: 0.5,
  crossPoints: { '20/60': 1.0, '60/120': 1.5, '120/240': 2.0 }, // B
  slopeDays: 5,              // C·D·F 기울기 기간
  slopeTurnPoints: 1.0,      // C
  supportTol: 0.01,          // D 허용폭
  supportPoints: 1.0,
  alignScale: 2 / 3,         // E
  stateSlopePoints: 0.5,     // F
  hot: 115,                  // G 과열
  cold: 85,                  // G 침체
  threshold: 3,              // 탐지 임계
  strong: 5,                 // 강 등급
};

const fin = Number.isFinite;
const round2 = (x) => Math.round(x * 100) / 100;
const round6 = (x) => Math.round(x * 1e6) / 1e6;

export function mergeParams(p) {
  const d = DEFAULT_PARAMS;
  if (!p) return d;
  return {
    ...d, ...p,
    signals: { ...d.signals, ...(p.signals || {}) },
    weights: { ...d.weights, ...(p.weights || {}) },
    crossPoints: { ...d.crossPoints, ...(p.crossPoints || {}) },
  };
}

function slope(ma, t, n) {
  const a = ma[t], b = ma[t - n];
  return fin(a) && fin(b) && b > 0 ? a / b - 1 : NaN;
}

const fmtR = (R) => (fin(R) ? `거래량 ${R.toFixed(1)}배` : '거래량 배율 없음');
const sign = (x) => (x > 0 ? '+' : '');

/**
 * t일 기준 신호 평가. 평가 불가(종가 없음)면 null.
 * opts.lite: 점수·등급 판정만 필요할 때(백테스트) 상태 라벨·기준선 상태·경고 문자열 생성을 건너뛴다. 점수는 동일.
 * @returns {{score,grade,direction,R,events,states,warnings,lineStatus,close,prevClose,changePct}|null}
 */
export function evaluate(series, t, params, opts) {
  const lite = !!(opts && opts.lite);
  const p = mergeParams(params);
  const { close, high, low, volume, va, ma } = series;
  const c = close[t];
  if (!fin(c)) return null;
  const on = (k) => p.signals[k] !== false;

  const R = fin(volume?.[t]) && fin(va?.[t]) && va[t] > 0 ? volume[t] / va[t] : NaN;
  const k = fin(R) && R >= p.ratioThreshold ? p.kHigh : p.kLow;

  const events = [];
  const states = [];
  const warnings = [];
  let total = 0;
  const addEvent = (key, label, value, points) => {
    events.push({ key, label, value, points: round2(points) });
    total += points;
  };

  if (!lite) for (const L of LINES) if (!fin(ma[L]?.[t])) warnings.push(`${L}일선 없음`);

  // A 기준선 돌파·이탈
  if (on('A')) {
    for (const L of LINES) {
      const m1 = ma[L]?.[t], m0 = ma[L]?.[t - 1];
      const c0 = close[t - 1];
      if (!fin(m1) || !fin(m0) || !fin(c0)) continue;
      const w = p.weights[L] * k;
      if (c0 <= m0 * (1 + p.buf) && c > m1 * (1 + p.buf)) {
        addEvent(`A${L}`, `${L}일선 상향 돌파 (${fmtR(R)})`, fmtR(R), w);
      } else if (c0 >= m0 * (1 - p.buf) && c < m1 * (1 - p.buf)) {
        addEvent(`A${L}`, `${L}일선 하향 이탈 (${fmtR(R)})`, fmtR(R), -w);
      }
    }
  }

  // B 기준선 간 크로스
  if (on('B')) {
    for (const [s, l] of PAIRS) {
      const s1 = ma[s]?.[t], s0 = ma[s]?.[t - 1], l1 = ma[l]?.[t], l0 = ma[l]?.[t - 1];
      if (![s1, s0, l1, l0].every(fin)) continue;
      const key = `${s}/${l}`;
      const pts = p.crossPoints[key];
      if (s0 <= l0 && s1 > l1) addEvent(`B${key}`, `${key} 골든크로스`, `${s1.toFixed(0)}>${l1.toFixed(0)}`, pts);
      else if (s0 >= l0 && s1 < l1) addEvent(`B${key}`, `${key} 데드크로스`, `${s1.toFixed(0)}<${l1.toFixed(0)}`, -pts);
    }
  }

  // C 기울기 전환 (60·120일선)
  if (on('C')) {
    for (const L of [60, 120]) {
      const now = slope(ma[L] || [], t, p.slopeDays);
      const prev = slope(ma[L] || [], t - 1, p.slopeDays);
      if (!fin(now) || !fin(prev)) continue;
      const pct = `${sign(now)}${(now * 100).toFixed(2)}%`;
      if (prev <= 0 && now > 0) addEvent(`C${L}`, `${L}일선 기울기 상승 전환`, pct, p.slopeTurnPoints);
      else if (prev >= 0 && now < 0) addEvent(`C${L}`, `${L}일선 기울기 하락 전환`, pct, -p.slopeTurnPoints);
    }
  }

  // D 기준선 지지·저항 (60·120일선)
  if (on('D')) {
    for (const L of [60, 120]) {
      const m = ma[L]?.[t];
      const sl = slope(ma[L] || [], t, p.slopeDays);
      if (!fin(m) || !fin(sl)) continue;
      if (sl > 0 && fin(low[t]) && low[t] <= m * (1 + p.supportTol) && c > m) {
        addEvent(`D${L}`, `${L}일선 지지 (저가 ${low[t].toLocaleString('en-US')})`, `저가/선 ${(low[t] / m * 100).toFixed(1)}%`, p.supportPoints);
      } else if (sl < 0 && fin(high[t]) && high[t] >= m * (1 - p.supportTol) && c < m) {
        addEvent(`D${L}`, `${L}일선 저항 (고가 ${high[t].toLocaleString('en-US')})`, `고가/선 ${(high[t] / m * 100).toFixed(1)}%`, -p.supportPoints);
      }
    }
  }

  // E 배열 (상태)
  if (on('E')) {
    let nPlus = 0, nMinus = 0, seen = 0;
    const parts = lite ? null : [];
    for (const [s, l] of PAIRS) {
      const a = ma[s]?.[t], b = ma[l]?.[t];
      if (!fin(a) || !fin(b)) continue;
      seen++;
      if (a > b) { nPlus++; if (parts) parts.push(`${s}>${l}`); }
      else if (a < b) { nMinus++; if (parts) parts.push(`${s}<${l}`); }
      else if (parts) parts.push(`${s}=${l}`);
    }
    if (seen) {
      const pts = p.alignScale * (nPlus - nMinus);
      if (!lite) states.push({ key: 'E', label: `배열 ${parts.join('·')}`, value: `정${nPlus}·역${nMinus}`, points: round2(pts) });
      total += pts;
    }
  }

  // F 기울기 (상태)
  if (on('F')) {
    const s20 = slope(ma[20] || [], t, p.slopeDays);
    const s60 = slope(ma[60] || [], t, p.slopeDays);
    if (fin(s20) && fin(s60)) {
      let pts = 0, label = '20·60일선 기울기 혼조';
      if (s20 > 0 && s60 > 0) { pts = p.stateSlopePoints; label = '20·60일선 기울기 모두 상승'; }
      else if (s20 < 0 && s60 < 0) { pts = -p.stateSlopePoints; label = '20·60일선 기울기 모두 하락'; }
      if (!lite) states.push({ key: 'F', label, value: `${sign(s20)}${(s20 * 100).toFixed(2)}% / ${sign(s60)}${(s60 * 100).toFixed(2)}%`, points: round2(pts) });
      total += pts;
    }
  }

  // G 이격도 (점수 없음, 경고 배지) + 기준선 상태표
  let lineStatus = null;
  if (!lite) {
    lineStatus = {};
    for (const L of LINES) {
      const m = ma[L]?.[t];
      if (!fin(m)) { lineStatus[L] = null; continue; }
      const sl = slope(ma[L], t, p.slopeDays);
      lineStatus[L] = { ma: m, above: c > m, slopeUp: fin(sl) ? sl > 0 : null, slope: sl, disparity: (c / m) * 100 };
    }
    if (on('G') && lineStatus[20]) {
      const d = lineStatus[20].disparity;
      if (d >= p.hot) warnings.push(`과열 (이격도 ${d.toFixed(1)})`);
      else if (d <= p.cold) warnings.push(`침체 (이격도 ${d.toFixed(1)})`);
    }
  }

  const raw = round6(total);
  const abs = Math.abs(raw);
  const direction = raw >= p.threshold ? 'up' : raw <= -p.threshold ? 'down' : 'none';
  const grade = direction === 'none' ? null : abs >= p.strong ? '강' : '보통';
  const prevClose = close[t - 1];
  return {
    score: round2(raw), grade, direction, R: fin(R) ? R : null,
    events, states, warnings, lineStatus,
    close: c, prevClose: fin(prevClose) ? prevClose : null,
    changePct: fin(prevClose) && prevClose > 0 ? (c / prevClose - 1) * 100 : null,
  };
}

/**
 * 전 종목 스캔. universe: [{code,name,market,series,...}]
 * 거래정지(거래량 0)·평가 불가 종목은 제외한다.
 */
export function scanAll(universe, t, params, opts) {
  const p = mergeParams(params);
  const up = [], down = [];
  let total = 0, advancers = 0, decliners = 0;
  for (const item of universe) {
    const s = item.series;
    if (s.volume && s.volume[t] === 0) continue;
    const ev = evaluate(s, t, p, opts);
    if (!ev) continue;
    total++;
    if (ev.changePct > 0) advancers++;
    else if (ev.changePct < 0) decliners++;
    if (ev.direction === 'none') continue;
    const row = { code: item.code, name: item.name, market: item.market, mcap: item.mcap, ...ev };
    (ev.direction === 'up' ? up : down).push(row);
  }
  const cmp = (a, b) => Math.abs(b.score) - Math.abs(a.score) || (b.R ?? -1) - (a.R ?? -1);
  up.sort(cmp);
  down.sort(cmp);
  const strongUp = up.filter((r) => r.grade === '강').length;
  const strongDown = down.filter((r) => r.grade === '강').length;
  return {
    up, down,
    stats: {
      total, up: up.length, down: down.length,
      strong: strongUp + strongDown, strongUp, strongDown,
      advancers, decliners, adr: decliners > 0 ? (advancers / decliners) * 100 : null,
    },
  };
}

/** 한 종목의 [from, to] 구간 과거 탐지 지점 (차트 마커용). */
export function detectionsOf(series, from, to, params) {
  const out = [];
  for (let t = from; t <= to; t++) {
    if (series.volume && series.volume[t] === 0) continue;
    const ev = evaluate(series, t, params);
    if (ev && ev.direction !== 'none') out.push({ t, direction: ev.direction, score: ev.score, grade: ev.grade });
  }
  return out;
}
