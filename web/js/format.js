// 화면 공용 포맷터 (PC·모바일 공유)
export const fin = Number.isFinite;
export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const fmtInt = (n) => (fin(n) ? Math.round(n).toLocaleString('ko-KR') : '–');
export const fmtSigned = (n, d = 2) => (fin(n) ? `${n > 0 ? '+' : ''}${n.toFixed(d)}` : '–');

/** 등락률 셀 (▲▼ 병기, 색만으로 구분하지 않음) */
export function changeCell(p) {
  if (!fin(p)) return '<span class="c-flat">–</span>';
  if (p > 0) return `<span class="c-up">▲ ${p.toFixed(2)}%</span>`;
  if (p < 0) return `<span class="c-down">▼ ${Math.abs(p).toFixed(2)}%</span>`;
  return '<span class="c-flat">– 0.00%</span>';
}

/** 탐지 근거 짧은 배지. max 개까지 표시하고 나머지는 +n. */
export function badgesOf(r, max = 5) {
  const chips = [];
  const add = (txt, cls, title) => chips.push({ txt, cls, title });
  for (const e of r.events) {
    const pos = e.points > 0;
    const L = e.key.slice(1);
    let txt;
    switch (e.key[0]) {
      case 'A': txt = `${L}일선 ${pos ? '돌파' : '이탈'}`; break;
      case 'B': txt = `${L} ${pos ? '골든' : '데드'}`; break;
      case 'C': txt = `${L}일선 기울기 ${pos ? '↑' : '↓'}`; break;
      case 'D': txt = `${L}일선 ${pos ? '지지' : '저항'}`; break;
      default: txt = e.label;
    }
    add(txt, pos ? 'pos' : 'neg', e.label);
  }
  for (const s of r.states) {
    if (!s.points) continue;
    const pos = s.points > 0;
    add(s.key === 'E' ? `${Math.abs(s.points) >= 1.99 ? (pos ? '완전 정배열' : '완전 역배열') : `배열 ${fmtSigned(s.points)}`}` : `기울기 ${pos ? '↑' : '↓'}`,
      pos ? 'pos' : 'neg', s.label);
  }
  for (const w of r.warnings) {
    if (w.startsWith('과열') || w.startsWith('침체')) add(w.slice(0, 2), 'warn', w);
    else add(w.replace('일선', '선'), 'warn', w);
  }
  const shown = chips.slice(0, max).map((c) => `<span class="chip ${c.cls}" title="${esc(c.title)}">${esc(c.txt)}</span>`);
  if (chips.length > max) shown.push(`<span class="chip" title="${esc(chips.slice(max).map((c) => c.title).join(' / '))}">+${chips.length - max}</span>`);
  return `<div class="badges">${shown.join('')}</div>`;
}
