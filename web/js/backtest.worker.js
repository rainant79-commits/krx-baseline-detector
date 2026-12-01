// 백테스트 Web Worker (module worker). 전체 이력은 워커가 직접 불러와 메인 스레드와 복사하지 않는다.
//
// 메시지
//   → {type:'run', id, params, opts, filters}    실행 (이전 실행은 자동 취소)
//   → {type:'cancel'}                            진행 중 작업 취소
//   ← {type:'loading', loaded, total}            전체 이력 로딩 진행
//   ← {type:'progress', id, done, total}
//   ← {type:'result', id, result}  |  {type:'cancelled', id}  |  {type:'error', id, message}
import { runBacktest } from './backtest.js';
import { universeFromShards, passesFilter } from './data.js';

const DATA = new URL('../data/', import.meta.url);
let loaded = null;       // Promise<{meta, universe}>
let activeId = 0;

async function fetchJson(rel) {
  const res = await fetch(new URL(rel, DATA));
  if (!res.ok) throw new Error(`${rel} → HTTP ${res.status}`);
  return res.json();
}

function load() {
  if (!loaded) {
    loaded = (async () => {
      const meta = await fetchJson('meta.json');
      const shards = [];
      for (let i = 0; i < meta.shards; i++) {
        self.postMessage({ type: 'loading', loaded: i, total: meta.shards });
        shards.push(await fetchJson(`series/shard-${String(i).padStart(3, '0')}.json`));
      }
      self.postMessage({ type: 'loading', loaded: meta.shards, total: meta.shards });
      return { meta, universe: universeFromShards(meta, shards) };
    })();
    loaded.catch(() => { loaded = null; });
  }
  return loaded;
}

self.onmessage = async (e) => {
  const m = e.data;
  if (m.type === 'cancel') { activeId = -1; return; }
  if (m.type !== 'run') return;
  const id = m.id;
  activeId = id;
  try {
    const { meta, universe } = await load();
    if (activeId !== id) { self.postMessage({ type: 'cancelled', id }); return; }
    const items = universe.items.filter((it) => passesFilter(it, m.filters));
    const result = await runBacktest(
      { items, dates: meta.dates, params: m.params, opts: m.opts },
      {
        isCancelled: () => activeId !== id,
        onProgress: (p) => self.postMessage({ type: 'progress', id, ...p }),
      },
    );
    if (result.cancelled) self.postMessage({ type: 'cancelled', id });
    else self.postMessage({ type: 'result', id, result });
  } catch (err) {
    self.postMessage({ type: 'error', id, message: String(err && err.message ? err.message : err) });
  }
};
