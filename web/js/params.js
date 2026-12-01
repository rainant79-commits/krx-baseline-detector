// 파라미터 저장·폼 (PC·모바일 공유). 신호 로직은 engine.js 에만 있다.
import { DEFAULT_PARAMS, mergeParams } from './engine.js';
import { esc, fin } from './format.js';

export const LS_KEY = 'krx-baseline-params-v1';

export const defaultParams = () => JSON.parse(JSON.stringify(DEFAULT_PARAMS));

export function loadParams() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) return mergeParams(JSON.parse(raw));
  } catch { /* 저장소 없음/손상: 기본값 사용 */ }
  return defaultParams();
}
export function saveParams(params) {
  try { localStorage.setItem(LS_KEY, JSON.stringify(params)); } catch { /* 무시 */ }
}

export const PARAM_GROUPS = [
  { title: '신호 사용', items: [
    ['signals.A', 'A 기준선 돌파·이탈', 'bool'], ['signals.B', 'B 기준선 간 크로스', 'bool'],
    ['signals.C', 'C 기울기 전환', 'bool'], ['signals.D', 'D 지지·저항', 'bool'],
    ['signals.E', 'E 배열 (상태)', 'bool'], ['signals.F', 'F 기울기 (상태)', 'bool'],
    ['signals.G', 'G 이격도 배지', 'bool'],
  ] },
  { title: 'A 돌파 가중치', items: [
    ['weights.20', '20일선', 'num', 0.1], ['weights.60', '60일선', 'num', 0.1],
    ['weights.120', '120일선', 'num', 0.1], ['weights.240', '240일선', 'num', 0.1],
  ] },
  { title: 'B 크로스 점수', items: [
    ['crossPoints.20/60', '20/60', 'num', 0.1], ['crossPoints.60/120', '60/120', 'num', 0.1],
    ['crossPoints.120/240', '120/240', 'num', 0.1],
  ] },
  { title: '임계값', items: [
    ['buf', '돌파 버퍼 (%)', 'num', 0.1, 100], ['ratioThreshold', '거래량 배율 기준 (배)', 'num', 0.1],
    ['kLow', '거래량 부족 시 계수', 'num', 0.1], ['supportTol', '지지 허용폭 (%)', 'num', 0.1, 100],
    ['hot', '과열 이격도', 'num', 1], ['cold', '침체 이격도', 'num', 1],
    ['threshold', '탐지 임계 |S|', 'num', 0.1], ['strong', '강 등급 임계 |S|', 'num', 0.1],
  ] },
];


export const getPath = (o, path) => path.split('.').reduce((a, k) => a?.[k], o);
export function setPath(o, path, v) {
  const keys = path.split('.');
  const last = keys.pop();
  keys.reduce((a, k) => a[k], o)[last] = v;
}

export function buildParamForm(form, params) {
  form.innerHTML = PARAM_GROUPS.map((g) => `
    <div class="pgroup"><h4>${esc(g.title)}</h4>${g.items.map(([path, label, type, step, factor]) => {
      const id = `${form.id || 'pf'}-${path.replace(/[^\w]/g, '_')}`;
      return type === 'bool'
        ? `<div class="prow"><label for="${id}">${esc(label)}</label><input type="checkbox" id="${id}" data-path="${path}"></div>`
        : `<div class="prow"><label for="${id}">${esc(label)}</label><input type="number" id="${id}" data-path="${path}" step="${step}" inputmode="decimal" data-factor="${factor || 1}"></div>`;
    }).join('')}</div>`).join('');
  syncParamForm(form, params);
}
export function syncParamForm(form, params) {
  for (const el of form.querySelectorAll('[data-path]')) {
    const v = getPath(params, el.dataset.path);
    if (el.type === 'checkbox') el.checked = v !== false;
    else el.value = String(+(v * Number(el.dataset.factor)).toFixed(4));
  }
}
/** input 이벤트를 params 에 반영. 바뀌었으면 true. */
export function readParamInput(e, params) {
  const el = e.target.closest('[data-path]');
  if (!el) return false;
  if (el.type === 'checkbox') setPath(params, el.dataset.path, el.checked);
  else {
    const n = parseFloat(el.value);
    if (!fin(n)) return false;
    setPath(params, el.dataset.path, n / Number(el.dataset.factor));
  }
  return true;
}
