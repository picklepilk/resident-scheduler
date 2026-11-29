/** @vitest-environment jsdom */
// Round 3 G2 measurement gate for "night stints first" (generateSchedule nightStints flag). HEAVY: skipped
// unless NIGHT_STINTS_MEASURE=1; run it ALONE:  NIGHT_STINTS_MEASURE=1 npx vitest run src/lib/generator.nightStints.test.js
// For each baseline variant x 3 base seeds it runs generateScheduleBestAsync with the baseline suite's
// options, flag off then on, and prints a comparison table. It asserts nothing about "better": the numbers
// are the deliverable (the flag stays OFF until the owner decides). Env knobs:
//   NIGHT_STINTS_VARIANTS=standard,realScale  (default: all six)   NIGHT_STINTS_OPTS='{"minShare":4}' (stint opts object)
import { describe, it } from 'vitest';
import {
  generateScheduleBest, generateScheduleBestAsync, validateAll, offServiceWindowTargetDelta,
  scoreGenerationResult, normalizeRulePriority, buildQualityInput,
} from '../ResidentScheduler.jsx';
import { getBlockDates } from './dates.js';
import { computeQualityMetrics, betterQuality, nightRunsOf } from './scheduleQuality.js';
import { isNightShiftId } from './shifts.js';
import { makeFixture } from './__fixtures__/syntheticRoster.js';
import { makeRealScaleFixture } from './__fixtures__/realScale.js';
import { BASELINE_LNS_ITERS } from './baselineSuite.js';
import chiefFixture from './__fixtures__/chiefBenchmark.json';

const MEASURE = process.env.NIGHT_STINTS_MEASURE === '1';
const SEEDS = [42, 7, 1234];
const VARIANTS = (process.env.NIGHT_STINTS_VARIANTS || 'standard,understaffed,vacationHeavy,conferenceBlock,feasible,realScale').split(',');
const STINT_ARG = process.env.NIGHT_STINTS_OPTS ? JSON.parse(process.env.NIGHT_STINTS_OPTS) : true;
const tick = () => new Promise(resolve => setImmediate(resolve));

function stats(fixture, result) {
  const { schedule, report } = result;
  const dates = getBlockDates(fixture.block.startDate, fixture.block.endDate);
  const rulePriority = normalizeRulePriority(fixture.appSettings?.rulePriority);
  const score = scoreGenerationResult(result, fixture, rulePriority);
  const issues = validateAll(fixture.allResidents, schedule, fixture.block, fixture.eligOverrides, fixture.appSettings, fixture.dayRules, fixture.coverage, fixture.blocksHistory, fixture.ayConf);
  const qInput = buildQualityInput({ schedule, report, allResidents: fixture.allResidents, block: fixture.block, appSettings: fixture.appSettings, eligOverrides: fixture.eligOverrides, ayConf: fixture.ayConf });
  const metrics = computeQualityMetrics({ ...qInput, dates, coverage: fixture.coverage, seniorGapCount: 0, restCompromiseCount: issues.filter(i => i.rule === 'postNightRest').length, asNeededCount: 0 });
  let isolated = 0, pairs = 0, runs = 0;
  for (const r of fixture.allResidents) {
    for (const run of nightRunsOf(schedule[r.id] || {}, dates, isNightShiftId)) {
      runs++;
      if (run.len === 1) isolated++;
      if (run.len === 2) pairs++;
    }
  }
  return {
    score,
    errors: score.errorCount,
    blocking: score.blockingWarnCount,
    unfilled: report.unfilled.length,
    underTarget: issues.filter(i => i.rule === 'underTarget').length,
    isolated, pairs, runs,
    nightShape: metrics.nightShapePenalty,
    q: score.qualityVector,
  };
}

const f1 = n => (Math.round(n * 10) / 10).toString();
function row(label, a) {
  return `${label.padEnd(16)} err ${String(a.errors).padStart(3)} blk ${String(a.blocking).padStart(3)} unf ${String(a.unfilled).padStart(3)} und ${String(a.underTarget).padStart(3)} iso ${String(a.isolated).padStart(3)} two ${String(a.pairs).padStart(3)} runs ${String(a.runs).padStart(3)} shape ${f1(a.nightShape).padStart(6)} q[${a.q.map(f1).join(', ')}]`;
}

describe.skipIf(!MEASURE)('night stints measurement (not a pass/fail gate)', () => {
  for (const variant of VARIANTS) {
    it(`${variant}: flag off vs on`, async () => {
      const lines = [`\n=== ${variant} (stints arg: ${JSON.stringify(STINT_ARG)}) ===`];
      const agg = { betterOn: 0, betterOff: 0, tie: 0, worseErr: 0, worseBlk: 0, worseUnf: 0, worseUnder: 0, shapeBetter: 0 };
      for (const baseSeed of SEEDS) {
        const mk = () => (variant === 'realScale' ? makeRealScaleFixture() : makeFixture(variant));
        const fixture = mk();
        const opts = { attempts: 20, baseSeed, lnsIters: BASELINE_LNS_ITERS };
        const off = await generateScheduleBestAsync({ ...fixture }, opts); await tick();
        const on = await generateScheduleBestAsync({ ...fixture, nightStints: STINT_ARG }, opts); await tick();
        const so = stats(fixture, off), sn = stats(fixture, on);
        lines.push(`seed ${baseSeed}`, '  ' + row('off', so), '  ' + row('on', sn));
        const onBetter = betterQuality(sn.score, so.score), offBetter = betterQuality(so.score, sn.score);
        lines.push(`  betterQuality(on,off)=${onBetter} betterQuality(off,on)=${offBetter}`);
        if (onBetter) agg.betterOn++; else if (offBetter) agg.betterOff++; else agg.tie++;
        if (sn.errors > so.errors) agg.worseErr++;
        if (sn.blocking > so.blocking) agg.worseBlk++;
        if (sn.unfilled > so.unfilled) agg.worseUnf++;
        if (sn.underTarget > so.underTarget) agg.worseUnder++;
        if (sn.nightShape < so.nightShape) agg.shapeBetter++;
      }
      lines.push(`summary ${JSON.stringify(agg)}`);
      // eslint-disable-next-line no-console
      console.log(lines.join('\n'));
    }, 1800000);
  }

  it('chief benchmark fixture: isolated nights, flag off vs on', async () => {
    const em = chiefFixture.emRoster.map(r => ({
      ...r, blockType: chiefFixture.emBlockAssignments?.[r.id]?.blockType ?? 'EM', isChief: !!(chiefFixture.emBlockAssignments?.[r.id]?.isChief),
      targetDelta: chiefFixture.emBlockAssignments?.[r.id]?.targetDelta, targetNote: chiefFixture.emBlockAssignments?.[r.id]?.targetNote,
      targetIsBuyDown: !!(chiefFixture.emBlockAssignments?.[r.id]?.targetIsBuyDown),
    }));
    const off = (chiefFixture.offServiceResidents || []).map(r => {
      const d = offServiceWindowTargetDelta(r, chiefFixture.block, []);
      return d == null ? r : { ...r, targetDelta: (Number(r.targetDelta) || 0) + d };
    });
    const allResidents = [...em, ...off];
    const fixture = { allResidents, block: { ...chiefFixture.block, schedule: {} }, coverage: {}, eligOverrides: {}, appSettings: {}, dayRules: {}, blocksHistory: [], ayConf: {} };
    const lines = ['\n=== chief benchmark (chief isolated 15, guard ceiling 28) ==='];
    const rOff = generateScheduleBest({ ...fixture }, { baseSeed: 20260827 }); await tick();
    const rOn = generateScheduleBest({ ...fixture, nightStints: STINT_ARG }, { baseSeed: 20260827 });
    lines.push('  ' + row('off', stats(fixture, rOff)), '  ' + row('on', stats(fixture, rOn)));
    // eslint-disable-next-line no-console
    console.log(lines.join('\n'));
  }, 600000);
});

it('measurement file collected (set NIGHT_STINTS_MEASURE=1 to run it)', () => {});
