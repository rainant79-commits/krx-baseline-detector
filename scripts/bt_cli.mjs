// 스냅샷 전체 이력으로 백테스트를 돌려 결과와 소요 시간을 출력한다.
//   node scripts/bt_cli.mjs [--hold 5] [--entry close] [--cost 0.2]
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { runBacktest } from '../web/js/backtest.js';
import { universeFromShards, passesFilter } from '../web/js/data.js';

const arg = (k, d) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : d);
const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'web', 'data');
const readJson = (f) => JSON.parse(readFileSync(join(dir, f), 'utf8'));

const t0 = performance.now();
const meta = readJson('meta.json');
const shards = [];
for (let i = 0; i < meta.shards; i++) shards.push(readJson(`series/shard-${String(i).padStart(3, '0')}.json`));
const u = universeFromShards(meta, shards);
const loadMs = performance.now() - t0;

const filters = { market: 'ALL', minMcap: 0, exPref: true, exEtf: true, exSpac: true };
const items = u.items.filter((it) => passesFilter(it, filters));
const entry = arg('--entry', 'nextOpen');
const costRate = Number(arg('--cost', '0.2')) / 100;
const hold = Number(arg('--hold', '5'));

const t1 = performance.now();
const res = await runBacktest({ items, dates: meta.dates, opts: { entry, costRate } }, { yielder: async () => {} });
const calcMs = performance.now() - t1;
if (res.error) { console.error(res.error); process.exit(1); }

const pct = (x) => (x == null ? '   –   ' : `${x >= 0 ? '+' : ''}${(x * 100).toFixed(2)}%`.padStart(8));
console.log(`로딩 ${loadMs.toFixed(0)}ms / 백테스트 ${calcMs.toFixed(0)}ms (${res.evaluatedDays}거래일 × ${items.length}종목)`);
console.log(`검증 구간 ${res.range.start}~${res.range.end}, 튜닝 ${res.range.tuneDays}일 / 검증 ${res.range.validDays}일 (분할 ${res.range.splitDate})`);
console.log(`국면 일수`, res.regimeDays, `탐지 누적`, res.detected, `진입=${entry} 비용=${(costRate * 100).toFixed(2)}%\n`);
for (const seg of ['tune', 'valid', 'all']) {
  console.log(`[${seg}] ${hold}일 보유`);
  for (const g of ['up', 'down', 'base']) {
    const s = res.stats[g]?.[hold]?.[seg]?.all?.all;
    if (!s) continue;
    console.log(`  ${g.padEnd(4)} n=${String(s.n).padStart(6)} 평균${pct(s.mean)} 중앙${pct(s.median)} 적중 ${(s.hit * 100).toFixed(1)}%  비용차감${pct(s.meanNet)}  초과${pct(s.excess)}`);
  }
}
