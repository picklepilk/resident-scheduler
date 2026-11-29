"""config.outerLns.neighborhoods: ["coverageMiss"] (round 3, S3): a targeted sub-solve at a missed coverage minimum."""

from __future__ import annotations

import datetime
import random
import time

from ortools.sat.python import cp_model

import solver.lns_outer as lo
from solver.build import build_model
from solver.io.payload import parse_payload
from solver.lns_outer import DEFAULT_EXTRA_NEIGHBORHOODS, NEIGHBORHOODS, OPTIONAL_NEIGHBORHOODS, _Neighborhoods, parse_outer_lns, run_outer_lns
from solver.model.objective import TIER_QUALITY, TIER_RANK
from solver.solve import _STAGE_NAMES, _configure_solver
from tests.helpers import make_payload, make_resident

SH = {"N": {"startH": 23, "durationH": 8, "type": "night", "area": "POD"},
      "D": {"startH": 7, "durationH": 12, "type": "day", "area": "POD"}}


def _payload(cov_min=2):
    dates = [(datetime.date(2026, 1, 5) + datetime.timedelta(days=i)).isoformat() for i in range(10)]
    return parse_payload(make_payload(
        residents=[make_resident(f"r{i}") for i in range(8)], shifts=SH, dates=dates,
        coverage={s: {d: {"min": cov_min, "max": 3} for d in dates} for s in SH}))


def _incumbent(payload, maximize_rank: bool):
    br = build_model(payload)
    if maximize_rank:
        br.model.maximize(br.objective.stage_exprs[TIER_RANK])  # leaves coverage misses to fix
    else:
        br.model.minimize(br.objective.stage_exprs[TIER_RANK])
    s = _configure_solver(payload, allow_repair_hint=False)
    s.parameters.max_time_in_seconds = 4
    assert s.status_name(s.solve(br.model)) in ("OPTIMAL", "FEASIBLE")
    return br, s


def _tiers(br, s):
    return {n: round(s.value(br.objective.stage_exprs[n])) for n in _STAGE_NAMES}


def _run(payload, br, s, neighborhoods=("coverageMiss",), budget=6.0, **kw):
    return run_outer_lns(
        payload, br, s, _STAGE_NAMES, TIER_QUALITY, lambda: _configure_solver(payload, allow_repair_hint=False),
        deadline=time.time() + budget, sub_solve_seconds=2, seed=3, neighborhoods=neighborhoods, **kw)


def test_names_are_opt_in_and_appended_last():
    assert OPTIONAL_NEIGHBORHOODS[:3] == ("eligibilityGroup", "nightCleanup", "qualityWorst")
    assert "coverageMiss" in OPTIONAL_NEIGHBORHOODS and "coverageMiss" not in DEFAULT_EXTRA_NEIGHBORHOODS
    assert "coverageMiss" not in parse_outer_lns({}).neighborhoods
    assert "coverageMiss" not in parse_outer_lns(None).neighborhoods
    assert parse_outer_lns({"neighborhoods": ["coverageMiss"]}).neighborhoods == ("coverageMiss",)
    assert parse_outer_lns({"neighborhoods": ["nightCleanup", "qualityWorst", "coverageMiss"]}).neighborhoods == ("nightCleanup", "qualityWorst", "coverageMiss")


def test_picker_frees_window_around_a_missed_shift_and_its_residents():
    payload = _payload()
    br, s = _incumbent(payload, True)
    hood = _Neighborhoods(payload, br.store, br.objective, random.Random(11))
    misses = hood.coverage_misses(s)
    assert misses, "fixture must leave a coverage miss"
    sid, date = misses[random.Random(11).randrange(len(misses))]  # the picker's own first draw
    free = hood.coverage_miss(s)
    i = hood.date_index[date]
    win = set(hood.dates[max(0, i - 2):i + 3])
    assert free and {k[2] for k in free} <= win
    vals = list(s.response_proto.solution)
    eligible = {r for (r, s2, d) in br.store.x if s2 == sid and d == date}
    holders = {r for (r, s2, d), v in br.store.x.items() if d in win and vals[v.index] == 1 and payload.shifts[s2].area == payload.shifts[sid].area}
    freed_rids = {k[0] for k in free}
    assert freed_rids == eligible | holders
    for r in freed_rids:  # every x of those residents on every window date
        assert {k for k in hood.by_resident[r] if k[2] in win} <= free


def test_never_offered_without_a_miss_and_costs_nothing():
    payload = _payload(cov_min=1)
    br, s = _incumbent(payload, False)
    assert not _Neighborhoods(payload, br.store, br.objective, random.Random(1)).coverage_misses(s)
    best, rep = _run(payload, br, s, budget=3.0)
    assert rep["byNeighborhood"]["coverageMiss"]["tried"] == 0
    assert rep["coverageMiss"]["missesAtStart"] == 0 and rep["coverageMiss"]["missesAtEnd"] == 0
    assert rep["iterations"] > 0


def test_accepted_step_lowers_rank_never_worsens_other_tiers_and_retightens_bounds(monkeypatch):
    clones = []
    orig = cp_model.CpModel.clone

    def spy(self):
        c = orig(self)
        clones.append(c)
        return c

    monkeypatch.setattr(cp_model.CpModel, "clone", spy)
    payload = _payload()
    br, s = _incumbent(payload, True)
    before = _tiers(br, s)
    assert before[TIER_RANK] > 0
    best, rep = _run(payload, br, s, parallel=2, budget=8.0)
    after = _tiers(br, best)
    assert after[TIER_RANK] < before[TIER_RANK]
    for n in _STAGE_NAMES:
        if n not in (TIER_RANK, TIER_QUALITY):
            assert after[n] <= before[n], n
    assert tuple(after[n] for n in _STAGE_NAMES) < tuple(before[n] for n in _STAGE_NAMES)
    cm = rep["byNeighborhood"]["coverageMiss"]
    assert cm["tried"] > 0 and cm["accepted"] >= 1
    assert rep["coverageMiss"]["missesAtEnd"] <= rep["coverageMiss"]["missesAtStart"]
    assert rep["coverageMiss"]["missesAtStart"] > 0
    # Stored `tier <= value` bounds on EVERY clone follow the incumbent (clones: 2 shared + dedicated).
    assert len(clones) == 3
    neg = -(2 ** 62)

    def _ubs(m):
        return {list(k.linear.domain)[1] for k in m.proto.constraints if k.has_linear and len(k.linear.domain) == 2 and k.linear.domain[0] < neg}

    orig_ubs = _ubs(br.model)  # the shared model keeps the creation-time bounds; the rank one is `before - offset`
    drop = before[TIER_RANK] - after[TIER_RANK]
    for c in clones:
        ubs = _ubs(c)
        assert any(u - drop in ubs and u not in ubs for u in orig_ubs)  # the rank bound moved down by exactly the gain


def test_default_path_chooser_sees_the_unfiltered_stats(monkeypatch):
    seen = []
    orig = lo._choose

    def spy(stats, rng, iteration, chooser="success", history=None):
        seen.append((tuple(stats), iteration))
        return orig(stats, rng, iteration, chooser, history)

    monkeypatch.setattr(lo, "_choose", spy)
    payload = _payload()
    br, s = _incumbent(payload, False)
    _run(payload, br, s, neighborhoods=(), budget=3.0)
    assert seen and all(names == NEIGHBORHOODS for names, _ in seen)
    assert [i for _, i in seen] == list(range(len(seen)))
