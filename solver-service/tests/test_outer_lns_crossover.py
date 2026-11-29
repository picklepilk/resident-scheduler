"""config.outerLns.crossover (round 3, S4): free only the resident-days where the incumbent differs from another solution."""

from __future__ import annotations

import dataclasses
import datetime
import random
import time

from solver.build import build_model
from solver.io.payload import ScopeConfig, parse_payload
from solver.lns_outer import MAX_CROSSOVER_SOLUTIONS, OPTIONAL_NEIGHBORHOODS, _Neighborhoods, parse_outer_lns, run_outer_lns
from solver.model.objective import TIER_QUALITY, TIER_RANK
from solver.solve import _STAGE_NAMES, _configure_solver
from tests.helpers import make_payload, make_resident

SH = {"N": {"startH": 23, "durationH": 8, "type": "night", "area": "POD"},
      "D": {"startH": 7, "durationH": 12, "type": "day", "area": "POD"}}
DATES = [(datetime.date(2026, 1, 5) + datetime.timedelta(days=i)).isoformat() for i in range(10)]


def _payload(locked=()):
    raw = make_payload(
        residents=[make_resident(f"r{i}") for i in range(8)], shifts=SH, dates=DATES,
        coverage={s: {d: {"min": 1, "max": 3} for d in DATES} for s in SH})
    raw["locked"] = [{"residentId": r, "date": d, "shiftId": s} for r, d, s in locked]
    return parse_payload(raw)


def _solve(payload, bad_rank=None):
    """bad_rank None: 3 s minimization of the whole objective (the good alternative). Else: a poor incumbent, the
    quality tier maximized with the rank tier held <= bad_rank, so the LNS can still gain on quality."""
    br = build_model(payload)
    if bad_rank is not None:
        br.model.add(br.objective.stage_exprs[TIER_RANK] <= bad_rank)
        br.model.maximize(br.objective.stage_exprs[TIER_QUALITY])
    s = _configure_solver(payload, allow_repair_hint=False)
    s.parameters.max_time_in_seconds = 3
    assert s.status_name(s.solve(br.model)) in ("OPTIMAL", "FEASIBLE")
    return br, s


def _assign(br, s) -> dict:
    return {(r, d): sid for (r, sid, d), v in br.store.x.items() if s.value(v) == 1}


def _cells(assign: dict) -> tuple:
    return tuple((r, d, sid) for (r, d), sid in sorted(assign.items()))


def _tiers(br, s):
    return {n: round(s.value(br.objective.stage_exprs[n])) for n in _STAGE_NAMES}


_CACHE: dict = {}


def _pair():
    """(payload, bad incumbent (br, s), good alternative assignment)."""
    if not _CACHE:
        payload = _payload()
        good = _solve(payload)
        bad = _solve(payload, _tiers(*good)[TIER_RANK])
        _CACHE["v"] = (payload, bad, _assign(*good))
    return _CACHE["v"]


def _hood(payload, br, seed=5):
    return _Neighborhoods(payload, br.store, br.objective, random.Random(seed))


def test_parse_is_lenient_capped_and_never_raises():
    cell = {"residentId": "a", "date": "2026-01-05", "shiftId": "D"}
    assert parse_outer_lns({}).crossover == ()
    for junk in (None, 5, "x", [], {}, {"solutions": 3}, {"solutions": None}, {"solutions": [None, 4, "x", {}, []]}):
        assert parse_outer_lns({"crossover": junk}).crossover == ()
    got = parse_outer_lns({"crossover": {"solutions": [
        [cell, None, 7, {"residentId": "a"}, {"residentId": 1, "date": "d", "shiftId": "D"}, {"residentId": "b", "date": "2026-01-06", "shiftId": "N"}],
        "nope", [], [{"residentId": "x"}],
        [cell], [cell], [cell]]}}).crossover
    assert got[0] == (("a", "2026-01-05", "D"), ("b", "2026-01-06", "N"))
    assert len(got) == MAX_CROSSOVER_SOLUTIONS == 3 and all(len(g) >= 1 for g in got)


def test_name_is_last_and_listing_it_without_solutions_does_nothing():
    assert OPTIONAL_NEIGHBORHOODS[-1] == "crossover"
    assert parse_outer_lns({"neighborhoods": ["crossover"]}).crossover == ()
    payload, (br, s), _alt = _pair()
    _best, rep = run_outer_lns(payload, br, s, _STAGE_NAMES, TIER_QUALITY, lambda: _configure_solver(payload, allow_repair_hint=False),
                               deadline=time.time() + 2.5, sub_solve_seconds=1, seed=3, neighborhoods=("crossover",))
    assert "crossover" not in rep["byNeighborhood"] and "crossover" not in rep


def test_diff_cells_are_exactly_the_differing_resident_days():
    payload, (br, s), alt = _pair()
    inc = _assign(br, s)
    hood = _hood(payload, br)
    hood.set_crossover([_cells(alt)], set())
    expect = sorted(rd for rd in set(inc) | set(alt) if inc.get(rd) != alt.get(rd) and rd in br.store.by_resident_date)
    assert hood.crossover_diffs(s) == [expect] and expect
    assert hood.crossover_eligible(s)


def test_locked_and_keep_cells_are_excluded():
    payload, (br, s), alt = _pair()
    inc = _assign(br, s)
    diff = sorted(rd for rd in set(inc) | set(alt) if inc.get(rd) != alt.get(rd) and rd in br.store.by_resident_date)
    hood = _hood(payload, br)
    hood.set_crossover([_cells(alt)], {diff[0], diff[1]})
    assert hood.crossover_diffs(s) == [diff[2:]]
    free = hood.crossover(s)
    assert free and not ({(k[0], k[2]) for k in free} & {diff[0], diff[1]})


def test_cap_is_forty_percent_of_all_x_and_follows_scale():
    payload, (br, s), alt = _pair()
    hood = _hood(payload, br)
    hood.set_crossover([_cells(alt)], set())
    total = len(br.store.x)
    n_diff_x = sum(len(br.store.by_resident_date[rd]) for rd in hood.crossover_diffs(s)[0])
    assert n_diff_x > 0.4 * total, "fixture must exceed the cap"
    free = hood.crossover(s)
    assert 0 < len(free) <= 0.4 * total
    assert {(k[0], k[2]) for k in free} <= set(hood.crossover_diffs(s)[0])
    hood.scale["crossover"] = 0.5
    assert 0 < len(hood.crossover(s)) <= 0.2 * total


def test_identical_solution_is_not_eligible():
    payload, (br, s), _alt = _pair()
    hood = _hood(payload, br)
    hood.set_crossover([_cells(_assign(br, s))], set())
    assert hood.crossover_diffs(s) == [[]]
    assert not hood.crossover_eligible(s)
    assert hood.crossover(s) == set()


def test_end_to_end_recombines_without_worsening_and_excludes_locked_and_keep_cells():
    payload, (br, s), alt = _pair()
    inc = _assign(br, s)
    diff = sorted(rd for rd in set(inc) | set(alt) if inc.get(rd) != alt.get(rd) and rd in br.store.by_resident_date)
    keep = diff[0]
    payload2 = dataclasses.replace(payload, config=dataclasses.replace(payload.config, scope=ScopeConfig(keep_cells=(keep,))))
    before = _tiers(br, s)
    best, rep = run_outer_lns(
        payload2, br, s, _STAGE_NAMES, TIER_QUALITY, lambda: _configure_solver(payload2, allow_repair_hint=False),
        deadline=time.time() + 8, sub_solve_seconds=2, seed=3, neighborhoods=(), crossover=(_cells(alt),))
    after = _tiers(br, best)
    assert tuple(after[n] for n in _STAGE_NAMES) <= tuple(before[n] for n in _STAGE_NAMES)
    for n in _STAGE_NAMES:
        if n != TIER_QUALITY:
            assert after[n] <= before[n], n
    cx = rep["byNeighborhood"]["crossover"]
    assert cx["tried"] >= 1
    assert rep["crossover"] == {"solutions": 1, "diffCells": [len(diff) - 1]}  # the keepCells resident-day is not counted
    assert after[TIER_QUALITY] < before[TIER_QUALITY]  # (the base neighborhoods may win this tiny model first)
    sizes = [st["size"] for st in rep["steps"] if st["n"] == "crossover"]
    assert sizes and 0 < sizes[0] <= 0.4 * len(br.store.x)  # first step at scale 1.0 (the cap grows with scale later)


def test_locked_resident_day_is_not_counted():
    payload = _payload(locked=[("r0", DATES[3], "D")])
    br, s = _solve(payload, 10 ** 9)
    alt = dict(_assign(br, s))
    alt[("r0", DATES[3])] = "N"  # differs only at the locked resident-day
    best, rep = run_outer_lns(
        payload, br, s, _STAGE_NAMES, TIER_QUALITY, lambda: _configure_solver(payload, allow_repair_hint=False),
        deadline=time.time() + 2, sub_solve_seconds=1, seed=3, neighborhoods=(), crossover=(_cells(alt),))
    assert rep["crossover"] == {"solutions": 1, "diffCells": [0]}
