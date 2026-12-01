// 모바일 화면 로직. 신호·점수 계산은 engine.js, 데이터·파라미터·배지는 PC 버전과 같은 공유 모듈을 쓴다.
import { scanAll, evaluate, detectionsOf } from '../js/engine.js';
import { chartRows, passesFilter } from '../js/data.js';
import { createStore } from '../js/store.js';
import { esc, fin, fmtInt, fmtSigned, changeCell, badgesOf } from '../js/format.js';
import { loadParams, saveParams, defaultParams, buildParamForm, syncParamForm, readParamInput } from '../js/params.js';
import { drawStockChart, MA_COLORS } from '../js/chart.js';
import { initBacktest } from '../js/backtest-ui.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const PAGE = 30;
const MEDALS = ['🥇', '🥈', '🥉'];

const state = {
  params: defaultParams(),
  dateIdx: 0,
  filters: { market: 'ALL', minMcapEok: 0, exPref: true, exEtf: true, exSpac: true },
  dir: 'up', q: '', shown: PAGE,
  result: null, selected: null, chart: null, token: 0,
};
let backtest = null;
let recomputeTimer = 0;

const setStatus = (msg, kind = '') => { const el = $('#status'); el.hidden = false; el.className = `status ${kind}`; el.innerHTML = msg; };
const clearStatus = () => { $('#status').hidden = true; };
const store = createStore({
  base: '../data/',
  onLoading: (i, n) => setStatus(`과거 기준일 계산을 위해 전체 이력을 불러오는 중… (${i}/${n})`),
  onLoaded: clearStatus,
});

const readFilters = () => ({
  market: state.filters.market, minMcap: state.filters.minMcapEok * 1e8,
  exPref: state.filters.exPref, exEtf: state.filters.exEtf, exSpac: state.filters.exSpac,
});

// ── 계산 ───────────────────────────────────────────────────────────────
function scheduleRecompute(skipBacktest = false) {
  clearTimeout(recomputeTimer);
  recomputeTimer = setTimeout(recompute, 100);
  if (skipBacktest !== true) backtest?.invalidate();
}

async function recompute() {
  const tok = ++state.token;
  let u = store.universeFor(state.dateIdx);
  if (!u) {
    try { await store.ensureFull(); } catch (e) { showLoadError(e); return; }
    if (tok !== state.token) return;
    u = store.universeFor(state.dateIdx);
  }
  const f = readFilters();
  const items = u.items.filter((it) => passesFilter(it, f));
  const t0 = performance.now();
  const res = scanAll(items, u.t, state.params);
  const ms = performance.now() - t0;
  window.__calcMs = ms;
  state.result = res;
  state.shown = PAGE;
  $('#calc-time').textContent = `재계산 ${ms.toFixed(1)} ms · 대상 ${res.stats.total.toLocaleString('ko-KR')}종목`;
  renderSummary(res.stats);
  renderList();
  if (state.selected && !$('#sheet').hidden) renderDetail();
}

// ── 렌더: 요약·목록 ────────────────────────────────────────────────────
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
  $('#cnt-up').textContent = s.up.toLocaleString('ko-KR');
  $('#cnt-down').textContent = s.down.toLocaleString('ko-KR');
}

function renderList() {
  const dir = state.dir;
  const q = state.q.trim().toLowerCase();
  let rows = state.result?.[dir] ?? [];
  if (q) rows = rows.filter((r) => r.name.toLowerCase().includes(q) || r.code.includes(q));
  const shown = rows.slice(0, state.shown);
  const podium = !q;
  const arrow = dir === 'up' ? '▲' : '▼';
  const cls = dir === 'up' ? 'c-up' : 'c-down';
  $('#m-list').innerHTML = shown.length ? shown.map((r, i) => {
    const rank = podium && i < 3 ? i + 1 : 0;
    const medal = rank ? `<span class="medal" role="img" aria-label="${rank}위">${MEDALS[i]}</span>` : '';
    return `<li class="m-card ${dir}${rank ? ` rank-${rank}` : ''}" data-code="${r.code}" tabindex="0" role="button" aria-label="${esc(r.name)} 상세 보기">
      <div class="m-card-top">
        <div class="nm"><b>${medal}${esc(r.name)}</b><small>${r.code} · ${r.market}</small></div>
        <div class="m-score ${cls}">${arrow} ${fmtSigned(r.score)}<span class="grade ${r.grade === '강' ? 'strong' : ''}">${r.grade}</span></div>
      </div>
      <div class="m-card-mid"><span class="px">${fmtInt(r.close)}</span>${changeCell(r.changePct)}<span class="rv">거래량 ${r.R == null ? '–' : `${r.R.toFixed(1)}×`}</span></div>
      ${badgesOf(r, 4)}
    </li>`;
  }).join('') : `<li class="empty">${q ? '검색 결과가 없습니다.' : '조건에 맞는 탐지 종목이 없습니다.'}</li>`;
  const more = $('#m-more');
  more.hidden = rows.length <= state.shown;
  more.textContent = `더 보기 (${Math.min(PAGE, rows.length - state.shown)}개 / 남은 ${rows.length - state.shown}개)`;
}

// ── 상세 시트 ──────────────────────────────────────────────────────────
function openStock(code) {
  state.selected = code;
  $('#sheet').hidden = false;
  document.body.classList.add('no-scroll');
  $('#detail-head').innerHTML = '<span class="skeleton">불러오는 중…</span>';
  $('.sheet-body').scrollTop = 0;
  history.pushState({ sheet: true }, '');          // 뒤로가기 = 시트 닫기
  renderDetail();
}
function closeSheet(fromPop = false) {
  if ($('#sheet').hidden) return;
  $('#sheet').hidden = true;
  document.body.classList.remove('no-scroll');
  if (state.chart) { state.chart.destroy(); state.chart = null; }
  if (!fromPop && history.state?.sheet) history.back();
}

async function renderDetail() {
  const code = state.selected;
  const st = store.meta.stocks.find((s) => s.code === code);
  let series;
  try { series = await store.getSeries(code); } catch (e) { $('#detail-head').innerHTML = `<span class="c-up">상세 데이터를 불러오지 못했습니다 (${esc(e.message)})</span>`; return; }
  if (code !== state.selected) return;
  const tg = state.dateIdx, dates = store.meta.dates;
  const ev = evaluate(series, tg, state.params);
  if (state.chart) { state.chart.destroy(); state.chart = null; }
  $('#sheet-title').textContent = `${st.name} · ${st.code}`;
  if (!ev) {
    $('#detail-head').innerHTML = `<span class="c-flat">${dates[tg]}에는 이 종목의 데이터가 없습니다.</span>`;
    for (const id of ['line-table', 'reasons', 'warn-row', 'chart', 'chart-legend']) $(`#${id}`).innerHTML = '';
    return;
  }
  const dcls = ev.direction === 'up' ? 'c-up' : ev.direction === 'down' ? 'c-down' : 'c-flat';
  const verdict = ev.direction === 'none' ? '<span class="c-flat">탐지 없음</span>'
    : `<span class="grade ${ev.grade === '강' ? 'strong' : ''}">${ev.grade}</span> <span class="${dcls}">${ev.direction === 'up' ? '▲ 상승' : '▼ 하락'} 탐지</span>`;
  $('#detail-head').innerHTML = `
    <span class="nm-big">${esc(st.name)}</span><small>${st.code} · ${st.market} · 시총 ${fmtInt(st.mcap / 1e8)}억</small>
    <span class="px">${fmtInt(ev.close)}</span>${changeCell(ev.changePct)}
    <span>${verdict}</span><span class="num ${dcls}"><b>S ${fmtSigned(ev.score)}</b></span><small>${dates[tg]} 종가 기준</small>`;

  $('#line-table').innerHTML = `<thead><tr><th>기준선</th><th>선 값</th><th>위치</th><th>기울기</th><th>이격도</th></tr></thead><tbody>${[20, 60, 120, 240].map((L) => {
    const s = ev.lineStatus[L];
    if (!s) return `<tr><td>${L}일선</td><td colspan="4" class="c-flat">없음</td></tr>`;
    return `<tr><td><i class="dot" style="background:${MA_COLORS[L]}"></i>${L}일선</td><td>${fmtInt(s.ma)}</td>
      <td class="${s.above ? 'c-up' : 'c-down'}">${s.above ? '위 ▲' : '아래 ▼'}</td>
      <td class="${s.slopeUp ? 'c-up' : s.slopeUp === false ? 'c-down' : 'c-flat'}">${s.slopeUp == null ? '–' : s.slopeUp ? '↑' : '↓'}</td>
      <td>${s.disparity.toFixed(1)}</td></tr>`;
  }).join('')}</tbody>`;

  const parts = [...ev.events, ...ev.states.filter((s) => s.points !== 0)];
  $('#reasons').innerHTML = (parts.length ? parts.map((p) => `
    <li><span>${esc(p.label)}</span><span class="rp ${p.points > 0 ? 'c-up' : 'c-down'}">${p.points > 0 ? '+' : ''}${p.points.toFixed(2)}</span>
    <span class="rv">${esc(p.value)}</span></li>`).join('') : '<li><span class="c-flat">점수를 낸 신호가 없습니다.</span></li>')
    + `<li class="total"><span>합계 S</span><span class="rp ${dcls}">${fmtSigned(ev.score)}</span><span class="rv">${ev.direction === 'none' ? `탐지 임계 ±${state.params.threshold} 미만` : `${ev.grade} 등급`}</span></li>`;
  $('#warn-row').innerHTML = ev.warnings.map((w) => `<span class="chip warn">${esc(w)}</span>`).join('');

  const from = Math.max(0, tg - 249);
  const rows = chartRows(series, dates, from, tg);
  const marks = detectionsOf(series, from, tg, state.params).map((d) => ({ date: dates[d.t], direction: d.direction, grade: d.grade }));
  $('#chart-legend').innerHTML = [20, 60, 120, 240].map((L) => `<li><i style="background:${MA_COLORS[L]}"></i>${L}일선</li>`).join('')
    + '<li class="mk-up">▲ 과거 상승 탐지</li><li class="mk-down">▼ 과거 하락 탐지</li>';
  try { state.chart = drawStockChart($('#chart'), rows, marks); } catch {
    $('#chart').innerHTML = '<div class="empty">차트 라이브러리를 불러오지 못했습니다. 네트워크 연결을 확인하세요.</div>';
  }
}

// ── 컨트롤 ─────────────────────────────────────────────────────────────
function setDate(idx) {
  state.dateIdx = Math.min(store.meta.nDays - 1, Math.max(0, idx));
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
function showTab(name) {
  for (const sec of $$('.m-tab')) sec.hidden = sec.id !== `tab-${name}`;
  for (const b of $$('.m-tabs button')) b.setAttribute('aria-selected', String(b.dataset.tab === name));
  window.scrollTo({ top: 0 });
}
function showLoadError(e) {
  const file = location.protocol === 'file:';
  setStatus(`<b>데이터를 불러오지 못했습니다.</b> ${esc(e.message || e)}<br>` +
    (file ? '파일로 직접 열면 데이터를 읽지 못합니다. <code>python -m http.server -d web 8000</code> 실행 후 <code>http://localhost:8000/m/</code> 으로 접속하세요.'
      : '스냅샷이 없으면 <code>python -m pipeline.run_all --mock</code> 으로 생성하세요.'), 'error');
}
const syncBarHeight = () => document.documentElement.style.setProperty('--m-bar-h', `${$('.m-bar').offsetHeight}px`);

function bindEvents() {
  $('#date-slider').addEventListener('input', (e) => setDate(+e.target.value));
  $('#date-input').addEventListener('change', (e) => e.target.value && setDate(dateToIdx(e.target.value)));
  $('#date-prev').addEventListener('click', () => setDate(state.dateIdx - 1));
  $('#date-next').addEventListener('click', () => setDate(state.dateIdx + 1));

  $('.m-seg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-dir]');
    if (!b) return;
    state.dir = b.dataset.dir; state.shown = PAGE;
    for (const x of $$('.m-seg button')) x.setAttribute('aria-selected', String(x === b));
    renderList();
  });
  $('#m-search').addEventListener('input', (e) => { state.q = e.target.value; state.shown = PAGE; renderList(); });
  $('#m-more').addEventListener('click', () => { state.shown += PAGE; renderList(); });
  $('#m-list').addEventListener('click', (e) => { const li = e.target.closest('[data-code]'); if (li) openStock(li.dataset.code); });
  $('#m-list').addEventListener('keydown', (e) => { if (e.key === 'Enter') { const li = e.target.closest('[data-code]'); if (li) openStock(li.dataset.code); } });

  $('#sheet-close').addEventListener('click', () => closeSheet());
  window.addEventListener('popstate', () => closeSheet(true));

  for (const b of $$('.m-tabs button')) b.addEventListener('click', () => showTab(b.dataset.tab));

  // 필터
  $('[aria-label="시장"]').addEventListener('click', (e) => {
    const b = e.target.closest('[data-market]');
    if (!b) return;
    state.filters.market = b.dataset.market;
    for (const x of $$('[data-market]')) x.setAttribute('aria-checked', String(x === b));
    scheduleRecompute();
  });
  $('#mcap-min').addEventListener('input', (e) => { state.filters.minMcapEok = Math.max(0, parseFloat(e.target.value) || 0); scheduleRecompute(); });
  for (const [id, key] of [['ex-pref', 'exPref'], ['ex-etf', 'exEtf'], ['ex-spac', 'exSpac']]) {
    $(`#${id}`).addEventListener('input', (e) => { state.filters[key] = e.target.checked; scheduleRecompute(); });
  }

  // 파라미터
  $('#params-form').addEventListener('input', (e) => {
    if (!readParamInput(e, state.params)) return;
    saveParams(state.params);
    scheduleRecompute();
  });
  $('#params-reset').addEventListener('click', () => {
    state.params = defaultParams();
    saveParams(state.params); syncParamForm($('#params-form'), state.params); scheduleRecompute();
  });

  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => state.selected && !$('#sheet').hidden && renderDetail());
  window.addEventListener('resize', syncBarHeight);
}

async function init() {
  state.params = loadParams();
  buildParamForm($('#params-form'), state.params);
  bindEvents();
  syncBarHeight();
  setStatus('데이터 불러오는 중…');
  try { await store.init(); } catch (e) { showLoadError(e); $('#meta-line').textContent = '데이터를 불러오지 못했습니다.'; return; }

  const m = store.meta;
  $('#meta-line').textContent = `기준일 ${m.asOf} · 소스 ${m.source === 'mock' ? '모의 데이터' : m.source} · v${m.version}`;
  if (m.source === 'mock') { const b = $('#source-badge'); b.hidden = false; b.textContent = '모의 데이터'; }
  const slider = $('#date-slider');
  slider.max = m.nDays - 1;
  const di = $('#date-input');
  di.min = m.dates[0]; di.max = m.dates[m.nDays - 1];
  state.dateIdx = m.nDays - 1;
  slider.value = state.dateIdx; di.value = m.dates[state.dateIdx];
  clearStatus();
  syncBarHeight();
  backtest = initBacktest({ root: $('#bt-root'), getParams: () => state.params, getFilters: readFilters });
  await recompute();
  window.__ready = true;
}

init();
