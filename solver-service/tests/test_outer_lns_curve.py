"""Round 3: report.outerLns.curve (observation only)."""

from __future__ import annotations

import time

import pytest

from solver.io.payload import parse_payload
from solver.lns_outer import CURVE_CAP, append_curve, run_outer_lns
from solver.model.objective import TIER_QUALITY
from solver.solve import _STAGE_NAMES, _configure_solver, solve
from tests.helpers import load_fixture
from tests.test_outer_lns_stall import _setup


def _raw(**outer):
    raw = load_fixture("small_feasible.json")
    raw["config"].update({"numWorkers": 1, "maxTimeSeconds": 6, "randomSeed": 1,
                          "outerLns": {"enabled": True, "fraction": 0.7, "subSolveSeconds": 1, **outer}})
    return raw


def test_curve_default_on_and_consistent():
    res = solve(parse_payload(_raw()))
    curve = res.report["outerLns"]["curve"]
    assert curve
    for row in curve:
        assert len(row) == 6
    ts = [r[0] for r in curve]
    assert ts == sorted(ts) and ts[0] >= 0
    assert tuple(curve[-1][1:]) == tuple(res.tiers[n] for n in _STAGE_NAMES)


def test_curve_with_real_lns_steps():
    from tests.test_outer_lns_timing import _big_raw

    res = solve(parse_payload(_big_raw()))
    if not (res.report.get("outerLns") or {}).get("steps"):
        pytest.skip("outer LNS got no turn inside the 8 s budget (machine under load)")
    rep = res.report["outerLns"]
    assert rep["steps"] and rep["curve"]
    ts = [r[0] for r in rep["curve"]]
    assert ts == sorted(ts)
    assert tuple(rep["curve"][-1][1:]) == tuple(res.tiers[n] for n in _STAGE_NAMES)


def test_curve_off():
    res = solve(parse_payload(_raw(curve=False)))
    assert "curve" not in res.report["outerLns"]


def test_no_outer_lns_no_curve():
    res = solve(parse_payload(_raw(enabled=False)))
    assert "outerLns" not in res.report


def test_cap_helper_keeps_first_rows():
    rows: list = []
    for i in range(CURVE_CAP + 50):
        append_curve(rows, [i, 0, 0, 0, 0, 0])
    assert len(rows) == CURVE_CAP and rows[0][0] == 0 and rows[-1][0] == CURVE_CAP - 1


def test_accepted_steps_append_rows_to_shared_list():
    payload, br, s = _setup()
    rows: list = []
    t0 = time.time()
    _best, rep = run_outer_lns(
        payload, br, s, _STAGE_NAMES, TIER_QUALITY, lambda: _configure_solver(payload, allow_repair_hint=False),
        deadline=time.time() + 4.0, sub_solve_seconds=1.0, seed=7, curve_rows=rows, clock_start=t0,
    )
    assert rep["accepted"] == 0 or rows
    assert len(rows) <= rep["accepted"]  # one row per accepted batch (a merged batch counts several accepted steps)
    assert all(len(r) == 6 for r in rows)
    quality = [r[5] for r in rows]
    assert quality == sorted(quality, reverse=True)
