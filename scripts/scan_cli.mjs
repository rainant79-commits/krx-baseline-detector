// 스냅샷(web/data)으로 상승·하락 탐지 수를 콘솔에 출력한다.
//   node scripts/scan_cli.mjs                 최근일 탐지 + 상위 종목
//   node scripts/scan_cli.mjs --days 60       최근 60거래일 일별 탐지 수 (0개/수백 개 점검용)
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { scanAll } from '../web/js/engine.js';
import { universeFromLatest, universeFromShards } from '../web/js/data.js';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'web', 'data');
const readJson = (f) => JSON.parse(readFileSync(join(dir, f), 'utf8'));
const argDays = process.argv.includes('--days') ? Number(process.argv[process.argv.indexOf('--days') + 1]) : 0;

if (!existsSync(join(dir, 'meta.json'))) {
  console.error('web/data/meta.json 없음 — 먼저 python -m pipeline.run_all --mock');
  process.exit(1);
}
const meta = readJson('meta.json');
const excluded = (it) => it.ex.length > 0;
const fmt = (r) => `${r.code} ${r.name.padEnd(8)} ${String(Math.round(r.close)).padStart(8)} ${(r.changePct ?? 0).toFixed(1).padStart(6)}% ` +
  `S=${r.score.toFixed(2).padStart(6)} ${r.grade} R=${r.R == null ? '-' : r.R.toFixed(1)}  ${[...r.events, ...r.states].filter((e) => e.points).map((e) => e.label).join(' | ')}`;

if (!argDays) {
  const u = universeFromLatest(meta, readJson('latest.json'));
  const items = u.items.filter((i) => !excluded(i));
  const res = scanAll(items, u.t);
  console.log(`기준일 ${meta.asOf} (${meta.source}) — 대상 ${res.stats.total}종목`);
  console.log(`상승 탐지 ${res.stats.up} / 하락 탐지 ${res.stats.down} / 강 ${res.stats.strong} / ADR ${res.stats.adr?.toFixed(1)}`);
  console.log('\n[상승 상위]'); res.up.slice(0, 5).forEach((r) => console.log(fmt(r)));
  console.log('\n[하락 상위]'); res.down.slice(0, 5).forEach((r) => console.log(fmt(r)));
  const n = res.stats.up + res.stats.down;
  if (n === 0) console.log('\n⚠ 탐지 0개: 임계(±3)·데이터·워밍업 확인 필요');
  else if (n > 200) console.log('\n⚠ 탐지 200개 초과: 임계값이 너무 낮거나 시장 전체 급변일일 수 있음');
} else {
  const shards = [];
  for (let i = 0; i < meta.shards; i++) shards.push(readJson(`series/shard-${String(i).padStart(3, '0')}.json`));
  const u = universeFromShards(meta, shards);
  const items = u.items.filter((i) => !excluded(i));
  console.log('날짜        대상  상승  하락  강');
  const counts = [];
  for (let t = u.t - argDays + 1; t <= u.t; t++) {
    const { stats } = scanAll(items, t);
    counts.push(stats.up + stats.down);
    console.log(`${u.dates[t]} ${String(stats.total).padStart(5)} ${String(stats.up).padStart(5)} ${String(stats.down).padStart(5)} ${String(stats.strong).padStart(3)}`);
  }
  const avg = counts.reduce((a, b) => a + b, 0) / counts.length;
  console.log(`\n일 평균 탐지 ${avg.toFixed(1)}개 (최소 ${Math.min(...counts)}, 최대 ${Math.max(...counts)})`);
}
