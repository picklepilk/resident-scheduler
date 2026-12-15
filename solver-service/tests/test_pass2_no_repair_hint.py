"""Pass 2 never sets repair_hint (2026-12-15).

`run_pass2` solves the elastic model twice: `_run_conflict_probe` first, then
the real solve. OR-Tools 9.15 aborts the whole process (native
`CHECK failed: heuristics.fixed_search != nullptr`) when a repair_hint solve
and another solve share one model; on the server that kills every running
job. The crash is intermittent (multi-worker, timing), so this pins the
setting rather than trying to reproduce the abort.
"""

from __future__ import annotations

import solver.solve as solve_module
from solver.io.payload import parse_payload
from tests.helpers import load_fixture


def test_pass2_with_hint_configures_solver_without_repair_hint(monkeypatch):
    raw = load_fixture("infeasible_coverage_hard.json")
    date = raw["block"]["dates"][0]
    raw["hint"] = [{"residentId": raw["residents"][0]["id"], "date": date, "shiftId": "D"}]
    payload = parse_payload(raw)
    assert payload.hint, "fixture must carry a hint, or repair_hint would never be set anyway"

    calls = []
    original = solve_module._configure_solver

    def recording(p, allow_repair_hint=True):
        solver = original(p, allow_repair_hint=allow_repair_hint)
        calls.append(bool(solver.parameters.repair_hint))
        return solver

    monkeypatch.setattr(solve_module, "_configure_solver", recording)

    result = solve_module.run_pass2(payload)

    assert result.status == "RELAXED"
    assert calls, "run_pass2 must build its solver through _configure_solver"
    assert not any(calls), "pass 2 solver must never have repair_hint set"
