"""Assembles every soft term (rules 32-42) into ONE integer linear objective.

WEIGHT SCHEME (2026-08-21 rewrite -- replaces a broken multiplicative ratchet):

Every term gets a fixed, MODERATE integer weight straight from
`config/default_weights.json` (merged with any `payload.config.weights`
override) -- no derived scaling. The old scheme instead computed one integer
SCALE per priority tier bottom-up, each tier's scale sized to exactly exceed
the tier below's maximum possible contribution (`bounds[next] * scales[next]
+ 1`), clamped by a `MAX_TIER_SCALE` of 1e9 once nine levels of exact
multiplicative compounding threatened int64 overflow. On a realistically
sized payload (dozens of residents, ~28 dates) that clamp triggered by
mid-stack, so MULTIPLE tiers -- including tier-1 coverageMin slack -- ended
up with the identical 1e9 weight. Lexicographic domination collapsed to
equality: an assignment that triggered several equally-weighted penalty
units (a workShape isolated day, a nightShape run edge, a fairness-spread
move, ...) made leaving a coverage slot EMPTY cheaper than filling it. Full
repro: `docs/` bug notes / the 58-resident production block that filled only
~90-295 of 482 min-coverage slots depending on time budget. The clamped
coefficients (~1e12) also made CP-SAT's search itself far slower.

The fix does not try to build a more careful ratchet -- three separate
attempts (recorded, not repeated here) showed that requiring each tier's
PER-UNIT weight to exceed 10x the SUM of every literal in every tier below it
is mathematically incompatible with int64 once any tier has hundreds of
literals stacked three or four tiers deep: the required weight grows by
roughly (10 x pool_size) per tier, so it blows past 9.2e18 by the third
level regardless of the starting point. That growth pattern is exactly what
broke the old scheme. Instead:

  - coverageMin and targetDeficit(Core) both push TOWARD assigning a shift,
    so they need no astronomical separation from each other -- a resident
    one short of target and an empty coverage slot are already pulling the
    solver the same direction.
  - What coverageMin actually needs to dominate is the SUM of every
    per-assignment ANTI-fill term (isolatedNight/workShape/fairness/band8/
    dowPreference/the batch-2 trauma-run-placement terms) that could
    conceivably prefer leaving a slot empty. Under the shipped weights that
    sum is comfortably below coverageMin's 1,000,000 with a >100x margin,
    asserted by `tests/test_weight_tiering.py` (see that file's
    `_anti_fill_sum` for the exact per-term accounting, updated for batch 2's
    2026-08-22 addition of traumaSecondInRun/
    nightDurationAlternation/secondRestDay -- `pedsInternNightDeficit` is
    excluded from that sum on purpose: like targetDeficit, it pushes TOWARD
    assigning a shift, not away from it).
  - postNightRest is a duty-safety soft rule (rest after a night run), so it
    sits well above the "toward-fill" terms and far above the anti-fill
    preference terms, but does not need to out-rank coverageMin/
    targetDeficitCore by construction -- `rulePriority` handles that
    reordering explicitly (see below), not a blanket tier ratchet.

`payload.rulePriority` still lets the chief promote `postNightRest` above
`coverageMin` (`seniorComposition`, its third canonical entry, is a hard
rule and never appears in the objective at all -- see
`solver/model/senior_composition.py`). Rather than rebuild a lexicographic
chain, `apply_rule_priority` just keeps the higher-ranked of the two at its
configured weight and divides the other's configured weight by 10 (there are
only ever two objective-relevant entries, so "per rank drop" is at most one
division). This is a deliberately simple, moderate adjustment -- not a proof
of exact dominance -- consistent with the rest of this rewrite.

CP-SAT coefficients and the running objective sum stay integer throughout;
see `tests/test_weight_tiering.py` for the numeric invariants this file is
held to.
"""

from __future__ import annotations

import json
import math
from datetime import date as _date, timedelta as _timedelta
from functools import lru_cache
from itertools import product
from dataclasses import dataclass, field
from pathlib import Path

from solver.io.payload import Payload
from solver.model import timing
from solver.model.circadian import NIGHT_RUN_MAX
from solver.model.coverage import CoverageResult
from solver.model.count_caps import terms_for
from solver.model.pod_third_body import add_pod_third_body_terms
from solver.model.avoid_night_dow import add_avoid_night_dow_terms
from solver.model.pod_wed_bamc import add_wed_pod_bamc_terms
from solver.model.ped_night_priority import add_ped_night_priority_terms
from solver.model.hint_stickiness import add_hint_stickiness_term
from solver.model.em_composition import add_em_composition_terms, add_pgy_fallback_terms
from solver.model.senior_composition import add_true_primary_preference_terms
from solver.model.sequence_constraints import add_soft_sequence_constraint
from solver.model.trauma_runs import (
    add_night_duration_alternation_terms,
    add_peds_intern_night_deficit_term,
    add_second_rest_day_terms,
    add_trauma_second_in_run_terms,
)
from solver.model.variables import VarStore, as_literal, candidates_by_date, resident_candidates

DEFAULT_WEIGHTS_PATH = Path(__file__).resolve().parents[2] / "config" / "default_weights.json"

SATURDAY = 5
SUNDAY = 6
MAX_CONSECUTIVE_WORK_DAYS = 6

# The only two rulePriority entries that ever influence the objective --
# `seniorComposition` (rulePriority's third canonical entry) is a hard rule
# and is intentionally never looked up here.
PRIORITY_ORDERABLE_TERMS = ("coverageMin", "postNightRest")
PRIORITY_WEIGHT_KEY = {"coverageMin": "perSlack", "postNightRest": "perViolation"}
PRIORITY_DEMOTION_DIVISOR = 10


@lru_cache(maxsize=1)
def load_default_weights() -> dict:
    """Static config, read once per process rather than per solve.

    Cached safely because `merged_weights` already copies every sub-dict
    before any caller mutates it -- nothing hands the cached object itself
    out to be modified.
    """
    with open(DEFAULT_WEIGHTS_PATH, encoding="utf-8") as f:
        return json.load(f)


def merged_weights(payload: Payload) -> dict:
    weights = {k: dict(v) for k, v in load_default_weights().items()}
    for key, sub in (payload.config.weights or {}).items():
        if key in weights and isinstance(sub, dict):
            weights[key].update(sub)
        else:
            weights[key] = sub
    return weights


def _priority_order(rule_priority: list) -> list:
    """Relative order of the two objective-relevant rulePriority entries,
    ignoring `seniorComposition` and any unknown entry entirely. Missing or
    duplicate entries fall back to `PRIORITY_ORDERABLE_TERMS`'s own default
    order (coverageMin first)."""
    known = [r for r in rule_priority if r in PRIORITY_ORDERABLE_TERMS]
    for name in PRIORITY_ORDERABLE_TERMS:
        if name not in known:
            known.append(name)
    return known


def rest_outranks_coverage(rule_priority: list) -> bool:
    """True when postNightRest ranks above coverageMin (chief decision: ranking
    follows Soft Rule Priority). Uses `_priority_order`, i.e. the same
    drop-unknown / append-missing-in-default-order normalization as JS
    `normalizeRulePriority`, so partial lists agree with `apply_rule_priority`:
    ["postNightRest"] -> rest first; ["coverageMin"], [], None -> coverage first."""
    rp = rule_priority if isinstance(rule_priority, list) else []
    return _priority_order(rp)[0] == "postNightRest"


def senior_gap_weight(rule_priority, weights: dict) -> int:
    """Pass-2 penalty per senior-composition gap. `wc`/`wr` are the coverage-slack and
    postNightRest weights actually in use (post `apply_rule_priority`). seniorComposition
    ranked above both -> 10*max(wc,wr); between them -> isqrt(wc*wr); below both ->
    max(1, min(wc,wr)//10). Missing/unknown entries append in canonical order."""
    canonical = ("coverageMin", "seniorComposition", "postNightRest")
    rp = rule_priority if isinstance(rule_priority, list) else []
    order = [r for r in rp if r in canonical]
    order += [r for r in canonical if r not in order]
    anchor = int((weights.get("seniorComposition") or {}).get("perGap", 1000000))  # fallback if a weight is absent
    wc = max(1, int((weights.get("coverageMin") or {}).get("perSlack", anchor)))
    wr = max(1, int((weights.get("postNightRest") or {}).get("perViolation", anchor)))
    pos = order.index("seniorComposition")
    if pos == 0:
        return 10 * max(wc, wr)
    if pos == 1:
        return max(1, math.isqrt(wc * wr))
    return max(1, min(wc, wr) // 10)


def apply_rule_priority(weights: dict, rule_priority: list) -> dict:
    """Returns a copy of `weights` with the lower-ranked of coverageMin/
    postNightRest divided by `PRIORITY_DEMOTION_DIVISOR`. The higher-ranked
    one is left exactly as configured -- see module docstring for why this
    replaces the old lexicographic tier ratchet instead of extending it."""
    order = _priority_order(rule_priority)
    out = {k: (dict(v) if isinstance(v, dict) else v) for k, v in weights.items()}
    for rank, name in enumerate(order):
        if rank == 0 or name not in out:
            continue
        key = PRIORITY_WEIGHT_KEY[name]
        sub = out[name]
        if isinstance(sub, dict) and key in sub:
            sub[key] = max(1, int(sub[key]) // (PRIORITY_DEMOTION_DIVISOR ** rank))
    return out


class TermGroup:
    """Flat accumulator for one weighted-term family. Replaces the old
    `Tier` class, which additionally tracked each term's declared upper
    bound so the removed `derive_scales` ratchet could size a tier's scale
    against the tier below it. Nothing needs a declared bound anymore -- a
    family's terms are summed directly at its own fixed weight."""

    def __init__(self, name: str):
        self.name = name
        self.terms = []  # list[(coef:int, expr)]

    def add(self, coef: int, expr) -> None:
        if coef != 0:
            self.terms.append((coef, expr))


@dataclass(frozen=True)
class PostNightRestPenalty:
    resident_id: str
    date1: str
    shift_id1: str
    date2: str
    shift_id2: str
    gap_min: int
    var: object


# R9 (2026-09-27, CP-SAT-as-polisher): tier names for the staged
# (lexicographic) solve -- solve.py's `_solve_staged` minimizes these in
# order, fixing each stage's achieved value as an upper bound before moving
# to the next, so a later stage can never trade away an earlier one's result.
# Mapping to the JS engine's own `betterQuality` tuple (errorCount,
# blockingWarnCount, qualityVector) -- see docs/PAYLOAD_SCHEMA.md's dated R9
# section for the full table and its documented gaps:
#   TIER_ERRORS   ~ errorCount      -- only the one JS "error" that isn't
#                                      already a solver HARD constraint:
#                                      targetDeficitCore (EM-core resident
#                                      under shift-count target).
#   TIER_BLOCKING ~ blockingWarnCount -- postNightRest when rulePriority ranks it
#                                      FIRST (otherwise it lives in TIER_REST), plus conferenceTolerated.
#                                      Override-tier rule violations are the
#                                      OTHER blockingWarnCount contributor in
#                                      JS, but those are hard-never-broken in
#                                      the solver's own strict pass 1 too (see
#                                      solver/model/count_caps.py et al.), so
#                                      they contribute nothing here to stage.
#   TIER_RANK     ~ qualityVector[n0,n1,n2] -- coverageMin slack +
#                                      overstaffCoverage (rest-first order)
#                                      or coverageMin alone (coverage-first;
#                                      overstaff moves to TIER_REST).
#                                      seniorComposition is hard (always 0).
#   TIER_QUALITY  ~ qualityVector[fairnessPlusShape] -- everything else:
#                                      non-core targetDeficit, fairness,
#                                      isolatedNight, nightFragment,
#                                      workShape, band8,
#                                      trauma-run batch 2, em-composition/
#                                      pgy-fallback/true-primary preferences,
#                                      dowPreference.
TIER_ERRORS = "tier1_errors"
TIER_BLOCKING = "tier2_blockingWarns"
TIER_RANK = "tier3_qualityRank"
TIER_QUALITY = "tier4_quality"
# postNightRest's home depends on rulePriority (chief decision): rest ranked
# FIRST -> TIER_BLOCKING (before coverage, JS blockingWarnCount); coverage
# ranked first (the default) -> TIER_REST, its own lexicographic stage right
# AFTER TIER_RANK, so a coverage slot can never be traded for fewer rest
# violations (JS: postNightRest sits in the quality-vector slot after
# coverage). Exactly one of TIER_BLOCKING's rest term / TIER_REST is ever
# populated; the ladder actually solved is `_STAGE_NAMES` in solve.py (`_solve_staged`), empty stages skipped.
# Coverage-first, TIER_REST also holds overstaffCoverage, strictly dominated by rest (rest weight
# scaled above the total possible overstaff sum); overstaff stays above TIER_QUALITY.
# (TIER_BLOCKING still also holds conferenceTolerated in either order.)
TIER_REST = "tier3b_restAfterCoverage"
STAGE_ORDER = (TIER_ERRORS, TIER_BLOCKING, TIER_RANK, TIER_REST, TIER_QUALITY)


@dataclass
class ObjectiveInfo:
    total_expr: object
    coverage_slacks: dict
    post_night_rest_penalties: list
    target_deficit_vars: dict          # residentId -> (target:int, deficitVar)
    # (shiftId, date) -> BoolVar, mirrors CoverageResult.overstaff 1:1 -- carried here so solve.py's
    # `_build_report` can read back which (shift,date) pairs actually spent the solver's last-resort
    # +1-over-max allowance (gap fix: previously invisible, mapSolverResult hardcoded `repairs: []`).
    coverage_overstaff: dict = field(default_factory=dict)
    weights: dict = field(default_factory=dict)  # final, rule-priority-adjusted weights actually used
    # R9: tier name -> summed (coef*expr) linear expression for that tier,
    # each an OrTools linear expr (0 for an empty tier -- see TermGroup.add's
    # own coef!=0 guard). sum(stage_exprs.values()) == total_expr exactly,
    # by construction (every _add_*_term call below writes into exactly one
    # of the 4 groups) -- the staged solve is a re-partitioning of the same
    # objective, never a different one.
    stage_exprs: dict = field(default_factory=dict)
    # Pass 2 only (elastic.py): (shiftId, date) -> senior-composition gap BoolVar; empty in pass 1.
    senior_gaps: dict = field(default_factory=dict)


def _weekend_dates(payload: Payload) -> list:
    return [d for d in payload.block.dates if timing.parse_date(d).weekday() in (SATURDAY, SUNDAY)]


def _weekend_pairs(payload: Payload) -> list:
    dates_set = set(payload.block.dates)
    pairs = []
    for d in payload.block.dates:
        if timing.parse_date(d).weekday() == SATURDAY:
            sun = timing.add_days(d, 1)
            if sun in dates_set:
                pairs.append((d, sun))
    return pairs


def _cohorts(payload: Payload) -> dict:
    groups = {}
    for r in payload.residents:
        if r.cohort is None:
            continue
        groups.setdefault(r.cohort, []).append(r)
    return {k: v for k, v in groups.items() if len(v) >= 2}


def _assigned_expr(payload: Payload, store: VarStore, resident_id: str, exclude_as_needed: bool = False):
    terms = []
    for date_str in payload.block.dates:
        if exclude_as_needed and payload.as_needed:
            terms.extend(
                v for sid, v in store.by_resident_date.get((resident_id, date_str), [])
                if (resident_id, date_str, sid) not in payload.as_needed
            )
        else:
            terms.extend(store.x_sum_for_resident_date(resident_id, date_str))
    return sum(terms)


def _add_spread(model, group: TermGroup, prefix: str, weight: int, values: list, value_ub: int) -> None:
    """L1 fairness: T = ceil(sum_i |v_i - mean| ) with n*dev_i = |n*v_i - S|; charged coef*T where
    coef = max(1, round(weight / max(1, n/4))) (a 2-member cohort ~= range * weight; larger cohorts
    charge every member's deviation, not only the extremes)."""
    if weight == 0 or len(values) < 2:
        return
    n = len(values)
    total = sum(values)
    devs = []
    for i, v in enumerate(values):
        dev = model.new_int_var(0, n * value_ub, f"{prefix}_dev{i}")
        diff = model.new_int_var(-n * value_ub, n * value_ub, f"{prefix}_diff{i}")
        model.add(diff == n * v - total)
        model.add_abs_equality(dev, diff)
        devs.append(dev)
    t = model.new_int_var(0, n * value_ub, f"{prefix}_l1")
    sd = sum(devs)
    model.add(n * t >= sd)
    model.add(n * t <= sd + n - 1)
    coef = max(1, round(weight / max(1, n / 4)))
    group.add(coef, t)


# ---- rule 24: coverageMin slack ----

def _add_coverage_term(payload: Payload, group: TermGroup, coverage_result: CoverageResult, weights: dict) -> None:
    coef = int(weights["coverageMin"]["perSlack"])
    for (shift_id, date_str), slack in coverage_result.slacks.items():
        group.add(coef, slack)


# ---- asNeededUse: a goal-but-breakable gate used to fill a coverage minimum ----
#
# Program decision 2026-10-30. One unit per as-needed cell taken (payload.as_needed). Lives in TIER_RANK,
# the stage right after errors/blocking and BEFORE rest/quality, with `perUnit` 20000:
#   * far BELOW coverageMin.perSlack (1,000,000): filling a minimum slot with an as-needed cell is always
#     worth it -- the whole point -- and no realistic number of uses (each fills a distinct slot) reaches 1e6;
#   * ABOVE every TIER_QUALITY/TIER_REST preference and above both targetDeficit weights (5000 non-core,
#     10000 core): using an as-needed cell never pays for itself by bringing a resident up to target or by
#     smoothing fairness/shape, so the solver reaches for one only when coverage needs it. (coverage.py
#     additionally forbids using one to exceed `min`, and the deficit count excludes them.)
# JS mirror: validateAll's `asNeededException` warn, priced in the quality vector's last slot at
# FAIRNESS_AXIS_WEIGHTS.asNeededUse (40) -- never a 5th slot.
def _add_as_needed_term(payload: Payload, store: VarStore, group: TermGroup, weights: dict) -> None:
    if not payload.as_needed:
        return
    coef = int(weights["asNeededUse"]["perUnit"])
    for rid, date_str, shift_id in sorted(payload.as_needed):
        var = store.get_x(rid, shift_id, date_str)
        if var is not None:
            group.add(coef, var)


# ---- night excess: count-based as-needed rule (nights above the 6/block target) ----
#
# Program decision 2026-10-30: 6 nights/block is the goal; 7..12 (`caps.nightsMax`) only as needed to fill
# coverage. circadian.py's `_add_night_cap` enforces the hard cap (nightsMax); here each night above the soft
# target `caps.nights` costs `asNeededUse.perUnit`, in the SAME tier (TIER_RANK) as an as-needed cell, so
# the solver reaches for a 7th+ night only when a coverage minimum needs it (coverageMin.perSlack is 50x
# larger). Mirrors validateAll's `asNeededException` units (one per excess night). Skipped for night-exempt
# residents and for payloads without `nightsMax` (legacy: `nights` is a hard cap, nothing can exceed it).
def _add_night_excess_term(model, payload: Payload, store: VarStore, group: TermGroup, weights: dict) -> None:
    coef = int(weights["asNeededUse"]["perUnit"])
    dates = payload.block.dates
    for resident in payload.residents:
        target, hard = resident.caps.nights, resident.caps.nights_max
        if resident.night_exempt or target is None or hard is None or hard <= target:
            continue
        night_vars = [store.night[(resident.id, d)] for d in dates]
        excess = model.new_int_var(0, max(hard - target, 0), f"night_excess[{resident.id}]")
        model.add(excess >= sum(night_vars) - target)
        group.add(coef, excess)


# ---- traumaCapExcess: EM PGY-2/3 trauma cap is SOFT (owner 2026-11-23, matches the app's non-blocking warn) ----
#
# `caps.trauma` (only shipped for EM Home PGY-2/3) used to be a hard count cap. Now each TRAUMA-area shift
# (TRAUMA-D + TRAUMA-N, the same count as the app's validator) above the cap costs `traumaCapExcess.perUnit` (600:
# above traumaSecondInRun 400, equal to seniorTruePrimary/podEmComposition, so a 3rd trauma shift is clearly
# discouraged but can buy a coverage minimum or a target, which sit in higher tiers). No hard ceiling above the
# cap: the other hard trauma rules (<=2 TRAUMA-N per night run, TRAUMA-D rotation-only eligibility, the
# Trauma/Peds split halves) still bound the count.
def _add_trauma_cap_excess_term(model, payload: Payload, store: VarStore, group: TermGroup, weights: dict) -> None:
    coef = int((weights.get("traumaCapExcess") or {}).get("perUnit", 0))
    if coef <= 0:
        return
    for resident in payload.residents:
        cap = resident.caps.trauma
        if cap is None:
            continue
        terms = terms_for(payload, store, resident.id, lambda sid: payload.shifts[sid].area == "TRAUMA", lambda d: True)
        if len(terms) <= cap:
            continue
        excess = model.new_int_var(0, len(terms) - cap, f"trauma_cap_excess[{resident.id}]")
        model.add(excess >= sum(terms) - cap)
        group.add(coef, excess)


# ---- overstaffCoverage: last-resort +1-over-max, mirrors the JS repair
# pass's Phase 5 `underTargetOverstaff` (see coverage.py's own module
# docstring for the full policy). `overstaffCoverage.perUnit` (2000, see
# config/default_weights.json) is chosen deliberately between the largest
# ordinary preference-only soft-rule weight (podEmComposition/
# flexEmComposition at 600 -- see _anti_fill_sum) and the smaller of the two
# targetDeficit weights (5000, non-core) -- so CP-SAT only ever spends the
# +1 slot after every cheaper soft trade-off is exhausted, and NEVER prefers
# it over actually meeting a resident's target. coverageMin/postNightRest
# sit in their own structurally-elevated bracket (rulePriority-orderable)
# and are intentionally left out of that comparison -- same posture the
# module docstring above takes toward postNightRest vs targetDeficitCore.
def _add_overstaff_term(group: TermGroup, coverage_result: CoverageResult, weights: dict) -> None:
    coef = int(weights["overstaffCoverage"]["perUnit"])
    for var in coverage_result.overstaff.values():
        group.add(coef, var)


# ---- rule 33: targetDeficit, core and non-core ----
#
# R9: split across two groups, not one -- an EM-core resident's target
# shortfall is JS's `underTarget` rule at 'error' level (betterQuality's
# TIER_ERRORS slot: errorCount), while a non-core resident's shortfall is
# only ever a 'warn' (JS never blocks export/hard-errors on it), landing in
# the quality vector's fairnessPlusShape term instead (TIER_QUALITY). Same
# split the JS engine's own validateAll makes via `isEmResident(resident)`.
#
# Gap fix (conferenceTolerated, mirrors validateAll's own branch EXACTLY):
# when `payload.block_touches_conference` is True, an EM-core resident's
# shortfall of exactly 1 is JS's `underTarget` + `conferenceTolerated: true`
# at 'warn' level, NOT 'error' -- it still counts toward blockingWarnCount
# (TIER_BLOCKING), never errorCount (TIER_ERRORS). A shortfall of 2+ still
# charges the full remainder at TIER_ERRORS (JS only tolerates exactly 1).
# Modeled by splitting `deficit` into `tolerated = min(deficit, 1)` (goes to
# TIER_BLOCKING at the `conferenceTolerated` weight) and
# `remainder = deficit - tolerated` (goes to TIER_ERRORS at the usual
# `targetDeficitCore` weight) -- `deficit` itself (the var `hint_pin.py`
# pins against) is unchanged, only which group(s) its value feeds.
def _add_target_deficit_terms(
    model, payload: Payload, store: VarStore,
    core_group: TermGroup, noncore_group: TermGroup, blocking_group: TermGroup,
    weights: dict,
) -> dict:
    core_coef = int(weights["targetDeficitCore"]["perUnit"])
    noncore_coef = int(weights["targetDeficit"]["perUnit"])
    tolerated_coef = int(weights["conferenceTolerated"]["perUnit"])
    result = {}
    for resident in payload.residents:
        if resident.target is None:
            continue
        # As-needed cells (payload.as_needed) are NOT counted toward the deficit: an as-needed shift may only
        # fill a coverage minimum, so it must never be recruited just to bring a resident up to target
        # (the errors-tier core-deficit stage runs BEFORE coverage and would otherwise pull them in for
        # "fairness"). The resident's REAL count still includes them (count caps, fairness, validation);
        # this only keeps the modeled deficit from rewarding them.
        assigned_expr = _assigned_expr(payload, store, resident.id, exclude_as_needed=True)
        deficit = model.new_int_var(0, resident.target, f"deficit[{resident.id}]")
        model.add_max_equality(deficit, [resident.target - assigned_expr, 0])
        result[resident.id] = (resident.target, deficit)
        if resident.is_em_core:
            if payload.block_touches_conference:
                tolerated = model.new_int_var(0, 1, f"deficit_tolerated[{resident.id}]")
                model.add_min_equality(tolerated, [deficit, 1])
                remainder = model.new_int_var(0, resident.target, f"deficit_remainder[{resident.id}]")
                model.add(remainder == deficit - tolerated)
                blocking_group.add(tolerated_coef, tolerated)
                core_group.add(core_coef, remainder)
            else:
                core_group.add(core_coef, deficit)
        else:
            noncore_group.add(noncore_coef, deficit)
    return result


# ---- rule 34: postNightRest ----

def _add_post_night_rest_term(model, payload: Payload, store: VarStore, group: TermGroup, weights: dict) -> list:
    coef = int(weights["postNightRest"]["perViolation"])
    penalties = []

    for resident in payload.residents:
        by_date = candidates_by_date(payload, store, resident.id)
        date_set = set(by_date.keys())

        for date1 in sorted(by_date.keys()):
            night_entries = [(sid, v) for sid, v in by_date[date1] if payload.shifts[sid].is_night]
            if not night_entries:
                continue
            for delta in (1, 2):
                date2 = timing.add_days(date1, delta)
                if date2 not in date_set:
                    continue
                target_entries = [(sid, v) for sid, v in by_date[date2] if payload.shifts[sid].type in ("day", "eve")]
                if not target_entries:
                    continue
                # The night x day/eve cross-product was two further nested levels inside an
                # already 3-deep function. product() yields the same pairs in the same order,
                # so the vars emitted here and their names are unchanged -- this flattens the
                # loop, it does not reorder the model.
                for (shift_id1, var1), (shift_id2, var2) in product(night_entries, target_entries):
                    gap = timing.gap_between(
                        date1, payload.shifts[shift_id1], date2, payload.shifts[shift_id2]
                    )
                    if gap >= payload.post_night_day_rest_h * 60:
                        continue
                    if var1 is None and var2 is None:
                        continue  # both historical -- var2 None+var1 real is impossible (tail always precedes block)
                    term1 = 1 if var1 is None else var1
                    p = model.new_int_var(
                        0, 1, f"postNightRest[{resident.id},{date1},{shift_id1},{date2},{shift_id2}]"
                    )
                    model.add(p >= term1 + var2 - 1)
                    group.add(coef, p)
                    penalties.append(
                        PostNightRestPenalty(resident.id, date1, shift_id1, date2, shift_id2, gap, p)
                    )
    return penalties


# ---- rule 35: fairness ----

def _add_fairness_terms(model, payload: Payload, store: VarStore, group: TermGroup, weights: dict) -> None:
    w = weights["fairness"]
    w_deficit, w_holiday, w_night, w_weekend = (
        int(w["deficit"]), int(w["holiday"]), int(w["night"]), int(w["weekend"]),
    )
    cohorts = _cohorts(payload)
    if not cohorts:
        return
    D = len(payload.block.dates)
    weekend_dates = _weekend_dates(payload)
    holiday_dates_in_block = [d for d in payload.holidays if d in set(payload.block.dates)]

    for cohort_name, members in cohorts.items():
        ratios = []
        for r in members:
            if r.target is None or r.target <= 0:
                continue
            deficit_expr = r.target - _assigned_expr(payload, store, r.id)
            ratio = model.new_int_var(0, 100, f"fair_ratio[{cohort_name},{r.id}]")
            model.add_division_equality(ratio, deficit_expr * 100, model.new_constant(r.target))
            ratios.append(ratio)
        _add_spread(model, group, f"fair_deficit[{cohort_name}]", w_deficit, ratios, 100)

        if D > 0:
            nights_ub = D + max((r.ay_prior.nights for r in members), default=0)
            nights_vals = []
            for r in members:
                v = model.new_int_var(0, nights_ub, f"fair_nights[{cohort_name},{r.id}]")
                model.add(v == sum(store.night[(r.id, d)] for d in payload.block.dates) + r.ay_prior.nights)
                nights_vals.append(v)
            _add_spread(model, group, f"fair_nights[{cohort_name}]", w_night, nights_vals, nights_ub)

            if weekend_dates:
                weekend_ub = len(weekend_dates) + max((r.ay_prior.weekends for r in members), default=0)
                weekend_vals = []
                for r in members:
                    v = model.new_int_var(0, weekend_ub, f"fair_weekend[{cohort_name},{r.id}]")
                    model.add(v == sum(store.work[(r.id, d)] for d in weekend_dates) + r.ay_prior.weekends)
                    weekend_vals.append(v)
                _add_spread(model, group, f"fair_weekend[{cohort_name}]", w_weekend, weekend_vals, weekend_ub)

            if holiday_dates_in_block:
                holiday_ub = len(holiday_dates_in_block) + max((r.ay_prior.holidays for r in members), default=0)
                holiday_vals = []
                for r in members:
                    v = model.new_int_var(0, holiday_ub, f"fair_holiday[{cohort_name},{r.id}]")
                    model.add(v == sum(store.work[(r.id, d)] for d in holiday_dates_in_block) + r.ay_prior.holidays)
                    holiday_vals.append(v)
                _add_spread(model, group, f"fair_holiday[{cohort_name}]", w_holiday, holiday_vals, holiday_ub)


# ---- rule 36: isolatedNight (batch 2, 2026-08-22: relaxed from "nightShape") ----

def _add_isolated_night_term(model, payload: Payload, store: VarStore, group: TermGroup, weights: dict) -> None:
    """Batch 2's night-run-shape relaxation (plan section B): runs of 2-6
    nights are now free; ONLY an isolated single night (length exactly 1)
    still costs anything. Chief's benchmark data showed 61% of his real runs
    are length 1-3, so the previous `soft_min=4` (penalizing 1-3) was
    fighting his own actual scheduling pattern -- lowering `soft_min` to 2
    keeps `add_soft_sequence_constraint`'s per-length cost formula
    `min_cost * (soft_min - length)` at exactly `min_cost` for length 1 and
    0 for every length >= 2.

    Renamed from `nightShape` to `isolatedNight` (config key too) since that
    is now an accurate description of what it penalizes -- it no longer
    shapes anything about runs of 2 or more. `hard_max == soft_max == 6`
    (the real max-6-nights-per-run cap, enforced HARD by circadian.py's own
    sliding window) makes `add_soft_sequence_constraint`'s "over soft_max"
    cost branch structurally unreachable (its range is empty whenever
    `soft_max == hard_max`) -- true before this rewrite too, so `max_cost`
    is passed as a fixed 0 rather than kept as dead config surface.
    """
    coef = int(weights["isolatedNight"]["perUnit"])
    for resident in payload.residents:
        if resident.night_exempt:
            continue
        works = [store.night[(resident.id, d)] for d in payload.block.dates]
        if len(works) < 2:
            continue
        cost_lits, cost_coefs = add_soft_sequence_constraint(
            model, works,
            hard_min=1, soft_min=2, min_cost=coef,
            soft_max=6, hard_max=6, max_cost=0,
            prefix=f"isolatedNight[{resident.id}]",
        )
        for lit, c in zip(cost_lits, cost_coefs):
            group.add(c, lit)


# ---- rule 36b: night-run fragmentation (avoidable vs forced), closes the
# gap docs/PAYLOAD_SCHEMA.md's "Night-stint contiguity preference" section
# (2026-10-14) explicitly deferred ----
#
# Mirrors scheduleQuality.js's `nightShapePenalty` fragmentation charge
# EXACTLY (never a new ranking) -- see that file's own "AVOIDABLE vs FORCED
# fragmentation" comment for the full rationale. `_add_isolated_night_term`
# above already mirrors the companion "isolated single night" shortness
# charge (len==1); THIS charge was entirely absent from the solver before
# 2026-10-16 -- the solver could polish away isolated singles but had zero
# incentive to merge two already-legal 2-6-night runs into one, which is
# exactly the chief's "bigger preference is for contiguous night runs" ask
# (measured: the solver's 120s run cut isolated singles 21->17 on the real
# production block but left residents-with-2-segments at 28/28 unchanged --
# see this task's report).
#
# JS semantics reproduced here (CHANGED 2026-10-28, chief explicitly wants
# nights consolidated into as few runs as possible: EVERY night run, edge runs
# included, beyond that resident's FIRST run is one extra run; only the
# singleton charge in rule 36 stays interior-only). For each non-night-exempt
# resident, every such extra run costs `nightFragment.avoidableCost` if the resident's TOTAL
# nights this block (every run, edge runs included) is <= NIGHT_RUN_MAX --
# i.e. everything could structurally have fit in one run, so the split was
# avoidable -- or `nightFragment.forcedCost` otherwise (more total nights
# than any single run could ever hold under the max-6-consecutive-nights
# hard cap, so the extra run(s) are forced structure, not a miss).
#
# Weight scale: deliberately the SAME x50 scale `isolatedNight.perUnit`
# (200) already uses for JS's len==1 charge (nightRules.minRun-1 == 4) --
# JS's 2.3 -> 115, JS's 2 -> 100 (config/default_weights.json's
# `nightFragment`). Keeping both isolatedNight-family charges on one scale
# is what lets them trade off against each other the same way they do inside
# scheduleQuality.js's own single `nightShapePenalty` number.
#
# Edge-run bookkeeping: `interior_runs = total_runs - nights[0] - nights[-1]`
# drops the run touching date index 0 (if nights[0]==1) and the run
# touching the last date (if nights[-1]==1) from the count, mirroring JS's
# `interior = runs.filter(r => r.start>0 && r.end<lastIdx)` exactly. The one
# degenerate case where a SINGLE run touches BOTH edges (the resident works
# every night in the block) double-subtracts by exactly 1, driving
# `interior_runs` negative -- but `fragment_extra`'s own
# `max(interior_runs - 1, 0)` already produces the same (correct, zero)
# answer in that case too, so no special-casing is needed.
def _add_night_fragment_term(model, payload: Payload, store: VarStore, group: TermGroup, weights: dict) -> None:
    w = weights.get("nightFragment", {})
    avoidable_cost = int(w.get("avoidableCost", 0))
    forced_cost = int(w.get("forcedCost", 0))
    if avoidable_cost == 0 and forced_cost == 0:
        return
    dates = payload.block.dates
    D = len(dates)
    if D < 2:
        return

    for resident in payload.residents:
        if resident.night_exempt:
            continue
        nights = [store.night[(resident.id, d)] for d in dates]

        starts = [nights[0]]
        for idx in range(1, D):
            cur, prev = nights[idx], nights[idx - 1]
            start_var = model.new_bool_var(f"nightFragStart[{resident.id},{dates[idx]}]")
            model.add_bool_and([cur, prev.negated()]).only_enforce_if(start_var)
            model.add_bool_or([cur.negated(), prev]).only_enforce_if(start_var.negated())
            starts.append(start_var)

        total_runs = model.new_int_var(0, D, f"nightFragTotalRuns[{resident.id}]")
        model.add(total_runs == sum(starts))
        total_nights = model.new_int_var(0, D, f"nightFragTotalNights[{resident.id}]")
        model.add(total_nights == sum(nights))

        # 2026-10-28: ALL runs count (edge runs included), mirroring scheduleQuality.js's
        # nightFragmentationCost -- every run beyond a resident's first is one extra run.
        fragment_extra = model.new_int_var(0, D, f"nightFragExtra[{resident.id}]")
        model.add_max_equality(fragment_extra, [total_runs - 1, 0])

        avoidable = model.new_bool_var(f"nightFragAvoidable[{resident.id}]")
        model.add(total_nights <= NIGHT_RUN_MAX).only_enforce_if(avoidable)
        model.add(total_nights > NIGHT_RUN_MAX).only_enforce_if(avoidable.negated())

        extra_avoidable = model.new_int_var(0, D, f"nightFragExtraAvoidable[{resident.id}]")
        model.add(extra_avoidable == fragment_extra).only_enforce_if(avoidable)
        model.add(extra_avoidable == 0).only_enforce_if(avoidable.negated())
        extra_forced = model.new_int_var(0, D, f"nightFragExtraForced[{resident.id}]")
        model.add(extra_forced == fragment_extra - extra_avoidable)

        group.add(avoidable_cost, extra_avoidable)
        group.add(forced_cost, extra_forced)


# ---- rule 37: workShape ----

def _prev_work_term_before_block(payload: Payload, resident) -> int:
    if not payload.tail_dates:
        return 0
    date_str = payload.tail_dates[-1]
    worked = date_str in resident.prior_tail
    obligated = date_str in resident.prior_tail_obligations
    return 1 if (worked or obligated) else 0


def _add_work_shape_term(model, payload: Payload, store: VarStore, group: TermGroup, weights: dict) -> None:
    w = weights["workShape"]
    isolated_cost, fragment_cost = int(w["isolatedCost"]), int(w["fragmentCost"])
    D = len(payload.block.dates)
    if D < 2:
        return

    for resident in payload.residents:
        works = [store.work[(resident.id, d)] for d in payload.block.dates]

        # hard_min=1 (not 0): a length-0 "span" is a degenerate edge case in
        # the sequence-constraint algorithm -- it fires on every adjacent
        # pair of OFF days (both neighbors of a zero-length gap being off),
        # which would spuriously penalize normal rest days. hard_min=1 keeps
        # only length==1 (an isolated single workday) in the penalty zone,
        # matching the actual intent below.
        cost_lits, cost_coefs = add_soft_sequence_constraint(
            model, works,
            hard_min=1, soft_min=2, min_cost=isolated_cost,
            soft_max=D, hard_max=D, max_cost=0,
            prefix=f"workShape[{resident.id}]",
        )
        for lit, coef in zip(cost_lits, cost_coefs):
            group.add(coef, lit)

        starts = []
        for idx, date_str in enumerate(payload.block.dates):
            cur = works[idx]
            prev_term = works[idx - 1] if idx > 0 else _prev_work_term_before_block(payload, resident)
            prev_lit = as_literal(model, prev_term)
            start_var = model.new_bool_var(f"work_run_start[{resident.id},{date_str}]")
            model.add_bool_and([cur, prev_lit.negated()]).only_enforce_if(start_var)
            model.add_bool_or([cur.negated(), prev_lit]).only_enforce_if(start_var.negated())
            starts.append(start_var)

        num_runs = model.new_int_var(0, D, f"work_num_runs[{resident.id}]")
        model.add(num_runs == sum(starts))
        worked = model.new_int_var(0, D, f"work_total[{resident.id}]")
        model.add(worked == sum(works))
        ceil_runs = model.new_int_var(0, D, f"work_ceil_runs[{resident.id}]")
        model.add_division_equality(
            ceil_runs, worked + (MAX_CONSECUTIVE_WORK_DAYS - 1), model.new_constant(MAX_CONSECUTIVE_WORK_DAYS)
        )
        excess = model.new_int_var(0, D, f"work_excess_runs[{resident.id}]")
        model.add_max_equality(excess, [num_runs - ceil_runs, 0])
        group.add(fragment_cost, excess)

    _add_work_shape_extras(model, payload, store, group, w)


# ---- rule 37a: workShape area churn / interior pairs / off-adjacency (mirrors scheduleQuality.js) ----
#
# JS loop per resident (runs = maximal consecutive worked days; "interior" = run.start > 0 and run.end < last):
#   * area churn: +1 per consecutive worked pair (k,k+1) INSIDE an interior run whose two known areas differ;
#   * interior run of length 2: +1;
#   * +1 per worked day with a vacation/approved-off date the day before or after (offDates).
# Weights are JS unit x 0.5 coefficient x 50 scale = 25 each. Prior-tail days are ignored (JS ignores them).
# Edge exemption of a pair (k,k+1): its run touches day 0 iff days 0..k are all worked (L[k]), and touches the
# last day iff days k+1..D-1 are all worked (R[k+1]); both reach literals are defined with equality.
def _add_work_shape_extras(model, payload: Payload, store: VarStore, group: TermGroup, w: dict) -> None:
    churn_cost = int(w.get("areaChurnCost", 0))
    pair_cost = int(w.get("pairRunCost", 0))
    off_cost = int(w.get("offAdjacencyCost", 0))
    if not (churn_cost or pair_cost or off_cost):
        return
    dates = payload.block.dates
    D = len(dates)
    for resident in payload.residents:
        rid = resident.id
        works = [store.work[(rid, d)] for d in dates]

        if off_cost and resident.off_dates:
            for i, d in enumerate(dates):
                prev_d = _shift_date(d, -1)
                next_d = _shift_date(d, 1)
                if prev_d in resident.off_dates or next_d in resident.off_dates:
                    group.add(off_cost, works[i])

        if pair_cost and D >= 4:
            for i in range(1, D - 2):
                p = model.new_bool_var(f"workPair[{rid},{i}]")
                model.add_bool_or([works[i - 1], works[i + 2], works[i].negated(), works[i + 1].negated(), p])
                group.add(pair_cost, p)

        if churn_cost and D >= 2:
            by_area: dict = {}
            for i, d in enumerate(dates):
                for sid, var in store.by_resident_date.get((rid, d), []):
                    area = payload.shifts[sid].area if sid in payload.shifts else None
                    if area:
                        by_area.setdefault(area, {}).setdefault(i, []).append(var)
            if len(by_area) < 2:
                continue
            A = {}
            for area, per_day in by_area.items():
                for i in range(D):
                    vs = per_day.get(i)
                    if vs:
                        A[(i, area)] = sum(vs)
            known = [sum(A[(i, a)] for a in by_area if (i, a) in A) if any((i, a) in A for a in by_area) else 0
                     for i in range(D)]
            # reach literals
            L = [None] * D
            R = [None] * D
            for i in range(D):
                L[i] = model.new_bool_var(f"workReachL[{rid},{i}]")
                prev = [works[i]] + ([L[i - 1]] if i > 0 else [])
                model.add_bool_and(prev).only_enforce_if(L[i])
                model.add_bool_or([x.negated() for x in prev]).only_enforce_if(L[i].negated())
            for i in range(D - 1, -1, -1):
                R[i] = model.new_bool_var(f"workReachR[{rid},{i}]")
                nxt = [works[i]] + ([R[i + 1]] if i < D - 1 else [])
                model.add_bool_and(nxt).only_enforce_if(R[i])
                model.add_bool_or([x.negated() for x in nxt]).only_enforce_if(R[i].negated())
            for i in range(D - 1):
                same = []
                for area in by_area:
                    if (i, area) in A and (i + 1, area) in A:
                        s_var = model.new_bool_var(f"workSameArea[{rid},{i},{area}]")
                        model.add(s_var <= A[(i, area)])
                        model.add(s_var <= A[(i + 1, area)])
                        same.append(s_var)
                c = model.new_bool_var(f"workChurn[{rid},{i}]")
                model.add(c >= known[i] + known[i + 1] - 1 - sum(same) - L[i] - R[i + 1])
                group.add(churn_cost, c)


def _shift_date(date_str: str, delta: int) -> str:
    return (_date.fromisoformat(date_str) + _timedelta(days=delta)).isoformat()


# ---- rule 37b: areaSpread (2026-10-30) ----
#
# Mirrors scheduleQuality.js's `areaSpread` (AREA_CONCENTRATION_FLOOR = 0.5): per resident,
# penalty = max(0, topAreaCount - ceil(worked * 0.5)), where `worked` = every day carrying ANY
# shift and the tally covers shifts whose area is known. The JS term has FAIRNESS_AXIS_WEIGHTS
# coefficient 2; scale derivation (x50, same as isolatedNight 300 = JS singleton 6, nightFragment
# 300 = JS 6): 2 * 50 = 100 -> `areaSpread.perUnit`.
#
# Linearization: worked = sum of the resident's x vars; ceil_floor = ceil(worked * 50 / 100) pinned by two linear
# bounds (100*c >= 50*worked, 100*c <= 50*worked + 99; no division constraint);
# excess >= count_a - ceil_floor for each area a and excess >= 0, minimized (positive weight), which
# equals max(0, max_a count_a - ceil_floor).
# Deviation from JS: residents with fewer than 2 distinct areas among their candidate x vars are
# skipped. With one area, topArea == worked, so the JS charge is a function of worked only; in
# CP-SAT that would act as a per-assignment anti-fill cost rather than a shape preference.
AREA_CONCENTRATION_FLOOR_PCT = 50


def _add_area_spread_term(model, payload: Payload, store: VarStore, group: TermGroup, weights: dict) -> None:
    coef = int(weights.get("areaSpread", {}).get("perUnit", 0))
    if coef == 0:
        return
    D = len(payload.block.dates)
    for resident in payload.residents:
        by_area: dict = {}
        all_vars = []
        for d in payload.block.dates:
            for sid, var in store.by_resident_date.get((resident.id, d), []):
                all_vars.append(var)
                area = payload.shifts[sid].area if sid in payload.shifts else None
                if area:
                    by_area.setdefault(area, []).append(var)
        if len(by_area) < 2:
            continue
        worked = model.new_int_var(0, D, f"areaSpread_worked[{resident.id}]")
        model.add(worked == sum(all_vars))
        # ceil(worked * PCT / 100) WITHOUT add_division_equality (poor propagation): `worked` is an
        # exact integer, so pin ceil_floor with two linear bounds,
        #   100*c >= PCT*worked   and   100*c <= PCT*worked + 99   (=> c = ceil(PCT*worked/100)).
        ceil_floor = model.new_int_var(0, D, f"areaSpread_ceil[{resident.id}]")
        model.add(100 * ceil_floor >= AREA_CONCENTRATION_FLOOR_PCT * worked)
        model.add(100 * ceil_floor <= AREA_CONCENTRATION_FLOOR_PCT * worked + 99)
        excess = model.new_int_var(0, D, f"areaSpread_excess[{resident.id}]")
        for vs in by_area.values():
            model.add(excess >= sum(vs) - ceil_floor)
        group.add(coef, excess)


# ---- rule 37d: shift variety (2026-11-22) ----
#
# Mirrors src/lib/variety.js (JS FAIRNESS_AXIS_WEIGHTS varietyRunExcess 10 / pairStackExcess 1; x50 scale ->
# `varietyRun.perUnit` 500, `pairStack.perUnit` 50). Both terms are no-ops unless the payload sends
# settings.variety (maxSameShiftRun / pairStackDays > 0).
#
# Run excess: per resident per NON-night shift id, a run of L consecutive days costs max(0, L-N). That is
# exactly the number of windows of N+1 consecutive dates that are all on the shift, so one bool per
# window (`w >= sum(window) - N`, minimised; a cell with no var counts as a constant: 1 if locked to this
# shift, else 0) prices it exactly. Night ids are skipped (NIGHT_RULES governs).
#
# Pair stacking: per pair of EM residents (payload.em_resident_ids) per area, co-occurrence days on a
# NON-night shift of that area beyond M. `p[d] >= A_a[d] + A_b[d] - 1` (one-sided, minimised) and
# `excess >= sum(p) - M`. Model size is kept sane by creating a pair+area only when both residents have at
# least M+1 dates on which both own a var in that area, and by one-sided linearisation (no AND channelling).
def _add_variety_terms(model, payload: Payload, store: VarStore, group: TermGroup, weights: dict) -> None:
    n_run = payload.settings.variety_max_run
    n_pair = payload.settings.variety_pair_days
    dates = payload.block.dates
    D = len(dates)
    run_coef = int(weights.get("varietyRun", {}).get("perUnit", 0))
    pair_coef = int(weights.get("pairStack", {}).get("perUnit", 0))

    if n_run > 0 and run_coef and D > n_run:
        for resident in payload.residents:
            per_sid: dict = {}
            for i, d in enumerate(dates):
                for sid, var in store.by_resident_date.get((resident.id, d), []):
                    shift = payload.shifts.get(sid)
                    if shift is None or shift.is_night:
                        continue
                    per_sid.setdefault(sid, {})[i] = var
            locked_here = {(lc.shift_id, lc.date) for lc in payload.locked if lc.resident_id == resident.id}
            for sid, by_day in per_sid.items():
                for start in range(0, D - n_run):
                    vars_ = []
                    const = 0
                    for k in range(n_run + 1):
                        v = by_day.get(start + k)
                        if v is not None:
                            vars_.append(v)
                        elif (sid, dates[start + k]) in locked_here:
                            const += 1  # fixed to this exact shift without a var: constant 1
                        # else: ineligible / fixed to another shift: constant 0, breaks the run
                    if not vars_ or const + len(vars_) <= n_run:
                        continue  # all-constant window, or it can never exceed N: nothing to optimise
                    w = model.new_bool_var(f"varietyRun[{resident.id},{sid},{start}]")
                    model.add(w >= sum(vars_) + const - n_run)
                    group.add(run_coef, w)

    if n_pair > 0 and pair_coef:
        em_ids = [r.id for r in payload.residents if r.id in payload.em_resident_ids]
        # area -> resident -> day index -> linear expr (sum of that resident's non-night vars in the area)
        area_day: dict = {}
        for rid in em_ids:
            for i, d in enumerate(dates):
                by_area: dict = {}
                for sid, var in store.by_resident_date.get((rid, d), []):
                    shift = payload.shifts.get(sid)
                    if shift is None or shift.is_night or not shift.area:
                        continue
                    by_area.setdefault(shift.area, []).append(var)
                for area, vs in by_area.items():
                    area_day.setdefault(area, {}).setdefault(rid, {})[i] = sum(vs)
        for area, per_res in area_day.items():
            rids = sorted(per_res)
            for x in range(len(rids)):
                for y in range(x + 1, len(rids)):
                    a, b = rids[x], rids[y]
                    shared = [i for i in per_res[a] if i in per_res[b]]
                    if len(shared) <= n_pair:
                        continue
                    ps = []
                    for i in shared:
                        p = model.new_bool_var(f"pairStack[{a},{b},{area},{i}]")
                        model.add(p >= per_res[a][i] + per_res[b][i] - 1)
                        ps.append(p)
                    ex = model.new_int_var(0, len(shared) - n_pair, f"pairStackEx[{a},{b},{area}]")
                    model.add(ex >= sum(ps) - n_pair)
                    group.add(pair_coef, ex)


# ---- rule 37c: shortNightStint (2026-10-30) ----
#
# Mirrors the validateAll warning "Isolated night stint of N -- aim for minRun-idealRun in a
# row" (ResidentScheduler.jsx): a night run with len < NIGHT_RULES.minRun (5) is flagged unless
# the resident is night-only (solver: nightExempt) or the run touches the block's first/last date.
# Cost per flagged run = perUnit * (SHORT_NIGHT_STINT_MIN_RUN - len), for len 2..4 only.
# Length-1 interior runs are already charged by `isolatedNight` (300) and are NOT charged again
# here (no double counting). Weight: perUnit 60 -> len 4: 60, 3: 120, 2: 180, all below the
# 300 a single isolated night costs, so the preference order is 5+ < 4 < 3 < 2 < 1. (x50 scale:
# 60 = 1.2 JS nightShape units per missing night.) Edge runs are exempt, matching the validator.
SHORT_NIGHT_STINT_MIN_RUN = 5


def _add_short_night_stint_term(model, payload: Payload, store: VarStore, group: TermGroup, weights: dict) -> None:
    coef = int(weights.get("shortNightStint", {}).get("perUnit", 0))
    if coef == 0:
        return
    dates = payload.block.dates
    D = len(dates)
    for resident in payload.residents:
        if resident.night_exempt:
            continue
        nights = [store.night[(resident.id, d)] for d in dates]
        for length in range(2, SHORT_NIGHT_STINT_MIN_RUN):
            # interior only: a day before (start >= 1) and a day after (start + length <= D - 1)
            for start in range(1, D - length):
                lit = model.new_bool_var(f"shortNightStint[{resident.id}]: start={start},len={length}")
                span = [nights[start - 1], nights[start + length]]
                span += [nights[start + i].negated() for i in range(length)]
                span.append(lit)
                model.add_bool_or(span)
                group.add(coef * (SHORT_NIGHT_STINT_MIN_RUN - length), lit)


# ---- rules 38-41: band8 ----

# Chief decision 2026-11-01: one full weekend off per block is the GOAL, broken only to fill a coverage minimum
# (an as-needed rule). Priced at asNeededUse.perUnit in TIER_RANK (same tier as as-needed cells / nights 7..12),
# far below coverageMin.perSlack and above every TIER_QUALITY preference and target-deficit weight, so the
# solver gives up a weekend only to fill a minimum. JS mirror: validateAll's `asNeededException`
# ('No full weekend off this block', units 1). `weekendOff.perMissing` is now unused by the model.
def _add_weekend_off_term(model, payload: Payload, store: VarStore, group: TermGroup, weights: dict) -> None:
    if not payload.settings.enforce_weekend_off:
        return
    coef = int(weights["asNeededUse"]["perUnit"])
    pairs = _weekend_pairs(payload)
    if not pairs:
        return
    for resident in payload.residents:
        both_off_vars = []
        for sat, sun in pairs:
            work_sat = store.work[(resident.id, sat)]
            work_sun = store.work[(resident.id, sun)]
            both_off = model.new_bool_var(f"weekend_off[{resident.id},{sat}]")
            model.add_bool_and([work_sat.negated(), work_sun.negated()]).only_enforce_if(both_off)
            model.add_bool_or([work_sat, work_sun]).only_enforce_if(both_off.negated())
            both_off_vars.append(both_off)
        has_off_weekend = model.new_bool_var(f"has_off_weekend[{resident.id}]")
        model.add_max_equality(has_off_weekend, both_off_vars)
        group.add(coef, has_off_weekend.negated())


def _add_peds_mix_and_fm1_terms(model, payload: Payload, store: VarStore, group: TermGroup, weights: dict) -> None:
    """Combines pedsMixMin (soft floor on PED-area shifts for peds-mix
    residents) and fm1Peds (soft ceiling on PED-area shifts for FM-1
    residents) -- previously two separate functions that each ran their own
    terms_for(...) PED-area scan for the same resident when both caps
    applied. Scans at most once per resident, only when at least one of the
    two caps is actually in play for them."""
    mix_coef = int(weights["pedsMixMin"]["perUnit"])
    fm1_coef = int(weights["fm1Peds"]["perUnit"])
    D = len(payload.block.dates)
    for resident in payload.residents:
        mix_cap = resident.caps.peds_mix_min
        fm1_cap = resident.caps.fm1_peds_max
        want_mix = mix_cap is not None and mix_cap > 0
        fm1_ub = max(D - fm1_cap, 0) if fm1_cap is not None else 0
        want_fm1 = fm1_ub > 0
        if not want_mix and not want_fm1:
            continue
        peds_terms = terms_for(payload, store, resident.id, lambda sid: payload.shifts[sid].area == "PED", lambda d: True)
        assigned = sum(peds_terms) if peds_terms else 0
        if want_mix:
            shortfall = model.new_int_var(0, mix_cap, f"peds_min_shortfall[{resident.id}]")
            model.add_max_equality(shortfall, [mix_cap - assigned, 0])
            group.add(mix_coef, shortfall)
        if want_fm1:
            overage = model.new_int_var(0, fm1_ub, f"fm1_peds_overage[{resident.id}]")
            model.add_max_equality(overage, [assigned - fm1_cap, 0])
            group.add(fm1_coef, overage)


def _add_intern_pair_term(model, payload: Payload, store: VarStore, group: TermGroup, weights: dict) -> None:
    coef = int(weights["internPair"]["perExcess"])
    for (shift_id, date_str), pairs in store.by_shift_date.items():
        intern_terms = [var for resident_id, var in pairs if payload.residents_by_id[resident_id].is_intern]
        if len(intern_terms) < 2:
            continue
        ub = len(intern_terms) - 1
        over = model.new_int_var(0, ub, f"intern_pair[{shift_id},{date_str}]")
        model.add_max_equality(over, [sum(intern_terms) - 1, 0])
        group.add(coef, over)


def _add_band8_terms(model, payload: Payload, store: VarStore, group: TermGroup, weights: dict) -> None:
    _add_peds_mix_and_fm1_terms(model, payload, store, group, weights)
    _add_intern_pair_term(model, payload, store, group, weights)


# ---- batch 2 (chief round-2 plan, section A/C): trauma-run placement,
# night-duration alternation, 2nd rest day, intern peds-night target ----
# All five terms live in solver/model/trauma_runs.py (also owns the hard
# <=2-trauma-per-run cap, added separately by build.py/elastic.py -- see that
# module's docstring). Every one is a documented no-op when its payload
# field(s) are absent/empty/zero, so this call is unconditional here.

def _add_trauma_run_batch2_terms(model, payload: Payload, store: VarStore, group: TermGroup, weights: dict) -> None:
    add_trauma_second_in_run_terms(model, payload, store, group, int(weights["traumaSecondInRun"]["perUnit"]))
    add_night_duration_alternation_terms(
        model, payload, store, group, int(weights["nightDurationAlternation"]["perUnit"])
    )
    add_second_rest_day_terms(model, payload, store, group, int(weights["secondRestDay"]["perUnit"]))
    add_peds_intern_night_deficit_term(
        model, payload, store, group, int(weights["pedsInternNightDeficit"]["perUnit"])
    )


# ---- round 2b: EM-count composition + PGY gating pool-restrict (soft cost
# translation) -- both live in solver/model/em_composition.py, both
# documented no-ops when their id-list payload field(s) are absent/empty. ----

def _add_em_composition_round2b_terms(model, payload: Payload, store: VarStore, group: TermGroup, weights: dict) -> None:
    add_em_composition_terms(model, payload, store, group, weights)
    add_pgy_fallback_terms(model, payload, store, group, weights)


# ---- R7 (2026-09-27, gap 3): prefer a true primary PGY over an available substitute ----

def _add_true_primary_preference_term(model, payload: Payload, store: VarStore, group: TermGroup, weights: dict) -> None:
    add_true_primary_preference_terms(model, payload, store, group, int(weights["seniorTruePrimary"]["perUnit"]))


# ---- rule 42: dowPreference ----

def _add_dow_preference_term(payload: Payload, store: VarStore, group: TermGroup, weights: dict) -> None:
    scale = int(weights["dowPreference"]["scale"])
    for p in payload.preferences:
        var = store.get_x(p.resident_id, p.shift_id, p.date)
        if var is None:
            continue
        group.add(-scale * p.bonus, var)


def _add_pod_third_body_term(model, payload: Payload, store: VarStore, group: TermGroup, weights: dict) -> None:
    add_pod_third_body_terms(model, payload, store, group, weights)


def _add_wed_pod_bamc_term(model, payload: Payload, store: VarStore, group: TermGroup, weights: dict) -> None:
    add_wed_pod_bamc_terms(model, payload, store, group, weights)


def _add_ped_night_priority_term(model, payload: Payload, store: VarStore, group: TermGroup, weights: dict) -> None:
    add_ped_night_priority_terms(model, payload, store, group, weights)


def build_objective(model, payload: Payload, store: VarStore, coverage_result: CoverageResult) -> ObjectiveInfo:
    weights = apply_rule_priority(merged_weights(payload), payload.rule_priority)

    # R9: 4 groups instead of 1 -- see TIER_*/STAGE_ORDER's own docstring just
    # above for exactly which JS betterQuality slot each corresponds to. Every
    # _add_*_term call below writes into exactly one of these, so
    # sum(group.terms for every group) is IDENTICAL to the old single-`group`
    # sum -- `total_expr` below is unchanged in VALUE from before this
    # refactor, only re-partitioned, which is what keeps every pre-existing
    # weighted-objective test (test_weight_tiering.py et al.) green unchanged.
    tier_errors = TermGroup(TIER_ERRORS)
    tier_blocking = TermGroup(TIER_BLOCKING)
    tier_rank = TermGroup(TIER_RANK)
    tier_quality = TermGroup(TIER_QUALITY)
    tier_rest = TermGroup(TIER_REST)

    _add_coverage_term(payload, tier_rank, coverage_result, weights)
    _add_as_needed_term(payload, store, tier_rank, weights)
    _add_night_excess_term(model, payload, store, tier_rank, weights)
    _add_weekend_off_term(model, payload, store, tier_rank, weights)
    rest_first = rest_outranks_coverage(payload.rule_priority)
    rest_weights = weights
    if rest_first:
        _add_overstaff_term(tier_rank, coverage_result, weights)
    else:
        # Coverage-first: JS never ranks overstaff above rest, but it must stay above TIER_QUALITY.
        # It shares TIER_REST with the rest term, and rest's coefficient is scaled so that ONE rest
        # violation outweighs the WHOLE possible overstaff sum (provable lexicographic dominance:
        # scale = floor(total overstaff weight / rest weight) + 1).
        _add_overstaff_term(tier_rest, coverage_result, weights)
        overstaff_total = int(weights["overstaffCoverage"]["perUnit"]) * len(coverage_result.overstaff)
        rest_unit = max(1, int(weights["postNightRest"]["perViolation"]))
        scale = overstaff_total // rest_unit + 1
        rest_weights = {**weights, "postNightRest": {**weights["postNightRest"], "perViolation": rest_unit * scale}}
    target_deficit_vars = _add_target_deficit_terms(
        model, payload, store, tier_errors, tier_quality, tier_blocking, weights
    )
    post_night_rest_penalties = _add_post_night_rest_term(
        model, payload, store, tier_blocking if rest_first else tier_rest, rest_weights
    )
    _add_fairness_terms(model, payload, store, tier_quality, weights)
    _add_isolated_night_term(model, payload, store, tier_quality, weights)
    _add_night_fragment_term(model, payload, store, tier_quality, weights)
    _add_work_shape_term(model, payload, store, tier_quality, weights)
    _add_area_spread_term(model, payload, store, tier_quality, weights)
    _add_variety_terms(model, payload, store, tier_quality, weights)
    _add_short_night_stint_term(model, payload, store, tier_quality, weights)
    _add_band8_terms(model, payload, store, tier_quality, weights)
    _add_trauma_run_batch2_terms(model, payload, store, tier_quality, weights)
    _add_trauma_cap_excess_term(model, payload, store, tier_quality, weights)
    _add_em_composition_round2b_terms(model, payload, store, tier_quality, weights)
    _add_true_primary_preference_term(model, payload, store, tier_quality, weights)
    _add_dow_preference_term(payload, store, tier_quality, weights)
    _add_pod_third_body_term(model, payload, store, tier_quality, weights)
    _add_wed_pod_bamc_term(model, payload, store, tier_quality, weights)
    add_avoid_night_dow_terms(model, payload, store, tier_quality, weights)
    _add_ped_night_priority_term(model, payload, store, tier_quality, weights)
    add_hint_stickiness_term(model, payload, store, tier_quality, weights)

    groups = {TIER_ERRORS: tier_errors, TIER_BLOCKING: tier_blocking, TIER_RANK: tier_rank, TIER_REST: tier_rest, TIER_QUALITY: tier_quality}
    stage_exprs = {name: sum((coef * expr for coef, expr in g.terms), start=0) for name, g in groups.items()}
    total_expr = sum((stage_exprs[name] for name in STAGE_ORDER), start=0)
    # Default/fallback objective -- solve.py's `_solve_staged` overrides this
    # with its own per-stage `model.minimize()` calls when
    # `payload.config.objective_mode == "staged"` (the new default); a caller
    # that still wants the pre-R9 single-shot weighted solve
    # (`objectiveMode: "weighted"`) gets exactly this, unchanged.
    model.minimize(total_expr)

    return ObjectiveInfo(
        total_expr=total_expr,
        coverage_slacks=coverage_result.slacks,
        post_night_rest_penalties=post_night_rest_penalties,
        target_deficit_vars=target_deficit_vars,
        coverage_overstaff=coverage_result.overstaff,
        weights=weights,
        stage_exprs=stage_exprs,
    )
