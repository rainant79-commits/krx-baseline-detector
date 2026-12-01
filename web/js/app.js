// 화면 로직. 신호·점수 계산은 모두 engine.js 에 위임한다.
import { scanAll, evaluate, detectionsOf } from './engine.js';
import { chartRows, passesFilter } from './data.js';
import { createStore } from './store.js';
import { esc, fin, fmtInt, fmtSigned, changeCell, badgesOf } from './format.js';
import { loadParams, saveParams, defaultParams, buildParamForm, syncParamForm, readParamInput } from './params.js';
import { drawStockChart, MA_COLORS } from './chart.js';
import { initBacktest } from './backtest-ui.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const MAX_ROWS = 300;

const state = {
  params: defaultParams(),
  dateIdx: 0,
  result: null,
  selected: null,
  sort: { up: null, down: null },
  search: { up: '', down: '' },
  chart: null,
  token: 0,
};

// ── 파라미터 폼 · 데이터 스토어 (공유 모듈) ─────────────────────────────
const paramForm = () => $('#params-form');
function onParamInput(e) {
  if (!readParamInput(e, state.params)) return;
  saveParams(state.params);
  scheduleRecompute();
}
const store = createStore({
  base: 'data/',
  onLoading: (i, n) => setStatus(`과거 기준일 계산을 위해 전체 이력을 불러오는 중… (${i}/${n})`),
  onLoaded: () => clearStatus(),
});

// ── 상태 표시 ──────────────────────────────────────────────────────────
function setStatus(msg, kind = '') {
  const el = $('#status');
  el.hidden = false;
  el.className = `status ${kind}`;
  el.innerHTML = msg;
}
function clearStatus() { $('#status').hidden = true; }

// ── 필터·계산 ──────────────────────────────────────────────────────────
function readFilters() {
  return {
    market: $('#market').value,
    minMcap: Math.max(0, parseFloat($('#mcap-min').value) || 0) * 1e8,
    exPref: $('#ex-pref').checked, exEtf: $('#ex-etf').checked, exSpac: $('#ex-spac').checked,
  };
}
const currentUniverse = () => store.universeFor(state.dateIdx);

let recomputeTimer = 0;
let backtest = null;
/** skipBacktest: 기준일 이동처럼 백테스트 결과에 영향 없는 변경은 백테스트를 다시 돌리지 않는다. */
function scheduleRecompute(skipBacktest = false) {
  clearTimeout(recomputeTimer);
  recomputeTimer = setTimeout(recompute, 100);
  if (skipBacktest !== true) backtest?.invalidate();
}

async function recompute() {
  const tok = ++state.token;
  let u = currentUniverse();
  if (!u) {
    try { await store.ensureFull(); } catch (e) { showLoadError(e); return; }
    if (tok !== state.token) return;
    u = currentUniverse();
  }
  const f = readFilters();
  const items = u.items.filter((it) => passesFilter(it, f));
  const t0 = performance.now();
  const res = scanAll(items, u.t, state.params);
  const ms = performance.now() - t0;
  window.__calcMs = ms;
  state.result = res;
  $('#calc-time').textContent = `재계산 ${ms.toFixed(1)} ms · 대상 ${res.stats.total.toLocaleString('ko-KR')}종목`;
  renderSummary(res.stats);
  renderList('up');
  renderList('down');
  if (state.selected) renderDetail();
}

// ── 렌더: 요약 ─────────────────────────────────────────────────────────
function renderSummary(s) {
  const pct = (n) => (s.total ? `대상의 ${((n / s.total) * 100).toFixed(1)}%` : '');
  $('#s-up').textContent = s.up.toLocaleString('ko-KR');
  $('#s-up-sub').textContent = pct(s.up);
  $('#s-down').textContent = s.down.toLocaleString('ko-KR');
  $('#s-down-sub').textContent = pct(s.down);
  $('#s-adr').textContent = fin(s.adr) ? s.adr.toFixed(1) : '–';
  $('#s-adr-sub').textContent = `상승 ${s.advancers.toLocaleString('ko-KR')} · 하락 ${s.decliners.toLocaleString('ko-KR')}`;
  $('#s-strong').textContent = s.strong.toLocaleString('ko-KR');
  $('#s-strong-sub').textContent = `▲ ${s.strongUp} · ▼ ${s.strongDown}`;
}

// ── 렌더: 목록 ─────────────────────────────────────────────────────────
const COLS = [
  { key: 'name', label: '종목명 (코드)', sort: (r) => r.name },
  { key: 'close', label: '종가', num: true, sort: (r) => r.close },
  { key: 'changePct', label: '등락률', num: true, sort: (r) => r.changePct ?? -Infinity },
  { key: 'R', label: '거래량 배율', num: true, sort: (r) => r.R ?? -Infinity },
  { key: 'score', label: '점수 S', num: true, sort: (r) => Math.abs(r.score) },
  { key: 'grade', label: '등급', sort: (r) => (r.grade === '강' ? 2 : 1) },
  { key: 'badges', label: '근거' },
];

function renderList(dir) {
  const table = $(`table[data-list="${dir}"]`);
  let rows = state.result?.[dir] ?? [];
  const q = state.search[dir].trim().toLowerCase();
  if (q) rows = rows.filter((r) => r.name.toLowerCase().includes(q) || r.code.includes(q));
  const sort = state.sort[dir];
  if (sort) {
    const col = COLS.find((c) => c.key === sort.key);
    const sgn = sort.desc ? -1 : 1;
    rows = [...rows].sort((a, b) => {
      const x = col.sort(a), y = col.sort(b);
      return (typeof x === 'string' ? x.localeCompare(y, 'ko') : x - y) * sgn;
    });
  }
  const total = state.result?.[dir].length ?? 0;
  $(`#cnt-${dir}`).textContent = `${rows.length}${q ? ` / ${total}` : ''}개`;

  const head = `<thead><tr>${COLS.map((c) => {
    const s = sort?.key === c.key ? ` aria-sort="${sort.desc ? 'descending' : 'ascending'}"` : '';
    return `<th scope="col" class="${c.num ? 'num' : ''}"${c.sort ? ` data-sort="${c.key}"` : ''}${s}>${esc(c.label)}</th>`;
  }).join('')}</tr></thead>`;

  let body;
  if (!rows.length) {
    body = `<tbody><tr><td colspan="${COLS.length}" class="empty">${q ? '검색 결과가 없습니다.' : '조건에 맞는 탐지 종목이 없습니다.'}</td></tr></tbody>`;
  } else {
    const shown = rows.slice(0, MAX_ROWS);
    const podium = !sort && !q;
    body = `<tbody>${shown.map((r, i) => {
      const dcls = dir === 'up' ? 'c-up' : 'c-down';
      const rank = podium && i < 3 ? i + 1 : 0;
      const medal = rank ? `<span class="medal" role="img" aria-label="${rank}위">${['🥇', '🥈', '🥉'][i]}</span>` : '';
      return `<tr class="${dir}-row${rank ? ` rank-${rank}` : ''}${state.selected === r.code ? ' sel' : ''}" data-code="${r.code}" tabindex="0">
        <td class="nm"><b>${medal}${esc(r.name)}</b><small>${r.code} · ${r.market}</small></td>
        <td class="num">${fmtInt(r.close)}</td>
        <td class="num">${changeCell(r.changePct)}</td>
        <td class="num">${r.R == null ? '–' : `${r.R.toFixed(1)}×`}</td>
        <td class="num score ${dcls}">${dir === 'up' ? '▲' : '▼'} ${fmtSigned(r.score)}</td>
        <td><span class="grade ${r.grade === '강' ? 'strong' : ''} ${dcls}">${r.grade}</span></td>
        <td>${badgesOf(r)}</td></tr>`;
    }).join('')}${rows.length > MAX_ROWS ? `<tr><td colspan="${COLS.length}" class="empty">상위 ${MAX_ROWS}개만 표시 (전체 ${rows.length}개) — 검색으로 좁혀 보세요.</td></tr>` : ''}</tbody>`;
  }
  table.innerHTML = head + body;
}

// ── 렌더: 상세 ─────────────────────────────────────────────────────────
async function openStock(code) {
  state.selected = code;
  $$('tr[data-code]').forEach((tr) => tr.classList.toggle('sel', tr.dataset.code === code));
  $('#detail-empty').hidden = true;
  $('#detail-body').hidden = false;
  $('#detail-head').innerHTML = '<span class="skeleton">불러오는 중…</span>';
  await renderDetail();
  $('#detail').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function renderDetail() {
  const code = state.selected;
  const st = store.meta.stocks.find((s) => s.code === code);
  let series;
  try { series = await store.getSeries(code); } catch (e) { $('#detail-head').innerHTML = `<span class="c-up">상세 데이터를 불러오지 못했습니다 (${esc(e.message)})</span>`; return; }
  if (code !== state.selected) return;

  const tg = state.dateIdx;
  const dates = store.meta.dates;
  const ev = evaluate(series, tg, state.params);
  if (state.chart) { state.chart.destroy(); state.chart = null; }
  if (!ev) {
    $('#detail-head').innerHTML = `<span class="nm-big">${esc(st.name)}</span> <small>${code} · ${st.market}</small> <span class="c-flat">${dates[tg]}에는 이 종목의 데이터가 없습니다.</span>`;
    $('#line-table').innerHTML = ''; $('#reasons').innerHTML = ''; $('#warn-row').innerHTML = ''; $('#chart').innerHTML = ''; $('#chart-legend').innerHTML = '';
    return;
  }

  const dcls = ev.direction === 'up' ? 'c-up' : ev.direction === 'down' ? 'c-down' : 'c-flat';
  const verdict = ev.direction === 'none' ? '<span class="c-flat">탐지 없음</span>'
    : `<span class="grade ${ev.grade === '강' ? 'strong' : ''} ${dcls} ${ev.direction}-row">${ev.grade}</span> <span class="${dcls}">${ev.direction === 'up' ? '▲ 상승' : '▼ 하락'} 탐지</span>`;
  $('#detail-head').innerHTML = `
    <span class="nm-big">${esc(st.name)}</span><small>${code} · ${st.market} · 시총 ${fmtInt(st.mcap / 1e8)}억</small>
    <span class="px">${fmtInt(ev.close)}</span>${changeCell(ev.changePct)}
    <span>${verdict}</span><span class="num ${dcls}"><b>S ${fmtSigned(ev.score)}</b></span><small>${dates[tg]} 종가 기준</small>`;

  // 기준선 상태표
  $('#line-table').innerHTML = `<thead><tr><th>기준선</th><th>선 값</th><th>위치</th><th>기울기</th><th>이격도</th></tr></thead><tbody>${[20, 60, 120, 240].map((L) => {
    const s = ev.lineStatus[L];
    if (!s) return `<tr><td>${L}일선</td><td colspan="4" class="c-flat">없음</td></tr>`;
    return `<tr><td><i class="dot" style="background:${MA_COLORS[L]}"></i>${L}일선</td><td>${fmtInt(s.ma)}</td>
      <td class="${s.above ? 'c-up' : 'c-down'}">${s.above ? '위 ▲' : '아래 ▼'}</td>
      <td class="${s.slopeUp ? 'c-up' : s.slopeUp === false ? 'c-down' : 'c-flat'}">${s.slopeUp == null ? '–' : s.slopeUp ? '↑' : '↓'}</td>
      <td>${s.disparity.toFixed(1)}</td></tr>`;
  }).join('')}</tbody>`;

  // 점수 근거
  const parts = [...ev.events, ...ev.states.filter((s) => s.points !== 0)];
  $('#reasons').innerHTML = (parts.length ? parts.map((p) => `
    <li><span>${esc(p.label)}</span><span class="rp ${p.points > 0 ? 'c-up' : 'c-down'}">${p.points > 0 ? '+' : ''}${p.points.toFixed(2)}</span>
    <span class="rv">${esc(p.value)}</span></li>`).join('') : '<li><span class="c-flat">점수를 낸 신호가 없습니다.</span></li>')
    + `<li class="total"><span>합계 S</span><span class="rp ${dcls}">${fmtSigned(ev.score)}</span><span class="rv">${ev.direction === 'none' ? `탐지 임계 ±${state.params.threshold} 미만` : `${ev.grade} 등급`}</span></li>`;
  $('#warn-row').innerHTML = ev.warnings.map((w) => `<span class="chip warn">${esc(w)}</span>`).join('');

  // 차트: 선택한 기준일까지 최근 1년
  const from = Math.max(0, tg - 249);
  const rows = chartRows(series, dates, from, tg);
  const marks = detectionsOf(series, from, tg, state.params).map((d) => ({ date: dates[d.t], direction: d.direction, grade: d.grade }));
  $('#chart-legend').innerHTML = [20, 60, 120, 240].map((L) => `<li><i style="background:${MA_COLORS[L]}"></i>${L}일선</li>`).join('')
    + '<li class="mk-up">▲ 과거 상승 탐지</li><li class="mk-down">▼ 과거 하락 탐지</li>';
  try { state.chart = drawStockChart($('#chart'), rows, marks); } catch (e) {
    $('#chart').innerHTML = `<div class="empty">차트 라이브러리를 불러오지 못했습니다. 네트워크 연결을 확인하세요.</div>`;
  }
}

// ── 컨트롤 ─────────────────────────────────────────────────────────────
function setDate(idx) {
  const n = store.meta.nDays;
  state.dateIdx = Math.min(n - 1, Math.max(0, idx));
  $('#date-slider').value = state.dateIdx;
  $('#date-input').value = store.meta.dates[state.dateIdx];
  scheduleRecompute(true);
}
function dateToIdx(iso) {
  const d = store.meta.dates;
  let lo = 0, hi = d.length - 1, ans = 0;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (d[mid] <= iso) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
  return ans;
}

function showLoadError(e) {
  const file = location.protocol === 'file:';
  setStatus(`<b>데이터를 불러오지 못했습니다.</b> ${esc(e.message || e)}<br>` +
    (file ? '브라우저가 파일로 직접 열면 데이터를 읽지 못합니다. <code>python -m http.server -d web 8000</code> 실행 후 <code>http://localhost:8000</code> 으로 접속하세요.'
      : '스냅샷이 없으면 <code>python -m pipeline.run_all --mock</code> 으로 생성하세요.'), 'error');
}

function bindEvents() {
  $('#date-slider').addEventListener('input', (e) => setDate(+e.target.value));
  $('#date-input').addEventListener('change', (e) => e.target.value && setDate(dateToIdx(e.target.value)));
  $('#date-prev').addEventListener('click', () => setDate(state.dateIdx - 1));
  $('#date-next').addEventListener('click', () => setDate(state.dateIdx + 1));
  for (const id of ['market', 'mcap-min', 'ex-pref', 'ex-etf', 'ex-spac']) $(`#${id}`).addEventListener('input', () => scheduleRecompute());
  $('#params-form').addEventListener('input', onParamInput);
  $('#params-reset').addEventListener('click', () => {
    state.params = defaultParams();
    saveParams(state.params); syncParamForm(paramForm(), state.params); scheduleRecompute();
  });
  for (const input of $$('.search')) {
    input.addEventListener('input', () => { state.search[input.dataset.list] = input.value; renderList(input.dataset.list); });
  }
  for (const table of $$('table.grid')) {
    const dir = table.dataset.list;
    table.addEventListener('click', (e) => {
      const th = e.target.closest('th[data-sort]');
      if (th) {
        const cur = state.sort[dir];
        const key = th.dataset.sort;
        state.sort[dir] = !cur || cur.key !== key ? { key, desc: true } : cur.desc ? { key, desc: false } : null;
        renderList(dir);
        return;
      }
      const tr = e.target.closest('tr[data-code]');
      if (tr) openStock(tr.dataset.code);
    });
    table.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const tr = e.target.closest('tr[data-code]');
      if (tr) openStock(tr.dataset.code);
    });
  }
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => state.selected && renderDetail());
}

// ── 시작 ───────────────────────────────────────────────────────────────
async function init() {
  state.params = loadParams();
  buildParamForm(paramForm(), state.params);
  bindEvents();
  setStatus('데이터 불러오는 중…');
  try {
    await store.init();
  } catch (e) { showLoadError(e); $('#meta-line').textContent = '데이터를 불러오지 못했습니다.'; return; }

  const m = store.meta;
  $('#meta-line').textContent = `데이터 기준일 ${m.asOf} · 소스 ${m.source === 'mock' ? '모의 데이터(mock)' : m.source} · 버전 ${m.version} · 생성 ${m.generatedAt.replace('T', ' ').slice(0, 16)}`;
  if (m.source === 'mock') { const b = $('#source-badge'); b.hidden = false; b.textContent = '모의 데이터'; }
  const slider = $('#date-slider');
  slider.max = m.nDays - 1;
  const di = $('#date-input');
  di.min = m.dates[0]; di.max = m.dates[m.nDays - 1];
  state.dateIdx = m.nDays - 1;
  slider.value = state.dateIdx;
  di.value = m.dates[state.dateIdx];
  clearStatus();
  backtest = initBacktest({ root: $('#bt-root'), getParams: () => state.params, getFilters: readFilters });
  await recompute();
  window.__ready = true;
}

init();
