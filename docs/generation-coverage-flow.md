# How auto-generation reads coverage rules

Trace only. Rules and rationale live in `CLAUDE.md`, `docs/claude-detail.md` ("det": "Shift catalog, scheduling rules, generator", "CP-SAT solver service") and `docs/claude-reference.md` ("ref": "12-hour window detail", "Generator detail", "Solver detail"). Grep names; line numbers rot.

Coverage is `{min, max}` per shift id per date. Min is a hard fill target. Max is a hard ceiling for generation and the solver (owner 2026-11-22). Hand edits by the chief may exceed max; the validator keeps the info-tier `coverageAboveMax`.

## Flow

1. **Static defaults.** `src/lib/coverage.js`: `DEFAULT_COVERAGE_MINMAX` (per shift id) -> `DEFAULT_COVERAGE` (every `SHIFTS` entry, fallback `{min:1,max:1}`). A new shift needs an entry here and in `SHIFT_TIMING` (det "Adding a shift").
2. **User overrides.** `coverage` state = `useLocalStorage(physKey('res_coverage'), {})` in `ResidentScheduler.jsx`, edited in `RulesTab` (stepper; entry deleted when equal to default). It is in `LS_BACKUP_KEYS` and `syncBindings`. `normalizeCoverageEntry` accepts a number or `{min,max}` and forces `max >= min`; anything else returns null and falls back to the default.
3. **Per-date resolution: `getCoverageFor(shiftId, coverage, dow, state)`** in `lib/coverage.js`. Order:
   - 12h state (step 4) can zero a normal id (`replace` window) or a 12h id with no active window.
   - Base = `normalizeCoverageEntry(coverage[id]) ?? DEFAULT_COVERAGE[id] ?? {0,0}`. An active 12h id takes `state.covOverride[id]` first, then the chief override, then default (replace) or `{0,0}` (add).
   - `applyTraumaClampAndDow`: TRAUMA-D/TRAUMA-N clamped to max 1; `DOW_COVERAGE_MAX_OVERRIDE` raises max (POD-D/E/N every day to 3, never lowers); `DOW_COVERAGE_OVERRIDE` replaces min+max outright (POD-D/FLEX-D on Wednesday).
   - `state === undefined` means no date context: base numbers only.
4. **12h windows.** `resolveTwelveHourWindows(ayConf)`: explicit `ayData[AY].twelveHourWindows` array wins (`[]` = none), else `implicitConferenceWindows`. `twelveHourStateFor(dateStr, ayConf)` folds the windows active that date into `{replaceAreas, addAreas, covOverride}` and NEVER returns null. Per-window `coverage` (window editor) feeds `covOverride`. The generator memoizes per date with `conf12For` (built in `buildStaticGenContext`, same pattern in `buildSolverPayload`); never prebuild a map.
5. **Weekday existence.** `shiftActiveOnDow(shiftId, dow)` in `lib/shifts.js` (from `SHIFT_DOW`). `getCoverageFor` ignores it by design, so every iterator over `SHIFTS x dates` calls it first (`fillDayPass`, repair, diagnostics, `buildSolverPayload`). `shiftCoverageForDate` in `lib/coverage.js` bundles that guard plus the 12h state for per-date views.
6. **Setup.** `generateSchedule({..., coverage, ayConf, rng, repair, ...})` calls `buildStaticGenContext` once (or takes a shared `ctx` from the best-of caller): eligibility cache, `conf12For`, as-needed map (`getAsNeededShifts` per resident per date, only for residents carrying an `asNeeded` gate), JC and holiday sets.
7. **Three `fillDayPass(ds, includeShift, phase)` sweeps**, each over all dates:
   1. `'min'` with `s.id !== 'TRAUMA-D'`
   2. `'min'` with `s.id === 'TRAUMA-D'` alone (do not collapse; TRAUMA-D is rotation-only)
   3. `'optional'` per `optionalSweepPredicates()` (`lib/optionalPriority.js`; PED Night before PED Swing)

   Per day, each included shift gets `cov = getCoverageFor(...)` and `already` = cells already holding it (kept or manual). `'min'`: slots `already..cov.min-1`, and `report.totalSlots += max(cov.min, already)`. `'optional'`: slots `max(cov.min, already)..cov.max-1`, for under-target residents. Slots are picked by fresh MRV (fewest candidates first, composition-aware). Pool = `candidatePool(shift, ds)`, recomputed per slot (`CANDIDATE_POOL_STAGES`); never overwrites a non-empty cell.
8. **Max as hard.** The `'optional'` loop bound is `cov.max`, there is no overstaff step, and a resident who cannot fit stays under target. `repairPass` and the later step helpers use `maxFor` / `filledCount(...) >= cov.max` as the no-headroom test. Kept manual cells above max stay (`already` >= `cov.max` yields no slots); `computeCoverageByDate` and `validateAll` report them as above max.
9. **As-needed breaks only for minimums.** In `fillDayPass`, when `phase === 'min'` and the strict pool is empty (after the `restFallback` compromise, taken only if `postNightRest` is ranked below `coverageMin`), `candidatePool(shift, ds, true)` admits residents withheld only by an `asNeeded` gate (`getAsNeededShifts`). `'optional'` never does. Rest, hours, streak, vacation and true eligibility stay hard. A min slot nobody can fill lands in `report.unfilled` with a `reason`.
10. **Best-of selection.** `generateScheduleBest` -> `generateScheduleBestSteps` runs 20 seeded `generateSchedule` attempts (`mulberry32(seed)`), scores each with `scoreGenerationResult`, ranks with lexicographic `betterQuality`, then repair/LNS on the winner. App Generate uses `generateScheduleBestWithWorkers`: attempt scoring in up to 4 Web Workers (`src/workers/attemptWorker.js`, `src/lib/attemptPool.js`), same seeds, ties to lower index, silent sequential fallback via `generateScheduleBestAsync`. Each attempt gets `args.coverage` unchanged, so workers resolve coverage identically. Details: ref "Generator detail".
11. **Optimize (CP-SAT).** Generate is built-in only; Optimize goes through `generateViaSolverOrLocal`, which calls `buildSolverPayload({..., coverage, ayConf, optimizeExisting:true})`. The payload's `coverage` is `coverageOut[shiftId][date] = getCoverageFor(shift, coverage, dow, conf12For(ds))`, emitted only where `shiftActiveOnDow` holds and `min > 0 || max > 0`. Steps 2-5 are therefore pre-resolved client-side; the solver never sees raw overrides or windows. As-needed cells ship as `asNeeded` lists. The solver enforces `count <= max` in `solver-service/solver/model/coverage.py` (cap relaxes to the locked count only when locked cells alone exceed max); `solver/validate.py::_check_coverage_max` mirrors it. `pickEngineResult` compares over-max count after blocking warnings. Contract: `solver-service/docs/PAYLOAD_SCHEMA.md`, det "CP-SAT solver service".

## Where to change X

- **Default min/max for a shift**: `DEFAULT_COVERAGE_MINMAX` in `lib/coverage.js`. Update `RULE_NOTES` prose if it hardcodes the number; run `coverage.test.js`.
- **Weekday-specific numbers**: `DOW_COVERAGE_OVERRIDE` (replace) or `DOW_COVERAGE_MAX_OVERRIDE` (raise-only) in `lib/coverage.js`. Solver needs no change; its payload is pre-resolved.
- **Per-shift clamp (like TRAUMA max 1)**: `applyTraumaClampAndDow` in `lib/coverage.js`. Single source shared by `validateAll`, `computeCoverageByDate`, generator.
- **12h behaviour**: `lib/coverage.js` (`implicitConferenceWindows`, `twelveHourStateFor`, `getCoverageFor` 12h branch). Keep the never-null contract.
- **Shift not existing on some weekdays**: `SHIFT_DOW` in `lib/shifts.js`, consumed via `shiftActiveOnDow`. A new iterator over shifts must call it before `getCoverageFor`.
- **Fill order / optional top-up order**: `fillDayPass`, `optionalSweepPredicates` (`lib/optionalPriority.js`).
- **Which rule may break to fill a minimum**: `asNeeded` + `asNeededLabel` on a `DEFAULT_DAY_RULES` gate; old shape to `LEGACY_DAY_RULE_DEFAULTS`; update `RULE_NOTES`. A candidatePool-only eligibility carve-out must also be filtered in `buildSolverPayload`.
- **New hard filter on candidates**: new `CANDIDATE_POOL_STAGES` stage, never an inline `pool.filter`.
- **What the solver is told**: `buildSolverPayload` (`coverageOut`) plus `PAYLOAD_SCHEMA.md`.
