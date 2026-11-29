// Round 3 G2 "night stints first": helper unit tests + generateSchedule integration (flag off = old path).
import { describe, it, expect } from 'vitest';
import { generateSchedule, generateScheduleBest, validateAll, NIGHT_RULES, NIGHT_STINTS_ENABLED } from '../ResidentScheduler.jsx';
import { nightStintsModeFor, nightShares, orderForNights, planStints, stintStartOrder } from './nightStints.js';
import { nightRunsOf } from './scheduleQuality.js';
import { getBlockDates } from './dates.js';
import { isNightShiftId } from './shifts.js';
import { mulberry32 } from './rng.js';
import { makeFixture } from './__fixtures__/syntheticRoster.js';

describe('nightStints helpers', () => {
  it('planStints: nothing below 3, one run up to 6, balanced 3-4 pieces above, never above 6 total by default', () => {
    expect(planStints(0)).toEqual([]);
    expect(planStints(2)).toEqual([]);
    expect(planStints(3)).toEqual([3]);
    expect(planStints(5)).toEqual([5]);
    expect(planStints(6)).toEqual([6]);
    expect(planStints(7, { nightCap: 12 })).toEqual([4, 3]);
    expect(planStints(8, { nightCap: 12 })).toEqual([4, 4]);
    expect(planStints(9, { nightCap: 12 })).toEqual([3, 3, 3]);
    expect(planStints(12, { nightCap: 12 })).toEqual([4, 4, 4]);
    expect(planStints(99).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(6);
    for (let n = 0; n <= 12; n++) for (const len of planStints(n, { nightCap: 12 })) expect(len).toBeLessThanOrEqual(6);
  });

  it('nightShares: proportional to weight, minus existing nights, capped at the night goal', () => {
    const m = nightShares([{ id: 'a', weight: 20 }, { id: 'b', weight: 10 }], 12, { b: 1 }, { claim: 1 });
    expect(m.get('a')).toBe(6); // fair 8, capped to 6
    expect(m.get('b')).toBe(3); // fair 4 minus 1 existing
    expect(nightShares([{ id: 'a', weight: 0 }], 10, {}, { claim: 1 }).get('a')).toBe(0);
    expect(nightShares([{ id: 'a', weight: 5 }], 100, {}, { claim: 1 }).get('a')).toBe(6);
  });

  it('orderForNights: deficit desc, scarcity asc, rng ties; exactly one draw per entry', () => {
    let draws = 0;
    const rng = () => { draws++; return 0.5; };
    const out = orderForNights([
      { id: 'x', deficit: 3, scarcity: 20 }, { id: 'y', deficit: 5, scarcity: 20 },
      { id: 'z', deficit: 3, scarcity: 4 }, { id: 'w', deficit: 5, scarcity: 9 },
    ], rng);
    expect(out).toEqual(['w', 'y', 'z', 'x']);
    expect(draws).toBe(4);
    const e = [{ id: 'p', deficit: 1, scarcity: 1 }, { id: 'q', deficit: 1, scarcity: 1 }];
    expect(orderForNights(e, mulberry32(3))).toEqual(orderForNights(e, mulberry32(3)));
  });

  it('stintStartOrder: fully-open windows first, then more open slots, then earliest', () => {
    const o = stintStartOrder([0, 2, 2, 2, 0, 1, 1, 1], 3);
    expect(o[0]).toBe(1);
    expect(o[1]).toBe(5);
    expect(o.length).toBe(6);
    expect(stintStartOrder([0, 0, 0, 0], 3)).toEqual([]);
  });
});

function runGen(variant, seed, extra = {}, mutate) {
  const fixture = makeFixture(variant);
  if (mutate) mutate(fixture);
  const res = generateSchedule({ ...fixture, rng: mulberry32(seed), ...extra });
  return { fixture, ...res };
}
function issuesOf(fixture, schedule) {
  return validateAll(fixture.allResidents, schedule, fixture.block, fixture.eligOverrides, fixture.appSettings, fixture.dayRules, fixture.coverage, fixture.blocksHistory, fixture.ayConf);
}
const hardKinds = issues => new Set(issues.filter(i => i.level === 'error').map(i => i.rule || i.message));

describe('generateSchedule nightStints', () => {
  it('ships OFF', () => { expect(NIGHT_STINTS_ENABLED).toBe(false); });

  it('flag false is identical to no flag', () => {
    const a = runGen('standard', 42);
    const b = runGen('standard', 42, { nightStints: false });
    expect(b.schedule).toEqual(a.schedule);
    expect(b.report.unfilled).toEqual(a.report.unfilled);
  });

  for (const variant of ['standard', 'understaffed']) {
    for (const seed of [42, 7, 1234]) {
      it(`${variant} seed ${seed}: no new hard error kinds, run cap, trauma cap, deterministic`, () => {
        const off = runGen(variant, seed);
        const on = runGen(variant, seed, { nightStints: true });
        const on2 = runGen(variant, seed, { nightStints: true });
        expect(on2.schedule).toEqual(on.schedule);
        const offKinds = hardKinds(issuesOf(off.fixture, off.schedule));
        const onIssues = issuesOf(on.fixture, on.schedule);
        for (const k of hardKinds(onIssues)) expect(offKinds.has(k), `new hard error kind: ${k}`).toBe(true);
        const dates = getBlockDates(on.fixture.block.startDate, on.fixture.block.endDate);
        for (const r of on.fixture.allResidents) {
          const rs = on.schedule[r.id] || {};
          for (const run of nightRunsOf(rs, dates, isNightShiftId)) {
            expect(run.len).toBeLessThanOrEqual(NIGHT_RULES.maxRun);
            let tr = 0;
            for (let i = run.start; i <= run.end; i++) if (rs[dates[i]] === 'TRAUMA-N') tr++;
            expect(tr).toBeLessThanOrEqual(2);
          }
        }
      });
    }
  }

  it('does not overwrite pre-filled / kept cells; flag actually changes the draft', () => {
    const f0 = makeFixture('standard');
    const dates0 = getBlockDates(f0.block.startDate, f0.block.endDate);
    let kept;
    const seedCells = fixture => {
      kept = {};
      fixture.allResidents.slice(0, 8).forEach((r, i) => {
        const cells = { [dates0[2 + i]]: 'POD-D', [dates0[3 + i]]: 'POD-D' };
        fixture.block.schedule = { ...(fixture.block.schedule || {}), [r.id]: { ...(fixture.block.schedule?.[r.id] || {}), ...cells } };
        kept[r.id] = cells;
      });
    };
    const on = runGen('standard', 42, { nightStints: true }, seedCells);
    for (const [rid, cells] of Object.entries(kept)) for (const [ds, sid] of Object.entries(cells)) expect(on.schedule[rid][ds]).toBe(sid);
    const off = runGen('standard', 42, {}, seedCells);
    expect(JSON.stringify(on.schedule)).not.toBe(JSON.stringify(off.schedule));
  });
});

describe("nightStints 'mix' mode", () => {
  it('parity rule: even attempts off (attempt 0 = old behaviour), odd on; other settings pass through', () => {
    expect([0, 1, 2, 3, 4, 5].map(i => nightStintsModeFor('mix', i))).toEqual([false, true, false, true, false, true]);
    expect(nightStintsModeFor(true, 2)).toBe(true);
    expect(nightStintsModeFor(false, 3)).toBe(false);
    expect(nightStintsModeFor(undefined, 3)).toBe(undefined);
  });

  it('generateSchedule given the raw string mix behaves as OFF (callers resolve it)', () => {
    const a = runGen('standard', 42);
    const b = runGen('standard', 42, { nightStints: 'mix' });
    expect(b.schedule).toEqual(a.schedule);
  });

  it('best-of with mix: replay from report.replay (seed + recorded mode) reproduces the winner; mode matches parity', () => {
    const fixture = makeFixture('standard');
    const baseSeed = 777;
    const res = generateScheduleBest({ ...fixture, nightStints: 'mix' }, { attempts: 6, baseSeed, repair: false });
    const rp = res.report.replay;
    expect(typeof rp.nightStints).toBe('boolean');
    const idx = [0, 1, 2, 3, 4, 5].find(i => ((baseSeed + i * 0x9E3779B9) >>> 0) === rp.seed);
    expect(rp.nightStints).toBe(idx % 2 === 1);
    const again = generateSchedule({ ...fixture, nightStints: rp.nightStints, rng: mulberry32(rp.seed), repair: rp.repair });
    expect(again.schedule).toEqual(res.schedule);
  });

  it('flag absent: no nightStints key in replay', () => {
    const res = generateScheduleBest(makeFixture('standard'), { attempts: 2, baseSeed: 5, repair: false });
    expect('nightStints' in res.report.replay).toBe(false);
  });
});
