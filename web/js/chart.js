// 종목 상세 차트: TradingView Lightweight Charts (v4, CDN 전역 LightweightCharts)

export const MA_COLORS = { 20: '#E6B800', 60: '#1E8C86', 120: '#8b5cd6', 240: '#7b8494' };

function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function theme() {
  return {
    bg: cssVar('--card') || '#ffffff',
    text: cssVar('--muted') || '#667085',
    grid: cssVar('--line') || '#D6ECEA',
    border: cssVar('--line-strong') || '#B4DAD7',
    up: cssVar('--up-fill') || '#EF6C4A',
    down: cssVar('--down-fill') || '#5DADE2',
  };
}

/**
 * @param {HTMLElement} el
 * @param {Array} rows   chartRows() 결과
 * @param {Array} marks  [{date, direction, grade}]
 * @returns {{destroy():void}}
 */
export function drawStockChart(el, rows, marks) {
  const LW = window.LightweightCharts;
  if (!LW) throw new Error('chart-lib-missing');
  el.innerHTML = '';
  const c = theme();
  const chart = LW.createChart(el, {
    width: el.clientWidth,
    height: el.clientHeight,
    layout: { background: { type: 'solid', color: c.bg }, textColor: c.text, fontFamily: 'inherit' },
    grid: { vertLines: { color: c.grid }, horzLines: { color: c.grid } },
    rightPriceScale: { borderColor: c.border, scaleMargins: { top: 0.06, bottom: 0.26 } },
    timeScale: { borderColor: c.border, timeVisible: false, rightOffset: 4 },
    crosshair: { mode: 0 },
    localization: { locale: 'ko-KR' },
  });

  const candle = chart.addCandlestickSeries({
    upColor: c.up, downColor: c.down, borderUpColor: c.up, borderDownColor: c.down,
    wickUpColor: c.up, wickDownColor: c.down, priceLineVisible: false,
  });
  candle.setData(rows.map((r) => ({ time: r.date, open: r.open, high: r.high, low: r.low, close: r.close })));

  for (const L of [20, 60, 120, 240]) {
    const s = chart.addLineSeries({
      color: MA_COLORS[L], lineWidth: 1.5, priceLineVisible: false, lastValueVisible: false,
      crosshairMarkerVisible: false,
    });
    s.setData(rows.filter((r) => Number.isFinite(r.ma[L])).map((r) => ({ time: r.date, value: r.ma[L] })));
  }

  const vol = chart.addHistogramSeries({ priceFormat: { type: 'volume' }, priceScaleId: 'vol', lastValueVisible: false, priceLineVisible: false });
  chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.78, bottom: 0 } });
  vol.setData(rows.map((r) => ({
    time: r.date, value: r.volume,
    color: (r.close >= r.open ? c.up : c.down) + '66',
  })));

  const dates = new Set(rows.map((r) => r.date));
  candle.setMarkers(
    marks.filter((m) => dates.has(m.date)).sort((a, b) => (a.date < b.date ? -1 : 1)).map((m) => (
      m.direction === 'up'
        ? { time: m.date, position: 'belowBar', color: c.up, shape: 'arrowUp', text: m.grade === '강' ? '강' : '' }
        : { time: m.date, position: 'aboveBar', color: c.down, shape: 'arrowDown', text: m.grade === '강' ? '강' : '' }
    )),
  );
  chart.timeScale().fitContent();

  const ro = new ResizeObserver(() => chart.applyOptions({ width: el.clientWidth, height: el.clientHeight }));
  ro.observe(el);
  return { destroy() { ro.disconnect(); chart.remove(); } };
}
