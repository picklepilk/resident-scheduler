"""Round 3: per-step CP-SAT timing fields, outerLns.cloneMs and outerLns.timingProbe (presolve / search split)."""

from __future__ import annotations

import datetime
import time

import pytest

from solver.io.payload import parse_payload
from solver.lns_outer import parse_presolve_seconds, run_outer_lns
from solver.model.objective import TIER_QUALITY
from solver.solve import _STAGE_NAMES, _configure_solver, solve
from tests.helpers import load_fixture, make_payload, make_resident
from tests.test_outer_lns_stall import _setup

NEW_FIELDS = ("domainsMs", "hintMs", "makeSolverMs", "wallS", "userS", "detTime", "firstSolS")


def _go(**kw):
    payload, br, s = _setup()
    return run_outer_lns(
        payload, br, s, _STAGE_NAMES, TIER_QUALITY, lambda: _configure_solver(payload, allow_repair_hint=False),
        deadline=time.time() + 3.0, sub_solve_seconds=1.0, seed=7, **kw,
    )[1]


def test_step_records_carry_timing_fields():
    rep = _go()
    assert rep["steps"]
    assert isinstance(rep["cloneMs"], float) and rep["cloneMs"] >= 0
    for row in rep["steps"]:
        for k in NEW_FIELDS:
            assert k in row, k
        for k in ("domainsMs", "hintMs", "makeSolverMs", "wallS", "userS", "detTime"):
            assert row[k] is not None and row[k] >= 0, k
        assert row["firstSolS"] is None or row["firstSolS"] >= 0
        assert "presolveS" not in row  # no probe


def test_probe_off_has_no_probe_keys():
    rep = _go()
    assert "timingProbe" not in rep


def test_probe_direct_every_second_step():
    rep = _go(timing_probe=2)
    probed = [r for r in rep["steps"] if "presolveS" in r]
    assert probed and len(probed) <= (len(rep["steps"]) + 1) // 2
    assert rep["steps"][0] is probed[0]
    tp = rep["timingProbe"]
    assert tp["every"] == 2 and tp["probedSteps"] >= 1
    assert tp["presolveSeconds"] >= 0 and tp["searchSeconds"] >= 0


def test_parse_presolve_seconds():
    log = "Starting CP-SAT solver\nStarting presolve at 0.01s\n  x\nStarting search at 0.25s with 2 workers.\n"
    assert abs(parse_presolve_seconds(log, 9.0) - 0.24) < 1e-9
    assert abs(parse_presolve_seconds("Starting presolve at 0.10s\n", 0.5) - 0.4) < 1e-9  # ended in presolve
    assert parse_presolve_seconds("nothing here", 1.0) is None
    assert parse_presolve_seconds("", 1.0) is None


def _raw(**outer):
    raw = load_fixture("small_feasible.json")
    raw["config"].update({"numWorkers": 1, "maxTimeSeconds": 6, "randomSeed": 1,
                          "outerLns": {"enabled": True, "fraction": 0.7, "subSolveSeconds": 1, **outer}})
    return raw


def _big_raw(**outer):
    """Synthetic block big enough that the staged solve does not prove optimal, so the outer LNS runs."""
    dates = [(datetime.date(2026, 1, 5) + datetime.timedelta(days=i)).isoformat() for i in range(35)]
    sh = {"N": {"startH": 23, "durationH": 8, "type": "night", "area": "POD"},
          "D": {"startH": 7, "durationH": 12, "type": "day", "area": "POD"}}
    raw = make_payload(residents=[make_resident(f"r{i}") for i in range(16)], shifts=sh, dates=dates,
                       coverage={s: {d: {"min": 2, "max": 3} for d in dates} for s in sh})
    raw["config"].update({"maxTimeSeconds": 8, "outerLns": {"enabled": True, "fraction": 0.6, "subSolveSeconds": 1, **outer}})
    return raw


def test_timing_probe_end_to_end():
    res = solve(parse_payload(_big_raw(timingProbe=2)))
    if not (res.report.get("outerLns") or {}).get("steps"):
        pytest.skip("outer LNS got no turn inside the 8 s budget (machine under load)")
    assert res.report["outerLns"]["steps"]
    t = res.report["timing"]
    assert t["lnsProbedSteps"] >= 1
    assert t["lnsPresolveSeconds"] >= 0 and t["lnsSearchSeconds"] >= 0


def test_timing_probe_zero_leaves_keys_absent():
    res = solve(parse_payload(_big_raw(timingProbe=0)))
    t = res.report.get("timing") or {}  # a loaded machine can end in the relaxed pass, which carries no timing
    for k in ("lnsPresolveSeconds", "lnsSearchSeconds", "lnsProbedSteps"):
        assert k not in t
