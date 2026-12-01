// 백테스트 UI (F7). 계산은 backtest.worker.js(Web Worker)에서 하고, 여기서는 실행·진행률·결과 표만 다룬다.
const $ = (s, r) => r.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const GROUPS = { up: '상승 탐지', down: '하락 탐지', base: '전체 종목 (기준선)' };
const SEGS = { tune: '튜닝 (앞 2/3)', valid: '검증 (뒤 1/3)', all: '전체' };
const REGIMES = { bull: '상승장', bear: '하락장', flat: '횡보장' };
const HOLDS = [1, 5, 20];

const pct = (x, d = 2) => (x == null ? '–' : `${x > 0 ? '+' : ''}${(x * 100).toFixed(d)}%`);
const pp = (x) => (x == null ? '–' : `${x > 0 ? '▲ +' : x < 0 ? '▼ ' : ''}${(x * 100).toFixed(2)}%p`);
const sgnCls = (x) => (x == null || x === 0 ? 'c-flat' : x > 0 ? 'c-up' : 'c-down');

export function initBacktest({ root, getParams, getFilters }) {
  const st = { hold: 5, seg: 'valid', result: null, running: false, hasRun: false, worker: null, runId: 0, timer: 0, t0: 0 };

  root.innerHTML = `
    <div class="bt-controls">
      <div class="field"><span class="lbl" id="bt-hold-lbl">보유기간</span>
        <div class="pills" role="radiogroup" aria-labelledby="bt-hold-lbl">
          ${HOLDS.map((n) => `<button type="button" class="pill" role="radio" data-hold="${n}" aria-checked="${n === st.hold}">${n}일</button>`).join('')}
        </div></div>
      <div class="field"><label for="bt-entry">진입가</label>
        <select id="bt-entry"><option value="nextOpen">다음 거래일 시가 (t+1)</option><option value="close">신호일 종가 (t)</option></select></div>
      <div class="field"><label for="bt-cost">왕복 비용 (%)</label>
        <input type="number" id="bt-cost" value="0.2" min="0" step="0.05" inputmode="decimal"></div>
      <button type="button" class="btn" id="bt-run">백테스트 실행</button>
    </div>
    <div id="bt-progress" class="bt-progress" hidden><progress max="100" value="0"></progress><span></span></div>
    <div id="bt-out"></div>
    <p class="hint bt-note">진입 = 신호 다음 거래일 시가(옵션: 신호일 종가), 청산 = 보유기간 후 종가. 상장폐지 종목은 마지막 종가로 청산. 비용은 탐지군에만 부과(상승군 r−c, 하락군 r+c)하며
      <b>실제 수수료·거래세율은 확인 필요</b>. 시장 국면 = 시총 가중 시장지수의 직전 60거래일 수익률(±5% 초과 시 상승장·하락장). 보유기간이 겹쳐 표본은 서로 독립이 아니며,
      표본 30건 미만은 회색으로 표시합니다. <b>과거 성과는 미래 수익을 보장하지 않습니다.</b></p>`;

  const out = $('#bt-out', root);
  const bar = $('#bt-progress', root);

  // ── 렌더 ───────────────────────────────────────────────────────────
  function statCells(s, group, min) {
    if (!s) return `<td class="num low">0 <span class="chip warn">표본 부족</span></td><td class="num low" colspan="5">–</td>`;
    const low = s.n < min;
    const tag = low ? ' <span class="chip warn">표본 부족</span>' : '';
    const hit = s.hit == null ? '–' : `${(s.hit * 100).toFixed(1)}%`;
    const ex = group === 'base' ? '<span class="c-flat">기준</span>' : `<b class="${sgnCls(s.excess)}">${pp(s.excess)}</b>`;
    return `<td class="num">${s.n.toLocaleString('ko-KR')}${tag}</td><td class="num">${pct(s.mean)}</td><td class="num">${pct(s.median)}</td>
      <td class="num">${hit}</td><td class="num">${pct(s.meanNet)}</td><td class="num">${ex}</td>`;
  }
  const row = (label, s, group, min, extra = '') =>
    `<tr class="${!s || s.n < min ? 'low' : ''} g-${group}"><th scope="row">${extra}${esc(label)}</th>${statCells(s, group, min)}</tr>`;
  const head = (first) => `<thead><tr><th>${first}</th><th class="num">표본</th><th class="num">평균</th><th class="num">중앙값</th><th class="num">적중률</th><th class="num">비용 차감 평균</th><th class="num">초과수익</th></tr></thead>`;

  function render() {
    const r = st.result;
    if (!r) { out.innerHTML = '<p class="empty">“백테스트 실행”을 누르면 전체 이력을 불러와 검증 구간의 모든 거래일을 계산합니다. (처음 한 번은 로딩이 필요합니다)</p>'; return; }
    if (r.error) { out.innerHTML = `<p class="empty c-up">${esc(r.error)}</p>`; return; }
    const N = st.hold, min = r.config.minSample;
    const S = (g, seg, rg = 'all', gr = 'all') => r.stats[g]?.[N]?.[seg]?.[rg]?.[gr];

    const v = { up: S('up', 'valid'), down: S('down', 'valid'), base: S('base', 'valid') };
    const card = (title, s, group) => {
      const low = !s || s.n < min;
      const ex = s?.excess;
      return `<div class="bt-card ${group} ${low ? 'low' : ''}">
        <span class="k">${title} · 검증 구간 · ${N}일 보유</span>
        <span class="v ${low ? '' : sgnCls(ex)}">${s ? pp(ex) : '–'}</span>
        <span class="sub">초과수익 = 탐지군 평균 − 기준선 평균${s ? ` · 비용 차감 후 ${pp(s.excessNet)}` : ''}${low ? ' · <span class="chip warn">표본 부족</span>' : ''}</span></div>`;
    };
    const rg = r.range;
    const segRows = ['tune', 'valid'].map((seg) => `
      <tbody><tr class="seg-head"><th colspan="7">${SEGS[seg]} · ${seg === 'tune' ? `${rg.start} ~ ${rg.splitDate} 직전 (${rg.tuneDays}일)` : `${rg.splitDate} ~ ${rg.end} (${rg.validDays}일)`}</th></tr>
      ${['up', 'down', 'base'].map((g) => row(GROUPS[g], S(g, seg), g, min)).join('')}</tbody>`).join('');

    const seg = st.seg;
    const gradeRows = [['up', 'strong', '강'], ['up', 'normal', '보통'], ['down', 'strong', '강'], ['down', 'normal', '보통']]
      .map(([g, gr, lbl]) => row(`${GROUPS[g]} · ${lbl}`, S(g, seg, 'all', gr), g, min)).join('');
    const regimeRows = Object.keys(REGIMES).map((rk) => `
      <tr class="seg-head"><th colspan="7">${REGIMES[rk]} <small>${r.regimeDays[rk].toLocaleString('ko-KR')}거래일 (전 구간)</small></th></tr>
      ${['up', 'down', 'base'].map((g) => row(GROUPS[g], S(g, seg, rk), g, min)).join('')}`).join('');

    out.innerHTML = `
      <div class="bt-meta">대상 ${rg.start} ~ ${rg.end} (${(rg.tuneDays + rg.validDays).toLocaleString('ko-KR')}거래일) ·
        탐지 누적 상승 ${r.detected.up.toLocaleString('ko-KR')} / 하락 ${r.detected.down.toLocaleString('ko-KR')} ·
        진입 ${r.config.entry === 'close' ? '신호일 종가' : '다음 거래일 시가'} · 비용 ${(r.config.costRate * 100).toFixed(2)}% · 소요 ${(r.elapsedMs / 1000).toFixed(1)}초</div>
      <div class="bt-cards">${card('상승 탐지군', v.up, 'up')}${card('하락 탐지군', v.down, 'down')}
        <div class="bt-card base"><span class="k">전체 종목(기준선) · 검증 구간 · ${N}일 보유</span><span class="v">${pct(v.base?.mean)}</span>
        <span class="sub">그날 평가된 모든 종목의 평균 수익률 · 표본 ${v.base ? v.base.n.toLocaleString('ko-KR') : 0}</span></div></div>
      <h3>구간 × 집단 <small>(튜닝에서 본 규칙이 검증에서도 유지되는지 비교)</small></h3>
      <div class="table-wrap"><table class="bt">${head('구간 · 집단')}${segRows}</table></div>
      <div class="bt-seg"><h3>세부 분해</h3>
        <div class="pills" role="tablist" aria-label="분해 대상 구간">${Object.keys(SEGS).map((k) => `<button type="button" class="pill" role="tab" data-seg="${k}" aria-selected="${k === seg}">${SEGS[k].split(' ')[0]}</button>`).join('')}</div></div>
      <h4 class="bt-sub">등급별 (${SEGS[seg].split(' ')[0]} 구간)</h4>
      <div class="table-wrap"><table class="bt">${head('집단 · 등급')}<tbody>${gradeRows}</tbody></table></div>
      <h4 class="bt-sub">시장 국면별 (${SEGS[seg].split(' ')[0]} 구간)</h4>
      <div class="table-wrap"><table class="bt">${head('국면 · 집단')}<tbody>${regimeRows}</tbody></table></div>`;
  }

  // ── 워커 ───────────────────────────────────────────────────────────
  function showProgress(text, value) {
    bar.hidden = false;
    $('span', bar).textContent = text;
    const p = $('progress', bar);
    if (value == null) p.removeAttribute('value'); else p.value = value;
  }

  function ensureWorker() {
    if (st.worker) return st.worker;
    const w = new Worker(new URL('./backtest.worker.js', import.meta.url), { type: 'module' });
    w.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'loading') { if (st.running) showProgress(`전체 이력을 불러오는 중… (${m.loaded}/${m.total})`, (m.loaded / m.total) * 100); return; }
      if (m.id !== st.runId) return;                       // 취소·교체된 실행의 메시지는 무시
      if (m.type === 'progress') showProgress(`계산 중… ${m.done}/${m.total}거래일 (${Math.round((m.done / m.total) * 100)}%)`, (m.done / m.total) * 100);
      else if (m.type === 'result') {
        st.running = false; bar.hidden = true; st.result = m.result;
        window.__btMs = performance.now() - st.t0;
        render();
      } else if (m.type === 'error') {
        st.running = false; bar.hidden = true;
        out.innerHTML = `<p class="empty c-up">백테스트 실패: ${esc(m.message)}</p>`;
      }
    };
    w.onerror = (e) => { st.running = false; bar.hidden = true; out.innerHTML = `<p class="empty c-up">워커를 시작하지 못했습니다: ${esc(e.message || '알 수 없는 오류')}</p>`; };
    st.worker = w;
    return w;
  }

  function start() {
    clearTimeout(st.timer);
    const id = ++st.runId;
    st.running = true; st.hasRun = true; st.t0 = performance.now();
    showProgress('시작하는 중…', null);
    const cost = parseFloat($('#bt-cost', root).value);
    ensureWorker().postMessage({
      type: 'run', id, params: getParams(), filters: getFilters(),
      opts: { entry: $('#bt-entry', root).value, costRate: Number.isFinite(cost) ? Math.max(0, cost) / 100 : 0.002 },
    });
  }

  /** 파라미터·필터가 바뀌면 진행 중 계산을 취소하고, 한 번이라도 실행했다면 잠시 후 다시 계산한다. */
  function invalidate() {
    if (!st.hasRun) return;
    if (st.running && st.worker) st.worker.postMessage({ type: 'cancel' });
    clearTimeout(st.timer);
    showProgress('설정이 바뀌어 다시 계산합니다…', null);
    st.timer = setTimeout(start, 600);
  }

  // ── 이벤트 ─────────────────────────────────────────────────────────
  $('#bt-run', root).addEventListener('click', start);
  for (const id of ['bt-entry', 'bt-cost']) $(`#${id}`, root).addEventListener('change', invalidate);
  root.addEventListener('click', (e) => {
    const h = e.target.closest('[data-hold]');
    if (h) {
      st.hold = Number(h.dataset.hold);
      for (const b of root.querySelectorAll('[data-hold]')) b.setAttribute('aria-checked', String(b === h));
      render();
      return;
    }
    const s = e.target.closest('[data-seg]');
    if (s) { st.seg = s.dataset.seg; render(); }
  });

  render();
  return { invalidate, start, state: st };
}
