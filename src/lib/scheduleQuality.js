// src/lib/scheduleQuality.js
// Pure schedule-quality scorer for the generator's quality harness / best-of-N restart. No
// React, no side effects. Imports only from sibling src/lib/ modules (shifts.js, dates.js,
// coverage.js) — never from ResidentScheduler.jsx, which would create a circular import (that
// file imports lib/* the other direction).
//
// Design intent (see plan doc "Key decisions & tradeoffs"): scoring is schedule-derived wherever
// possible — coverage/target/fairness/night-shape facts are all recomputed straight off the
// `schedule` object, never trusted from a caller-supplied report array. The only two report-like
// inputs accepted (`seniorGapCount`/`restCompromiseCount`) are counts the caller computes from the
// FINAL schedule (post-repair), not raw fill-time bookkeeping — see ResidentScheduler.jsx's
// `buildQualityInput` for how those are produced.

import { SHIFT_MAP, shiftActiveOnDow, isNightShiftId } from './shifts.js';
import { parseDate, addDays, toDateStr } from './dates.js';
import { getCoverageFor, twelveHourStateFor } from './coverage.js';
import { varietyStats } from './variety.js';

// Area-churn continuity is only rewarded up to this many days in one area (2026-11-22 variety rule):
// leaving an area after >= AREA_CHURN_FREE_AFTER days costs nothing, so continuity stops pushing
// long identical runs. Mirrored (approximately) by the solver's lowered workShape.areaChurnCost.
export const AREA_CHURN_FREE_AFTER = 3;

// Share of a resident's worked block that may sit in a single shift AREA before areaSpread starts
// charging. 0.5 is deliberately generous rather than tight: POD and FLEX each carry roughly a
// third of the daily coverage minimum, so a half-POD block is unremarkable and must cost nothing.
// Only genuine concentration — the "eleven POD-E in one block" case this metric was added for —
// should score. Exported so a test can assert against the real number instead of restating it.
export const AREA_CONCENTRATION_FLOOR = 0.5;

// Night-run shape costs (2026-10-28, chief explicitly wants each resident's nights consolidated
// into as few runs as possible with no standalone single nights; supersedes the old "61% of real
// runs are 1-3 nights" calibration that kept these at 2.3 / 4). An EXTRA run (every run beyond a
// resident's first, edge runs included) costs AVOIDABLE when the resident's whole night total fits
// in one run, FORCED otherwise. A standalone interior single night additionally costs SINGLETON.
// Exported so night-merge moves and tests share the numbers. Real Block 6: chief hand schedule had
// 6 isolated singles / 13 multi-run residents vs 24 / 29 from the generator.
export const NIGHT_EXTRA_RUN_AVOIDABLE = 6;
export const NIGHT_EXTRA_RUN_FORCED = 2;
export const NIGHT_SINGLETON_COST = 6;

// Maximal consecutive-date night runs for one resident row -> [{start, end, len}] (indices into
// `dates`). `isNight(shiftId)` is passed in so callers keep one definition of "night".
export function nightRunsOf(rs, dates, isNight) {
  const runs = [];
  let i = 0;
  while (i < dates.length) {
    if (!isNight(rs[dates[i]])) { i++; continue; }
    let j = i;
    while (j + 1 < dates.length && isNight(rs[dates[j + 1]]) && toDateStr(addDays(parseDate(dates[j]), 1)) === dates[j + 1]) j++;
    runs.push({ start: i, end: j, len: j - i + 1 });
    i = j + 1;
  }
  return runs;
}

// Night-shape cost of one resident's runs (the single implementation behind nightShapePenalty AND
// the night-merge move's cheap pre-filter, so they cannot drift). `lastIdx` = last date index.
export function nightFragmentationCost(runs, lastIdx, maxRun) {
  const totalNights = runs.reduce((sum, run) => sum + run.len, 0);
  const avoidableSplit = totalNights <= maxRun;
  let cost = Math.max(runs.length - 1, 0) * (avoidableSplit ? NIGHT_EXTRA_RUN_AVOIDABLE : NIGHT_EXTRA_RUN_FORCED);
  for (const run of runs) {
    if (run.len === 1 && run.start > 0 && run.end < lastIdx) cost += NIGHT_SINGLETON_COST;
  }
  return cost;
}

// Population standard deviation (denominator = N, not N-1) — we're measuring spread within a
// fixed, fully-known group (every resident in that category/pgy cohort on this block), not
// estimating a sample statistic, so population stddev is the correct measure here.
function stddevPop(values) {
  if (values.length === 0) return 0;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

function groupKey(r) { return `${r.category}::${r.pgy}`; }

// Mean, over (category,pgy) groups with >=2 members within `population`, of the population
// stddev of valueFn(resident) within each group. Groups with fewer than 2 members contribute
// nothing (a group of 1 has no meaningful spread) and are excluded from the mean itself, not
// counted as a 0.
function groupedSpread(population, valueFn) {
  const groups = new Map();
  for (const r of population) {
    const k = groupKey(r);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  const stddevs = [];
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    stddevs.push(stddevPop(members.map(valueFn)));
  }
  return stddevs.length ? stddevs.reduce((a, b) => a + b, 0) / stddevs.length : 0;
}

function assignedCount(schedule, rid, dates) {
  const rs = schedule[rid] || {};
  let n = 0;
  for (const ds of dates) if (rs[ds]) n++;
  return n;
}

// Trauma-night-within-run penalty (mirrors ResidentScheduler.jsx's candidatePool traumaRunCapped
// hard exclusion and score()'s traumaSecondInRun soft term — the retrospective counterpart of that
// same chief-directed rule): for ONE night run, max(0, trauma-nights-in-run - 1) — i.e. every
// trauma night beyond the first, wherever it sits. The old mid-run-position component was DROPPED
// 2026-10-30 (chief + PD: trauma-night position within a run is no longer a rule). `run` is
// `{start, end, len}` (indices into `dates`), matching nightShapePenalty's own run-detection
// shape. Exported for direct unit testing (src/lib/scheduleQuality.test.js).
export function traumaRunPenaltyFor(rs, run, dates) {
  let traumaCount = 0;
  for (let i = run.start; i <= run.end; i++) if (rs[dates[i]] === 'TRAUMA-N') traumaCount++;
  return Math.max(0, traumaCount - 1);
}

// Second-rest-day penalty (mirrors score()'s secondRestDay soft term — the retrospective
// counterpart): a night run of >=3 nights whose 1st following date is a genuine rest day (empty)
// but whose 2nd following date is WORKED counts once — the chief's own data shows a modal 2-day
// gap after a night run, so leaving only one is a real (if soft) deviation. Block-edge exempt: if
// the 2nd following date falls outside the block's own date range at all, there's nothing to
// observe, so this is not counted as a violation. Exported for direct unit testing.
export function secondRestDayPenaltyFor(rs, run, dates, lastIdx) {
  if (run.len < 3) return 0;
  const day2Idx = run.end + 2;
  if (day2Idx > lastIdx) return 0; // block-edge exempt — 2nd following date isn't in this block
  const day1Idx = run.end + 1;
  if (rs[dates[day1Idx]]) return 0; // day 1 was also worked — not the "exactly 1 rest day" shape
  return rs[dates[day2Idx]] ? 1 : 0;
}

// computeQualityMetrics: derives every scoring fact directly from `schedule` (+ coverage/dates/
// residents/targets/nightRules/weekendPairs), except seniorGapCount/restCompromiseCount, which
// arrive pre-computed by the caller from the final (post-repair) schedule.
export function computeQualityMetrics({
  schedule,
  coverage,
  dates,
  residents,
  targets,
  // UNDELTA'D per-resident target (see ResidentScheduler.jsx's getShiftTarget/buildQualityInput —
  // "buy-down" feature). `targets` is the EFFECTIVE (delta'd) value used everywhere else in this
  // module; the AY carryover blend below needs the baseline instead, or a single-block delta gets
  // multiplied across every prior block in the AY (target 19, delta -2, 3 prior blocks would
  // otherwise scale to 19-2=17 * 4 = 68 instead of the real 19+19+19+17 = 74 obligation, reading
  // the resident as over-worked for the rest of the block). Per-resident `?? target` fallback is
  // MANDATORY, not cosmetic: several existing callers (baselineSuite.js, generator.harness.test.js,
  // most of scheduleQuality.test.js) never pass this map, and `undefined * n` is NaN — without the
  // fallback `scaledTarget` silently collapses to 0 and ayDeficitSpread goes to 0 with no test
  // failing loudly. Defaults to {} so an omitting caller's `baselineTargets[r.id]` reads
  // undefined and the fallback engages for every resident.
  baselineTargets = {},
  nightOnlyIds,
  nightRules,
  weekendPairs,
  seniorGapCount,
  restCompromiseCount,
  // Count of validateAll `asNeededException` warns (see FAIRNESS_AXIS_WEIGHTS.asNeededUse). Caller-
  // computed from the issue list, like restCompromiseCount; default 0 so older callers are unchanged.
  asNeededCount = 0,
  // Supplied by buildQualityInput rather than imported: this module must never import from
  // ResidentScheduler.jsx (that file imports lib/* the other direction — circular). Defaulted so
  // an older/among-tests caller that omits it still produces a finite workShapePenalty.
  maxConsecutiveWorkDays = 6,
  // Shift-variety soft rule (lib/variety.js): normalized rule {enabled,maxSameShiftRun,pairStackDays} and the
  // resident ids that take part in pair stacking (EM residents, same set the solver uses). Omitted = no-op.
  variety = null,
  pairResidentIds = null,
  // AY-to-date carryover (Phase 2). `ayPriorTotals` maps residentId -> {nights, weekendDates,
  // holidays, assigned, blocks} accumulated over PUBLISHED earlier blocks in the same academic
  // year. A resident with no history is ABSENT from the map, never present-with-zeros — see the
  // no-history handling below for why that distinction is load-bearing. Defaults to {} so every
  // caller that doesn't supply it gets exactly today's block-only behavior.
  ayPriorTotals = {},
  ayCarryoverFullAt = 3,
  // Holiday dates falling inside THIS block, resolved by the caller from the AY's chief-editable
  // holiday list (see lib/holidays.js — an AY with no configured holidays yields none, and this
  // whole metric is then a strict no-op). Accepted as an array or a Set; normalized below.
  holidayDates = [],
  // 12h-window context (chief-definable ACEP/AAEM/SAEM-style conference windows — see
  // coverage.js's TWELVE_HOUR_IDS/twelveHourStateFor). The scorer must see EXACTLY the coverage
  // the generator saw, or it permanently disagrees with the thing it's supposed to be scoring
  // (every 12h shift's DEFAULT_COVERAGE minimum would count as a phantom miss on every ordinary
  // date). This module can't import ResidentScheduler.jsx's ayConf state itself (circular — see
  // file header), so the caller (buildQualityInput) must pass it through. Defaults to {} so an
  // older/omitting caller still gets a resolvable (all-empty) state.
  ayConf = {},
}) {
  // coverageMiss: Σ over dates × every catalog shift of max(0, coverageMin - filledCount).
  let coverageMiss = 0;
  const scheduleResidentIds = Object.keys(schedule || {});
  for (const ds of dates) {
    const dow = parseDate(ds).getDay();
    // Resolved once per date, not per shift — twelveHourStateFor re-walks every configured window
    // on each call, and there are ~40 shift ids to check against the same date.
    const twelveHourState = twelveHourStateFor(ds, ayConf);
    // One pass over the roster builds shiftId -> headcount for this date, replacing what used to be
    // a full scheduleResidentIds scan per shift per date (O(dates x shifts x residents) ->
    // O(dates x (residents + shifts))). Same fix, and the same Map idiom, that computeCoverageByDate
    // in ResidentScheduler.jsx already applies to the identical "count who is on this shift today"
    // question — this module just never had it back-ported. Worth doing here specifically because
    // computeQualityMetrics runs once per generateScheduleBest ATTEMPT (21x per call), so the old
    // shape cost ~611k comparisons per generation on the standard fixture.
    const countsBySid = new Map();
    for (const rid of scheduleResidentIds) {
      const sid = schedule[rid]?.[ds];
      if (sid) countsBySid.set(sid, (countsBySid.get(sid) || 0) + 1);
    }
    for (const shiftId of Object.keys(SHIFT_MAP)) {
      // A shift absent from SHIFT_DOW on this weekday doesn't exist at all today (e.g.
      // TRAUMA-D/TRAUMA-N only run specific weekdays) — same guard as computeCoverageByDate/
      // composeCoverage/generator.harness.test.js, or every non-existent day charges a phantom
      // coverage miss the generator never had a chance to fill. Expressed via the shared
      // shiftActiveOnDow helper rather than re-inlining the SHIFT_DOW lookup, so this file and the
      // six call sites in ResidentScheduler.jsx can't drift on what "exists today" means.
      if (!shiftActiveOnDow(shiftId, dow)) continue;
      const { min } = getCoverageFor(shiftId, coverage, dow, twelveHourState);
      if (min <= 0) continue;
      const filled = countsBySid.get(shiftId) || 0;
      if (filled < min) coverageMiss += (min - filled);
    }
  }

  // Schedulable, target-bearing population — the only pool spreads/underTarget are computed
  // over (raw headcounts across residents with different targets would be unfair; see
  // deficitSpread below for the normalized-ratio fix).
  const targetBearing = residents.filter(r => targets[r.id] != null);

  let underTargetTotal = 0;
  for (const r of targetBearing) {
    const target = targets[r.id];
    const assigned = assignedCount(schedule, r.id, dates);
    underTargetTotal += Math.max(0, target - assigned);
  }

  // deficitSpread: normalized assigned/target ratio, not raw counts — two residents with
  // different targets but equal completion ratio should contribute zero spread.
  const deficitSpread = groupedSpread(targetBearing, r => {
    const target = targets[r.id];
    const assigned = assignedCount(schedule, r.id, dates);
    return target > 0 ? assigned / target : 0;
  });

  // nightSpread: same target-bearing population, minus night-only residents (excluded from both
  // the group membership and the spread calc — their night counts are structural, not a fairness
  // signal).
  const nightPopulation = targetBearing.filter(r => !nightOnlyIds.has(r.id));
  const nightSpread = groupedSpread(nightPopulation, r => {
    const rs = schedule[r.id] || {};
    let n = 0;
    for (const ds of dates) if (isNightShiftId(rs[ds])) n++;
    return n;
  });

  // weekendSpread: count of individual weekend DATES worked (a date counts if it appears in any
  // pair in weekendPairs — Saturday or Sunday individually — not per weekend-pair).
  const weekendDates = new Set();
  for (const pair of weekendPairs) for (const ds of pair) weekendDates.add(ds);
  const weekendSpread = groupedSpread(targetBearing, r => {
    const rs = schedule[r.id] || {};
    let n = 0;
    for (const ds of weekendDates) if (rs[ds]) n++;
    return n;
  });

  // holidaySpread: count of chief-configured HOLIDAY dates worked, spread across each
  // (category,pgy) cohort — the same construction as weekendSpread, over a much sparser and far
  // more contested set of dates.
  //
  // STRICT NO-OP ON EMPTY CONFIG. With no holidays configured for the AY (the state of every
  // existing block, and of the committed quality-baseline fixtures) `holidayDateSet` is empty and
  // this is exactly 0 — not "0 by arithmetic coincidence", but by an explicit early exit, so the
  // guarantee is visible rather than inferred. Same discipline as the AY-carryover blend below.
  //
  // A resident on vacation/approved time off over a holiday counts 0 for it, exactly like anyone
  // else who didn't work — see lib/holidays.js's header on why "unavailable" is deliberately not
  // "spared" (their lower total is what steers the NEXT holiday toward them).
  const holidayDateSet = holidayDates instanceof Set ? holidayDates : new Set(holidayDates || []);
  const holidaySpread = holidayDateSet.size === 0 ? 0 : groupedSpread(targetBearing, r => {
    const rs = schedule[r.id] || {};
    let n = 0;
    for (const ds of holidayDateSet) if (rs[ds]) n++;
    return n;
  });

  // ── AY-to-date carryover blend ────────────────────────────────────────────────────────────
  // Fairness measured only inside one block lets a resident who was hammered last block start even
  // again this block. These three spreads are therefore re-measured over (prior AY total + this
  // block) and blended into the block-only figures above.
  //
  // Two properties this MUST have, both load-bearing:
  //   1. STRICT NO-OP ON EMPTY HISTORY. With no published prior blocks, `confidence` is 0 and every
  //      blended value is exactly the block-only value. That keeps the committed baseline fixtures
  //      (which carry no history) meaningful, and means turning this on cannot change behavior for
  //      anyone who hasn't published a block yet.
  //   2. NO-HISTORY RESIDENTS ARE EXCLUDED, NOT ZEROED. A resident absent from ayPriorTotals is
  //      dropped from the AY population entirely. Treating them as 0 prior nights would read as
  //      maximally under-worked and would systematically load the newest resident on the roster —
  //      the exact opposite of the fairness this is for.
  const withHistory = targetBearing.filter(r => ayPriorTotals[r.id]?.blocks > 0);
  const nightWithHistory = withHistory.filter(r => !nightOnlyIds.has(r.id));

  // Confidence ramps with how much history the population actually has. groupedSpread already
  // ignores groups smaller than 2, but a population that small can't express a spread at all, so
  // fall to 0 rather than trusting a one-resident "AY spread".
  const meanPriorBlocks = withHistory.length
    ? withHistory.reduce((sum, r) => sum + ayPriorTotals[r.id].blocks, 0) / withHistory.length
    : 0;
  const confidence = withHistory.length >= 2 && ayCarryoverFullAt > 0
    ? Math.min(1, meanPriorBlocks / ayCarryoverFullAt)
    : 0;

  let blendedDeficitSpread = deficitSpread;
  let blendedNightSpread = nightSpread;
  let blendedWeekendSpread = weekendSpread;
  let blendedHolidaySpread = holidaySpread;

  if (confidence > 0) {
    const ayDeficitSpread = groupedSpread(withHistory, r => {
      const target = targets[r.id];
      const prior = ayPriorTotals[r.id];
      // Prior blocks are scaled by the UNDELTA'D baseline target (bt), not the current block's
      // possibly-bought-down `target` — a one-block delta must not retroactively apply to blocks
      // it never affected. This block's own contribution still uses the effective `target`, since
      // that's what the resident was actually held to this block.
      const bt = baselineTargets?.[r.id] ?? target;
      const scaledTarget = bt > 0 ? bt * prior.blocks + target : 0;
      const total = prior.assigned + assignedCount(schedule, r.id, dates);
      return scaledTarget > 0 ? total / scaledTarget : 0;
    });
    const ayNightSpread = groupedSpread(nightWithHistory, r => {
      const rs = schedule[r.id] || {};
      let n = ayPriorTotals[r.id].nights;
      for (const ds of dates) if (isNightShiftId(rs[ds])) n++;
      return n;
    });
    const ayWeekendSpread = groupedSpread(withHistory, r => {
      const rs = schedule[r.id] || {};
      let n = ayPriorTotals[r.id].weekendDates;
      for (const ds of weekendDates) if (rs[ds]) n++;
      return n;
    });

    // Holiday carryover is the MOST important of the four, and the reason carryover exists at all
    // for this metric: holidays are sparse (a handful of dates a year, often one or zero inside a
    // given 28-day block), so within-block spread alone can never express "she worked Thanksgiving,
    // so he takes Christmas." Measured over the year, it can. Blended on the same confidence ramp
    // as the other three rather than a bespoke one — a program with too little published history to
    // trust for nights has too little to trust for holidays either.
    //
    // Blended over `withHistory`, NOT over everyone: a resident absent from ayPriorTotals is
    // excluded, never read as zero holidays worked. Zeroing them would mark the newest resident on
    // the roster as maximally holiday-deprived and aim every holiday straight at them.
    const ayHolidaySpread = holidayDateSet.size === 0 ? 0 : groupedSpread(withHistory, r => {
      const rs = schedule[r.id] || {};
      let n = ayPriorTotals[r.id].holidays || 0;
      for (const ds of holidayDateSet) if (rs[ds]) n++;
      return n;
    });

    const blend = (blockValue, ayValue) => (1 - confidence) * blockValue + confidence * ayValue;
    blendedDeficitSpread = blend(deficitSpread, ayDeficitSpread);
    blendedNightSpread = blend(nightSpread, ayNightSpread);
    blendedWeekendSpread = blend(weekendSpread, ayWeekendSpread);
    blendedHolidaySpread = blend(holidaySpread, ayHolidaySpread);
  }

  // nightShapePenalty: maximal consecutive-date night runs per non-night-only resident. A run
  // touching the block's first or last date is exempt from all penalties (edge policy mirrors the
  // validator, which tolerates short runs that may continue into the adjacent block).
  let nightShapePenalty = 0;
  let traumaRunPenalty = 0;
  let secondRestDayPenalty = 0;
  const lastIdx = dates.length - 1;
  for (const r of residents) {
    if (nightOnlyIds.has(r.id)) continue;
    const rs = schedule[r.id] || {};
    const runs = nightRunsOf(rs, dates, isNightShiftId);
    // Second-rest-day penalty is checked against every run (only the run's OWN end matters — a
    // run touching the block's START but not its end is still fully checkable), unlike the
    // shortness/fragmentation/trauma-position penalties below, which are edge-exempt on BOTH
    // sides (see traumaRunPenaltyFor/secondRestDayPenaltyFor's own comments for why).
    for (const run of runs) secondRestDayPenalty += secondRestDayPenaltyFor(rs, run, dates, lastIdx);
    // AVOIDABLE vs FORCED fragmentation (chief preference 2026-10-14, strengthened 2026-10-28:
    // consolidate nights into as few runs as possible; NIGHT_RULES.maxRun stays a hard 6).
    // `totalNights` sums EVERY run against `nightRules.maxRun`: if the resident's whole block of
    // nights fits in one run, the split was avoidable. EVERY run beyond the first is charged, edge
    // runs included (an edge run is still one of the resident's runs); only the SINGLETON charge is
    // interior-only, since an edge run may continue into the adjacent block. See
    // nightFragmentationCost. History: 2.3/4 (2026-10-14, raising it regressed baselines because no
    // merge mechanism existed) -> now paired with the night-merge move in ResidentScheduler.jsx.
    nightShapePenalty += nightFragmentationCost(runs, lastIdx, nightRules.maxRun);
    for (const run of runs) {
      if (run.start > 0 && run.end < lastIdx) traumaRunPenalty += traumaRunPenaltyFor(rs, run, dates);
    }

  }

  // workShapePenalty: the shape of each resident's WORKED days across the block, regardless of
  // shift type — the general-purpose complement to nightShapePenalty, which only ever sees night
  // runs. Motivated by the chief's "fixed bad sequences" hand-fixes: individually legal shifts that
  // add up to an ugly stretch (scattered singles, churning between areas day to day, a shift butted
  // against the start or end of vacation).
  //
  // IMPORTANT — fragmentation is NOT scored the way nightShapePenalty scores it. The night metric
  // penalizes every run beyond the first because one clean night run per block is the goal. Worked
  // days cannot work that way: MAX_CONSECUTIVE_WORK_DAYS caps a run at 6, so a resident with an
  // 18-shift target REQUIRES at least 3 runs. Penalizing "every run beyond the first" would punish
  // legally-mandated structure. Instead, runs are compared against the theoretical minimum
  // ceil(worked / maxConsecutiveWorkDays), and only the excess is penalized.
  let workShapePenalty = 0;
  // areaSpread: block-AGGREGATE area concentration, the selection-time mirror of
  // SCORE_WEIGHTS.areaShare at fill time. Without it, a fill-time term alone cannot steer
  // generateScheduleBest, which picks among its 20 seeded attempts purely by quality vector.
  //
  // Deliberately a DIFFERENT AXIS from the area-churn charge further down this same loop, which
  // pulls the other way: churn asks "did today's area differ from yesterday's", areaSpread asks
  // "did one area swallow the whole block". Both are satisfied at once by runs of a single area
  // that DIFFER from run to run — POD-POD-POD then PED-PED-PED — so they do not fight. That axis
  // separation is precisely what the reverted Phase 2.3 type-churn term lacked: it opposed
  // mixShare on mixShare's own axis and consistently made workShapePenalty worse.
  let areaSpread = 0;
  for (const r of residents) {
    const rs = schedule[r.id] || {};
    const offDates = new Set([...(r.vacationDates || []), ...(r.approvedDatesOff || [])]);

    const runs = [];
    let i = 0;
    let worked = 0;
    while (i < dates.length) {
      if (!rs[dates[i]]) { i++; continue; }
      const start = i;
      let j = i;
      while (
        j + 1 < dates.length &&
        rs[dates[j + 1]] &&
        toDateStr(addDays(parseDate(dates[j]), 1)) === dates[j + 1]
      ) j++;
      const len = j - start + 1;
      worked += len;
      runs.push({ start, end: j, len });
      i = j + 1;
    }
    if (!runs.length) continue;

    // Charge only the EXCESS over AREA_CONCENTRATION_FLOOR, so ordinary area-heaviness is free.
    // A resident whose eligibility offers no real alternative (off-service categories, narrow
    // rotation overrides) sits at the same concentration in EVERY candidate schedule, so their
    // contribution is an identical constant across all 20 seeds and cancels in the comparison
    // rather than distorting it — which is why this needs no eligibility plumbing to be fair.
    const areaTally = {};
    for (const ds of dates) {
      const a = SHIFT_MAP[rs[ds]]?.area;
      if (a) areaTally[a] = (areaTally[a] || 0) + 1;
    }
    const topArea = Math.max(0, ...Object.values(areaTally));
    areaSpread += Math.max(0, topArea - Math.ceil(worked * AREA_CONCENTRATION_FLOOR));

    // Block-edge exemption mirrors nightShapePenalty: a run touching the first or last date may
    // legitimately continue into the adjacent block, so its shape can't be judged from here.
    const interior = runs.filter(run => run.start > 0 && run.end < lastIdx);

    // Scattered singles and near-singles. A lone shift between two days off is the "awkward gap"
    // pattern; a 2-day run is mildly undesirable but common and cheap to tolerate.
    for (const run of interior) {
      if (run.len === 1) workShapePenalty += 3;
      else if (run.len === 2) workShapePenalty += 1;
    }

    // Excess fragmentation beyond what the consecutive-day cap forces.
    const minRuns = Math.ceil(worked / maxConsecutiveWorkDays);
    workShapePenalty += 2 * Math.max(0, runs.length - minRuns);

    // Area churn: consecutive worked days in a different shift AREA. Working POD three days running
    // is easier than POD/PED/FLEX on rotation. Only counted WITHIN a run (consecutive dates), so a
    // day off between assignments resets it and costs nothing.
    for (const run of interior) {
      let streak = 1;
      for (let k = run.start; k < run.end; k++) {
        const a = SHIFT_MAP[rs[dates[k]]]?.area;
        const b = SHIFT_MAP[rs[dates[k + 1]]]?.area;
        if (a && b && a !== b) {
          // Continuity reward is capped: leaving after AREA_CHURN_FREE_AFTER+ days in one area is free.
          if (streak < AREA_CHURN_FREE_AFTER) workShapePenalty += 1;
          streak = 1;
        } else streak++;
      }
    }

    // Phase 2.3 (day<->eve<->night type-churn) was implemented here as a mirror of score()'s
    // typeChurn term, then reverted alongside it — isolated A/B testing showed the fill-time term
    // consistently INCREASED workShapePenalty (the opposite of its intent) via a destructive
    // mixShare interaction. See ResidentScheduler.jsx's SCORE_WEIGHTS comment for the measurement.

    // Vacation adjacency: a shift the day before vacation starts or the day after it ends. Scored
    // symmetrically because there's no evidence yet that one side matters more than the other —
    // see the plan's open questions. Cheap (1) so it only ever breaks ties.
    for (let k = 0; k < dates.length; k++) {
      if (!rs[dates[k]]) continue;
      const prev = toDateStr(addDays(parseDate(dates[k]), -1));
      const next = toDateStr(addDays(parseDate(dates[k]), 1));
      if (offDates.has(prev) || offDates.has(next)) workShapePenalty += 1;
    }
  }

  const vs = variety?.enabled
    ? varietyStats({ schedule, dates, residents, pairResidentIds, rule: variety })
    : { runExcess: 0, pairExcess: 0 };

  return {
    coverageMiss,
    seniorGaps: seniorGapCount,
    restCompromises: restCompromiseCount,
    underTargetTotal,
    // The three spreads reported (and consumed by computeQualityVector) are the AY-BLENDED values.
    // With no published history they are identical to the block-only figures by construction.
    deficitSpread: blendedDeficitSpread,
    nightSpread: blendedNightSpread,
    weekendSpread: blendedWeekendSpread,
    holidaySpread: blendedHolidaySpread,
    // Block-only originals kept alongside for diagnostics and for tests that need to prove the
    // blend is a strict no-op on empty history without re-deriving it.
    blockDeficitSpread: deficitSpread,
    blockNightSpread: nightSpread,
    blockWeekendSpread: weekendSpread,
    blockHolidaySpread: holidaySpread,
    ayCarryoverConfidence: confidence,
    nightShapePenalty,
    workShapePenalty,
    areaSpread,
    varietyRunExcess: vs.runExcess,
    pairStackExcess: vs.pairExcess,
    traumaRunPenalty,
    secondRestDayPenalty,
    asNeededUse: asNeededCount,
  };
}

// Maps each soft-rule id (as ordered by normalizeRulePriority) to its metric field.
const RULE_METRIC_FIELD = {
  coverageMin: 'coverageMiss',
  seniorComposition: 'seniorGaps',
  postNightRest: 'restCompromises',
};

// Per-axis components feeding the last quality-vector slot (fairnessPlusShape). Weights are the
// coefficients argued for in computeQualityVector's comments. `fairnessAxes` returns RAW (unweighted)
// values with `?? 0` guards for hand-built metrics; fairnessAxesTotal re-applies the weights, so
// sum(weight * axis) === slot 3 exactly. Used by the baseline gate to localize a regression.
export const FAIRNESS_AXIS_WEIGHTS = {
  underTargetTotal: 2,
  deficitSpread: 10,
  holidaySpread: 8,
  nightSpread: 6,
  weekendSpread: 4,
  nightShapePenalty: 1,
  workShapePenalty: 0.5,
  areaSpread: 2,
  // Shift-variety soft rule (2026-11-22, lib/variety.js). Same existing slot (never a 5th): a run-excess
  // DAY costs 10 (owner 2026-12-02, was 3: same as a deficitSpread unit, below an as-needed use of 40);
  // a pair-stacking excess co-occurrence costs 1 (far more of them exist, so a larger weight would let
  // pair-spreading dominate the slot). Solver mirror x50: varietyRun 500, pairStack 50.
  // A fill-time same-shift penalty in score() was tried 2026-12-02 and dropped: every setting that cut
  // runs also raised unfilled coverage on standard/realScale/conferenceBlock (coverage wins).
  varietyRunExcess: 10,
  pairStackExcess: 1,
  traumaRunPenalty: 2,
  secondRestDayPenalty: 1,
  // Program decision 2026-10-30 (as-needed rules): one count per validateAll `asNeededException` warn
  // (a goal-but-breakable gate, e.g. US/EM outside Sat/Sun/Mon, used to fill a coverage minimum).
  // Coefficient 40 is deliberately LARGE: one as-needed use outweighs a typical shape/fairness
  // difference (e.g. 0.5/workShape unit, 10/deficitSpread, 2/underTarget shift), so best-of-N prefers
  // the attempt that needed fewer exceptions when everything higher is equal — but it lives in this
  // EXISTING last slot (never a 5th slot: SCORE_WEIGHTS/vector is a ratchet), so it can never outrank
  // coverage (slot 0), rest, or seniority. The exception only exists to fill a coverage minimum, which
  // slot 0 rewards far more than 40.
  asNeededUse: 40,
};
export function fairnessAxes(metrics) {
  const out = {};
  for (const k of Object.keys(FAIRNESS_AXIS_WEIGHTS)) out[k] = metrics[k] ?? 0;
  return out;
}
export function fairnessAxesTotal(axes) {
  let t = 0;
  for (const k of Object.keys(FAIRNESS_AXIS_WEIGHTS)) t += FAIRNESS_AXIS_WEIGHTS[k] * (axes[k] ?? 0);
  return t;
}

// computeQualityVector: [n0, n1, n2, fairnessPlusShape], LOWER IS BETTER. n0/n1/n2 are the three
// soft-rule counts in `rulePriority` order (index 0 = highest priority = compared first) — a
// lexicographic tuple, not a scalar weighted sum, so a count in a lower-priority tier can never
// outrank any difference in a higher-priority tier regardless of magnitude.
export function computeQualityVector(metrics, rulePriority) {
  const [id0, id1, id2] = rulePriority;
  const n0 = metrics[RULE_METRIC_FIELD[id0]];
  const n1 = metrics[RULE_METRIC_FIELD[id1]];
  const n2 = metrics[RULE_METRIC_FIELD[id2]];
  // workShapePenalty joins the EXISTING last slot rather than becoming a 5th tuple element, on
  // purpose: a new slot would rank sequence aesthetics above coverage/seniority/rest, and shape
  // must never outrank those. Its 0.5 coefficient is deliberately below nightShapePenalty's
  // implicit 1.0 — work-shape is a softer preference than circadian night shaping, and it accrues
  // over far more days (every worked day, not just nights), so an equal coefficient would let it
  // dominate the whole slot.
  //
  // holidaySpread joins the same slot at coefficient 8 — between deficitSpread (10) and
  // nightSpread (6). The ordering is the argument:
  //   * BELOW deficitSpread(10), because overall workload fairness governs all ~28 days of the
  //     block and holiday equity governs one or two of them; a schedule that equalizes Christmas
  //     by leaving someone 4 shifts short of target is not a better schedule.
  //   * ABOVE nightSpread(6) and weekendSpread(4), because the underlying counts are far sparser.
  //     One extra night out of ~5, or one extra weekend day out of ~8, is a modest inequity; one
  //     extra Christmas out of the ONE Christmas in the year is total. A per-unit weight has to
  //     carry that difference, since the stddevs themselves are computed identically.
  // 8 also sits deliberately between them rather than at a new extreme: this term must be able to
  // break a tie between otherwise comparable schedules, never to buy its way past a real
  // target-fairness regression.
  //
  // `?? 0` guards callers built before this metric existed (several tests construct metrics
  // objects by hand) — undefined would poison the whole sum to NaN and silently make every
  // comparison false rather than failing loudly.
  //
  // traumaRunPenalty/secondRestDayPenalty (chief-directed trauma-run rules — see their own
  // computeQualityMetrics comments) join this SAME existing slot too, at small coefficients (2
  // and 1 respectively) — never a new slot, same reasoning as workShapePenalty/holidaySpread
  // above: these are shape/preference concerns and must never outrank coverage/seniority/rest.
  // 2 (trauma-run position/count) sits below nightShapePenalty's implicit 1.0-per-unit-length but
  // is still meaningfully larger than 1 (second-rest-day), since a mid-run/3rd-trauma placement is
  // a more concrete deviation from the chief's benchmark than a single missed rest day. `?? 0`
  // guards the same hand-built-metrics-object test callers as the other optional fields above.
  const fairnessPlusShape = fairnessAxesTotal(fairnessAxes(metrics));
  return [n0, n1, n2, fairnessPlusShape];
}

// compareVectors: plain lexicographic array compare. Negative if a<b (a better), positive if
// a>b, 0 if equal. `a`/`b` are always the same length at call sites in this app.
export function compareVectors(a, b) {
  for (let i = 0; i < a.length; i++) {
    const diff = a[i] - b[i];
    if (diff !== 0) return diff;
  }
  return 0;
}

// betterQuality: true iff `a` is strictly better than `b`. Compares (errorCount,
// blockingWarnCount, qualityVector) lexicographically — hard errors first (a floor no quality
// score can buy down), export-blocking warnings second, the quality tuple last. Equal on all
// three is NOT better (strict improvement only — see Step 6/7's repair-acceptance gate, which
// relies on ties keeping the pre-repair result).
//
// `opts.aboveMax` (ENGINE ARBITRATION only, pickEngineResult): inserts `aboveMaxCount` (validateAll
// `coverageAboveMax` issues, a warn that is NOT export-blocking) between blockingWarnCount and the
// quality vector, so an over-filled schedule loses to an otherwise-equal clean one. Not a 5th
// SCORE_WEIGHTS slot and off by default: the generator's own ladder (best-of-N, LNS, repair) keeps
// its policy that a resident's target beats a +1 over-max top-up.
export function betterQuality(a, b, opts) {
  const mid = opts?.aboveMax;
  const av = [a.errorCount, a.blockingWarnCount, ...(mid ? [a.aboveMaxCount ?? 0] : []), ...a.qualityVector];
  const bv = [b.errorCount, b.blockingWarnCount, ...(mid ? [b.aboveMaxCount ?? 0] : []), ...b.qualityVector];
  return compareVectors(av, bv) < 0;
}
