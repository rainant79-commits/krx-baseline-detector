import json
from pathlib import Path

import pandas as pd
import pytest

from pipeline import build_snapshot as BS
from pipeline import clean as CL
from pipeline import config as C
from pipeline import features as FT
from pipeline import mock


@pytest.fixture(scope="module")
def snap(tmp_path_factory):
    raw, _ = mock.generate()
    cleaned, _ = CL.clean(raw)
    feat = FT.compute_features(cleaned)
    out = tmp_path_factory.mktemp("web_data")
    sizes = BS.build(cleaned, feat, out, source="mock")
    return {"dir": out, "sizes": sizes, "clean": cleaned, "meta": json.loads((out / "meta.json").read_text(encoding="utf-8"))}


def read(snap, name):
    return json.loads((snap["dir"] / name).read_text(encoding="utf-8"))


def test_meta_schema(snap):
    m = snap["meta"]
    for k in ["version", "source", "asOf", "generatedAt", "nDays", "latestDays", "shards", "dates", "stocks"]:
        assert k in m, k
    assert m["source"] == "mock"
    assert len(m["dates"]) == m["nDays"]
    assert m["dates"] == sorted(m["dates"])
    st = m["stocks"][0]
    for k in ["code", "name", "market", "mcap", "ex", "s", "e", "shard"]:
        assert k in st, k
    assert len(m["stocks"]) == 300


def test_last_trading_day_matches(snap):
    last = snap["clean"]["date"].max().strftime("%Y-%m-%d")
    assert snap["meta"]["asOf"] == last == snap["meta"]["dates"][-1]


def test_first_load_size_limit(snap):
    first = snap["sizes"]["meta.json"] + snap["sizes"]["latest.json"]
    assert first <= C.SNAPSHOT_FIRST_LOAD_MAX_BYTES
    on_disk = (snap["dir"] / "meta.json").stat().st_size + (snap["dir"] / "latest.json").stat().st_size
    assert on_disk == first


def test_latest_schema_and_membership(snap):
    latest = read(snap, "latest.json")
    L = snap["meta"]["latestDays"]
    assert latest["days"] == L == C.SNAPSHOT_LATEST_DAYS
    # 마지막 거래일에 거래 중인 종목만 (상장폐지 종목 제외), 신규상장은 포함
    alive = {s["code"] for s in snap["meta"]["stocks"] if s["e"] == snap["meta"]["nDays"] - 1}
    assert set(latest["stocks"]) == alive and len(alive) == 299
    for entry in latest["stocks"].values():
        assert entry["s"] == 0
        for k in ["o", "h", "l", "c", "v", "va", "m20", "m60", "m120", "m240"]:
            assert len(entry[k]) == L, k


def test_shards_cover_all_stocks_and_match_latest(snap):
    meta, latest = snap["meta"], read(snap, "latest.json")
    seen = {}
    for i in range(meta["shards"]):
        shard = read(snap, f"series/shard-{i:03d}.json")
        assert len(shard["stocks"]) <= C.SNAPSHOT_SHARD_SIZE
        seen.update(shard["stocks"])
    assert set(seen) == {s["code"] for s in meta["stocks"]}
    for st in meta["stocks"]:
        ent = seen[st["code"]]
        assert len(ent["c"]) == st["e"] - st["s"] + 1 == len(ent["m240"])
        if st["code"] in latest["stocks"]:
            assert ent["c"][-snap["meta"]["latestDays"]:] == latest["stocks"][st["code"]]["c"]
            assert ent["m60"][-7:] == latest["stocks"][st["code"]]["m60"]


def test_new_listing_start_offset_and_delisting(snap):
    n = snap["meta"]["nDays"]
    lens = {s["code"]: s["e"] - s["s"] + 1 for s in snap["meta"]["stocks"]}
    assert sum(1 for v in lens.values() if v == C.MOCK_NEW_LISTING_DAYS) == 2
    assert sum(1 for s in snap["meta"]["stocks"] if s["e"] < n - 1) == 1      # 상장폐지 종목 보존


def test_values_rounded_and_nulls(snap):
    shard = read(snap, "series/shard-000.json")
    ent = next(iter(shard["stocks"].values()))
    assert ent["m240"][0] is None                         # 워밍업 구간
    assert all(isinstance(x, int) for x in ent["v"])
    assert all(x is None or round(x, 2) == x for x in ent["m60"])


def test_old_shards_removed(tmp_path):
    (tmp_path / "series").mkdir()
    (tmp_path / "series" / "shard-099.json").write_text("{}")
    raw, _ = mock.generate()
    cleaned, _ = CL.clean(raw[raw["code"].isin(raw["code"].unique()[:3])])
    BS.build(cleaned, FT.compute_features(cleaned), tmp_path, source="mock")
    assert not (tmp_path / "series" / "shard-099.json").exists()
