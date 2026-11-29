import { describe, it, expect } from 'vitest';
import { curveFromRecording, areaUnder, lnsWindowStart, pairRuns, signTest, summarize, parseTag } from '../../scripts/lib/benchScore.mjs';

// rows: [t, errors, blocking, rank, rest, quality]
const mk = (variant, seed, tiers, rows, extra = {}) => ({ input: 'S0', variant, machine: 'mac', seed, budget: 100, tiers, rows, lnsStart: 10, ...extra });

describe('areaUnder', () => {
  it('is the hand-computed step area / window', () => {
    const rows = [[0, 0, 0, 0, 0, 100], [50, 0, 0, 0, 0, 60], [100, 0, 0, 0, 0, 60]];
    // 100*50 + 60*50 = 8000 / 100
    expect(areaUnder(rows, 4, { to: 100 })).toBe(80);
    // window [50,100] = 60
    expect(areaUnder(rows, 4, { from: 50, to: 100 })).toBe(60);
    // last value holds past the final row
    expect(areaUnder(rows, 4, { to: 200 })).toBe((100 * 50 + 60 * 150) / 200);
  });
  it('does not reward a late first solution (backfills the first value)', () => {
    const early = [[0, 0, 0, 0, 0, 50], [100, 0, 0, 0, 0, 50]];
    const late = [[0, 0, 0, 0, 0, null], [60, 0, 0, 0, 0, 50], [100, 0, 0, 0, 0, 50]];
    expect(areaUnder(late, 4, { to: 100 })).toBe(areaUnder(early, 4, { to: 100 }));
  });
  it('returns null without data', () => {
    expect(areaUnder([[0, null, null, null, null, null]], 4, { to: 10 })).toBeNull();
  });
});

describe('signTest', () => {
  it('exact two-sided values', () => {
    expect(signTest(6, 0).p).toBeCloseTo(0.03125, 10);
    expect(signTest(3, 3).p).toBe(1);
    expect(signTest(0, 0).p).toBe(1);
    expect(signTest(5, 1).p).toBeCloseTo(0.21875, 10);
  });
});

describe('curveFromRecording', () => {
  const fin = { wall: 100, tiers: [0, 0, 20000, 0, 150] };
  it('falls back to incs when curve is absent', () => {
    const m = { incs: [{ t: 5, stage: 3, objective: 20000 }, { t: 10, stage: 5, objective: 300 }, { t: 40, stage: 6, objective: 150 }], final: fin };
    const rows = curveFromRecording(m);
    expect(rows[0]).toEqual([5, 0, 0, 20000, null, null]);
    expect(rows[1]).toEqual([10, 0, 0, 20000, 0, 300]);
    expect(rows.at(-1)).toEqual([100, 0, 0, 20000, 0, 150]);
  });
  it('prefers the solver curve and appends the final row', () => {
    const m = { incs: [], final: { ...fin, report: { outerLns: { curve: [[30, 0, 0, 20000, 0, 200], [10, 0, 0, 20000, 0, 400]] } } } };
    const rows = curveFromRecording(m);
    expect(rows.map((r) => r[0])).toEqual([10, 30, 100]);
  });
  it('is empty without a result', () => {
    expect(curveFromRecording({ final: null })).toEqual([]);
  });
});

describe('lnsWindowStart', () => {
  it('uses the first stage-6 frame, else incs, else timing', () => {
    expect(lnsWindowStart({ frames: [{ stage: 5, elapsed: 3 }, { stage: 6, elapsed: 29.4, t: 30 }] })).toBe(29.4);
    expect(lnsWindowStart({ frames: [], incs: [{ stage: 6, t: 31 }] })).toBe(31);
    expect(lnsWindowStart({ final: { wall: 100, report: { timing: { lnsSeconds: 70 } } } })).toBe(30);
    expect(lnsWindowStart({})).toBeNull();
  });
});

describe('parseTag', () => {
  it('splits base4 tags and strips trailing M', () => {
    expect(parseTag('base4_S0_r2controlM')).toEqual({ input: 'S0', variant: 'r2control' });
    expect(parseTag('long120M')).toEqual({ input: 'long120', variant: '-' });
  });
});

describe('pairRuns + summarize', () => {
  const flat = (q) => [[0, 0, 0, 0, 0, q], [100, 0, 0, 0, 0, q]];
  const t = [0, 0, 0, 0, 0];
  it('pairs by input, machine and seed', () => {
    const runs = [mk('c', 1, t, flat(10)), mk('c', 2, t, flat(10)), mk('v', 1, t, flat(9)), mk('v', 3, t, flat(9)),
      { ...mk('v', 2, t, flat(9)), machine: 'pp' }, { ...mk('v', 2, t, flat(9)), input: 'S1' }];
    const pairs = pairRuns(runs, { control: 'c' });
    expect(pairs.map((p) => p.seed)).toEqual([1]);
  });
  it('counts wins, ties separately, and sign-tests', () => {
    const runs = [];
    for (let s = 1; s <= 6; s++) { runs.push(mk('c', s, t, flat(10))); runs.push(mk('v', s, t, flat(s <= 5 ? 9 : 10))); }
    const sum = summarize(pairRuns(runs, { control: 'c' }));
    const w = sum.pooled[0].whole;
    expect([w.wins, w.losses, w.ties]).toEqual([5, 0, 1]);
    expect(w.p).toBeCloseTo(0.0625, 10);
    expect(w.medPct).toBeCloseTo(-10, 8);
  });
  it('a worse earlier tier loses even with lower quality area', () => {
    const c = mk('c', 1, [0, 0, 5, 0, 10], flat(10));
    const v = mk('v', 1, [0, 0, 6, 0, 1], flat(1));
    const w = summarize(pairRuns([c, v], { control: 'c' })).pooled[0].whole;
    expect([w.wins, w.losses, w.ties]).toEqual([0, 1, 0]);
  });
  it('LNS window uses the later of the two starts', () => {
    const c = mk('c', 1, t, [[0, 0, 0, 0, 0, 100], [50, 0, 0, 0, 0, 100], [100, 0, 0, 0, 0, 100]], { lnsStart: 20 });
    const v = mk('v', 1, t, [[0, 0, 0, 0, 0, 100], [50, 0, 0, 0, 0, 80], [100, 0, 0, 0, 0, 80]], { lnsStart: 40 });
    const l = summarize(pairRuns([c, v], { control: 'c' })).pooled[0].lns;
    // window [40,100]: v = (100*10 + 80*50)/60, c = 100
    expect(l.medDelta).toBeCloseTo((1000 + 4000) / 60 - 100, 8);
    expect(l.wins).toBe(1);
  });
});
