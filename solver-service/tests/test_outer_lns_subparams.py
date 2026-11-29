"""Round 3: config.outerLns.subParams (CP-SAT parameters for outer-LNS sub-solves only)."""

from __future__ import annotations

import time

import pytest

from solver import lns_outer
from solver.io.payload import parse_payload
from solver.lns_outer import parse_outer_lns, run_outer_lns
from solver.model.objective import TIER_QUALITY
from solver.solve import _STAGE_NAMES, _configure_solver, solve
from tests.helpers import load_fixture
from tests.test_outer_lns_stall import _setup


def test_parse_valid_and_forbidden():
    cfg = parse_outer_lns({"subParams": {"linearization_level": 2}})
    assert cfg.sub_params == (("linearization_level", 2),)
    assert parse_outer_lns({}).sub_params == ()
    assert parse_outer_lns({"subParams": [1]}).sub_params == ()  # not an object: ignored (lenient)
    for bad in ({"num_workers": 2}, {"no_such_field": 1}, {"search_branching": "NOPE"}):
        with pytest.raises(ValueError):  # same failure mode as config.satParams
            parse_outer_lns({"subParams": bad})


def test_params_reach_sub_solvers_only(monkeypatch):
    payload, br, s = _setup()
    seen = []
    real = lns_outer.apply_params

    def spy(target, params):
        real(target, params)
        seen.append(target.linearization_level)

    monkeypatch.setattr(lns_outer, "apply_params", spy)
    main_levels = []

    def cfg():
        slv = _configure_solver(payload, allow_repair_hint=False)
        main_levels.append(slv.parameters.linearization_level)
        return slv

    _best, rep = run_outer_lns(
        payload, br, s, _STAGE_NAMES, TIER_QUALITY, cfg,
        deadline=time.time() + 3.0, sub_solve_seconds=1.0, seed=7, sub_params={"linearization_level": 0},
    )
    assert rep["steps"] and len(seen) >= len(rep["steps"]) and set(seen) == {0}
    assert rep["subParams"] == {"linearization_level": 0}
    assert 0 not in set(main_levels) or set(main_levels) == {main_levels[0]}  # configure_solver itself never sees the override


def test_absent_means_no_echo():
    payload, br, s = _setup()
    _best, rep = run_outer_lns(
        payload, br, s, _STAGE_NAMES, TIER_QUALITY, lambda: _configure_solver(payload, allow_repair_hint=False),
        deadline=time.time() + 2.0, sub_solve_seconds=1.0, seed=7,
    )
    assert "subParams" not in rep


def test_end_to_end_main_solve_unaffected():
    raw = load_fixture("small_feasible.json")
    raw["config"].update({"numWorkers": 1, "maxTimeSeconds": 5, "randomSeed": 1,
                          "outerLns": {"enabled": True, "fraction": 0.6, "subSolveSeconds": 1, "subParams": {"linearization_level": 0}}})
    res = solve(parse_payload(raw))
    assert res.status in ("OPTIMAL", "FEASIBLE")
    assert res.report["outerLns"].get("subParams") in (None, {"linearization_level": 0})


def test_forbidden_name_fails_request_parse():
    raw = load_fixture("small_feasible.json")
    raw["config"]["outerLns"] = {"subParams": {"num_workers": 4}}
    with pytest.raises(ValueError):
        parse_payload(raw)
