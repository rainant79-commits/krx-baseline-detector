// 스냅샷 로딩·캐시 (PC·모바일 공유). base: 페이지 기준 data 폴더 경로 ('data/' 또는 '../data/').
import { universeFromLatest, universeFromShards, expandSeries } from './data.js';

export function createStore({ base = 'data/', onLoading = () => {}, onLoaded = () => {} } = {}) {
  const shardCache = new Map();
  const seriesCache = new Map();
  let loadingFull = null;

  async function fetchJson(rel) {
    const res = await fetch(base + rel);
    if (!res.ok) throw new Error(`${base + rel} → HTTP ${res.status}`);
    return res.json();
  }
  function getShard(i) {
    if (!shardCache.has(i)) {
      const p = fetchJson(`series/shard-${String(i).padStart(3, '0')}.json`);
      p.catch(() => shardCache.delete(i));
      shardCache.set(i, p);
    }
    return shardCache.get(i);
  }

  const store = {
    meta: null, latest: null, full: null,

    /** meta + latest 만 받는다 (첫 화면). */
    async init() {
      const [meta, latest] = await Promise.all([fetchJson('meta.json'), fetchJson('latest.json')]);
      store.meta = meta;
      store.latest = universeFromLatest(meta, latest);
      return store;
    },

    /** 전체 이력(모든 샤드) — 과거 기준일 계산용. */
    ensureFull() {
      if (store.full) return Promise.resolve();
      if (!loadingFull) {
        loadingFull = (async () => {
          const n = store.meta.shards;
          const shards = [];
          for (let i = 0; i < n; i++) {
            onLoading(i, n);
            shards.push(await getShard(i));
          }
          store.full = universeFromShards(store.meta, shards);
          onLoaded();
        })().finally(() => { loadingFull = null; });
      }
      return loadingFull;
    },

    /** 종목 한 개의 전체 이력 series (해당 샤드 1개만 로드). */
    async getSeries(code) {
      if (!seriesCache.has(code)) {
        const st = store.meta.stocks.find((s) => s.code === code);
        const shard = await getShard(st.shard);
        seriesCache.set(code, expandSeries(shard.stocks[code], store.meta.nDays));
      }
      return seriesCache.get(code);
    },

    /** 기준일 인덱스로 스캔 가능한 유니버스. 지금 갖고 있는 데이터로 불가능하면 null. */
    universeFor(dateIdx) {
      if (store.full) return { items: store.full.items, t: dateIdx };
      if (dateIdx === store.meta.nDays - 1) return { items: store.latest.items, t: store.latest.t };
      return null;
    },
  };
  return store;
}
