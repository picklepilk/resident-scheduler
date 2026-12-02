import { describe, it, expect } from 'vitest';
import { formatQualityValue, diffSchedules, compareQuality, isStrictImprovement, noImprovementMessage, pickFewestChanges, optimizeBudgetOptions, budgetSeconds, lockedCellsForOptimize, crossoverPayload, changesGridModel, shouldAutoOptimize, AUTO_OPTIMIZE_BUDGET_MINUTES, autoOptimizeSkipToast, AUTO_OPTIMIZE_NO_MACHINE_TOAST } from './optimizeFlow.js';

const S = (e, w, lo, hi, q = []) => ({ errors: e, blockingWarnings: w, belowMin: lo, aboveMax: hi, quality: q });

describe('diffSchedules', () => {
  it('classifies added/removed/changed/kept', () => {
    const before = { r1: { '2026-07-01': 'POD-D', '2026-07-02': 'POD-D' }, r2: { '2026-07-01': 'FLEX-D' } };
    const after = { r1: { '2026-07-01': 'POD-D', '2026-07-02': 'POD-N' }, r2: {}, r3: { '2026-07-03': 'PED-D' } };
    const d = diffSchedules(before, after);
    expect(d.total).toBe(3);
    expect(d.kept).toBe(1);
    expect(d.changed).toEqual([{ residentId: 'r1', date: '2026-07-02', from: 'POD-D', to: 'POD-N' }]);
    expect(d.removed).toEqual([{ residentId: 'r2', date: '2026-07-01', shiftId: 'FLEX-D' }]);
    expect(d.added).toEqual([{ residentId: 'r3', date: '2026-07-03', shiftId: 'PED-D' }]);
  });
  it('ignores empty cells and bad input', () => {
    expect(diffSchedules(null, undefined)).toEqual({ added: [], removed: [], changed: [], kept: 0, total: 0 });
    const d = diffSchedules({ a: { x: '', y: null } }, { a: { x: 'S' } });
    expect(d.total).toBe(0);
    expect(d.added).toHaveLength(1);
  });
  it('identical schedules keep all', () => {
    const s = { a: { '2026-07-01': 'X', '2026-07-02': 'Y' } };
    const d = diffSchedules(s, JSON.parse(JSON.stringify(s)));
    expect(d.kept).toBe(2);
    expect(d.total).toBe(2);
    expect(d.added.length + d.removed.length + d.changed.length).toBe(0);
  });
});

describe('compareQuality', () => {
  it('builds rows with better flags and labels', () => {
    const rows = compareQuality(S(3, 1, 4, 0, [5, 2, 7, 10]), S(1, 1, 2, 3, [5, 3, 7, 9]));
    expect(rows.map(r => r.label)).toEqual(['Errors', 'Blocking warnings', 'Coverage below min', 'Coverage above max',
      'Coverage misses', 'Senior gaps', 'Rest compromises', 'Fairness + shape']);
    expect(rows.map(r => r.better)).toEqual([true, null, true, false, null, false, null, true]);
    expect(rows[0]).toMatchObject({ key: 'errors', before: 3, after: 1 });
  });
  it('tolerates missing data and extra quality entries', () => {
    const rows = compareQuality({}, { quality: [0, 0, 0, 0, 1] });
    expect(rows).toHaveLength(9);
    expect(rows[8].label).toBe('Quality 5');
    expect(rows[8].better).toBe(false);
    expect(compareQuality(null, null)).toHaveLength(4);
  });
});

describe('isStrictImprovement', () => {
  it('requires strict win', () => {
    expect(isStrictImprovement(S(1, 0, 0, 0), S(1, 0, 0, 0))).toBe(false);
    expect(isStrictImprovement(S(1, 0, 0, 0, [1]), S(1, 0, 0, 0, [0]))).toBe(true);
  });
  it('is lexicographic, not a sum', () => {
    expect(isStrictImprovement(S(1, 0, 0, 0, [0]), S(2, 0, 0, 0, [0]))).toBe(false);
    expect(isStrictImprovement(S(2, 0, 0, 0, [0]), S(1, 9, 9, 9, [99]))).toBe(true);
  });
  it('merges belowMin+aboveMax', () => {
    expect(isStrictImprovement(S(0, 0, 3, 0), S(0, 0, 1, 1))).toBe(true);
    expect(isStrictImprovement(S(0, 0, 3, 0), S(0, 0, 0, 3))).toBe(false);
  });
  it('pads short vectors', () => {
    expect(isStrictImprovement(S(0, 0, 0, 0, [1]), S(0, 0, 0, 0))).toBe(true);
  });
});

describe('pickFewestChanges', () => {
  const cur = { a: { '2026-07-01': 'X', '2026-07-02': 'X' } };
  it('breaks quality ties by fewest changed cells', () => {
    const c1 = { schedule: { a: { '2026-07-01': 'Y', '2026-07-02': 'Y' } }, summary: S(0, 0, 0, 0, [1]) };
    const c2 = { schedule: { a: { '2026-07-01': 'Y', '2026-07-02': 'X' } }, summary: S(0, 0, 0, 0, [1]) };
    expect(pickFewestChanges([c1, c2], cur)).toBe(c2);
  });
  it('prefers better quality over fewer changes', () => {
    const same = { schedule: cur, summary: S(1, 0, 0, 0) };
    const better = { schedule: { a: {} }, summary: S(0, 0, 0, 0) };
    expect(pickFewestChanges([same, better], cur)).toBe(better);
  });
  it('handles empty', () => {
    expect(pickFewestChanges([], cur)).toBeNull();
    expect(pickFewestChanges(null, cur)).toBeNull();
  });
});

describe('budget', () => {
  it('options', () => {
    expect(optimizeBudgetOptions().map(o => o.value)).toEqual(['auto', 5, 10, 15, 30]);
    expect(optimizeBudgetOptions()[0].label).toBe('Auto');
    expect(optimizeBudgetOptions()[1].label).toBe('5 minutes');
  });
  it('budgetSeconds', () => {
    expect(budgetSeconds('auto', 120)).toBe(120);
    expect(budgetSeconds('auto')).toBe(300);
    expect(budgetSeconds('auto', 0)).toBe(300);
    expect(budgetSeconds(10, 120)).toBe(600);
    expect(budgetSeconds('15')).toBe(900);
  });
});

describe('lockedCellsForOptimize', () => {
  it('returns only truthy locks with a shift in schedule', () => {
    const block = {
      schedule: { r1: { '2026-07-01': 'POD-D', '2026-07-02': 'POD-N' }, r2: { '2026-07-01': 'FLEX-D' } },
      lockedCells: { r1: { '2026-07-01': true, '2026-07-02': false, '2026-07-05': true }, r2: { '2026-07-01': true }, r9: null },
    };
    expect(lockedCellsForOptimize(block)).toEqual([
      { residentId: 'r1', date: '2026-07-01', shiftId: 'POD-D' },
      { residentId: 'r2', date: '2026-07-01', shiftId: 'FLEX-D' },
    ]);
  });
  it('handles missing', () => {
    expect(lockedCellsForOptimize({})).toEqual([]);
    expect(lockedCellsForOptimize(null)).toEqual([]);
  });
});

describe('formatQualityValue', () => {
  it('keeps integers, rounds floats to 1 decimal', () => {
    expect(formatQualityValue(7)).toBe('7');
    expect(formatQualityValue(1576.7114289939698)).toBe('1576.7');
    expect(formatQualityValue(2.04)).toBe('2');
    expect(formatQualityValue(NaN)).toBe('0');
  });
});

describe('crossoverPayload', () => {
  const sched = (...cells) => { const o = {}; for (const [r, d, s] of cells) (o[r] = o[r] || {})[d] = s; return o; };
  const cand = (machine, q, optimized, ok = true) => ({ machine, ok, summary: S(0, 0, 0, 0, [q]), optimized });
  const A = sched(['r1', '2026-07-01', 'POD-D'], ['r2', '2026-07-01', 'FLEX-D']);
  const B = sched(['r1', '2026-07-01', 'POD-N'], ['r2', '2026-07-01', 'FLEX-D']);
  const C = sched(['r1', '2026-07-01', 'POD-D'], ['r2', '2026-07-01', 'PED-D']);
  const D = sched(['r1', '2026-07-02', 'POD-D']);
  const E = sched(['r1', '2026-07-03', 'POD-D']);

  it('winner is hint, losers are solutions in hint shape, best first', () => {
    const w = cand('w', 1, A), l1 = cand('l1', 5, B), l2 = cand('l2', 3, C);
    const out = crossoverPayload([l1, w, l2], w);
    expect(out.hint).toEqual([{ residentId: 'r1', date: '2026-07-01', shiftId: 'POD-D' }, { residentId: 'r2', date: '2026-07-01', shiftId: 'FLEX-D' }]);
    const sols = out.config.outerLns.crossover.solutions;
    expect(sols).toHaveLength(2);
    expect(sols[0].find(c => c.residentId === 'r2').shiftId).toBe('PED-D'); // l2 (q3) before l1 (q5)
    expect(sols[1].find(c => c.residentId === 'r1').shiftId).toBe('POD-N');
  });
  it('excludes winner, identical-to-winner and duplicate losers', () => {
    const w = cand('w', 1, A);
    const same = cand('same', 2, JSON.parse(JSON.stringify(A)));
    const b1 = cand('b1', 3, B), b2 = cand('b2', 4, JSON.parse(JSON.stringify(B)));
    const out = crossoverPayload([w, same, b1, b2], w);
    expect(out.config.outerLns.crossover.solutions).toHaveLength(1);
  });
  it('caps at 3', () => {
    const w = cand('w', 1, A);
    const ls = [B, C, D, E].map((s, i) => cand('l' + i, 2 + i, s));
    expect(crossoverPayload([w, ...ls], w).config.outerLns.crossover.solutions).toHaveLength(3);
  });
  it('ignores failed and malformed candidates without throwing', () => {
    const w = cand('w', 1, A);
    const bad = [null, undefined, 5, { machine: 'x', ok: false }, { machine: 'y', ok: true, summary: S(0, 0, 0, 0, [2]), optimized: 'junk' },
      { machine: 'z', ok: true, summary: S(0, 0, 0, 0, [2]), optimized: { r1: null, r2: 7 } }, cand('f', 2, B, false)];
    expect(crossoverPayload([w, ...bad], w)).toBeNull();
    expect(crossoverPayload(null, w)).toBeNull();
    expect(crossoverPayload([w], null)).toBeNull();
    expect(crossoverPayload('x', {})).toBeNull();
  });
  it('null when nothing usable', () => {
    const w = cand('w', 1, A);
    expect(crossoverPayload([w], w)).toBeNull();
    expect(crossoverPayload([w, cand('s', 2, A)], w)).toBeNull();
  });
  it('does not mutate inputs and sets no neighborhoods', () => {
    const w = cand('w', 1, A), l = cand('l', 2, B);
    const cs = [w, l], snap = JSON.stringify(cs);
    const out = crossoverPayload(cs, w);
    expect(JSON.stringify(cs)).toBe(snap);
    expect(Object.keys(out.config)).toEqual(['outerLns']);
    expect(Object.keys(out.config.outerLns)).toEqual(['crossover']);
    out.hint.push({}); out.config.outerLns.crossover.solutions[0].push({});
    expect(JSON.stringify(cs)).toBe(snap);
  });
  it('getSchedule option', () => {
    const w = { machine: 'w', ok: true, summary: S(0, 0, 0, 0, [1]), s: A }, l = { machine: 'l', ok: true, summary: S(0, 0, 0, 0, [2]), s: B };
    expect(crossoverPayload([w, l], w, { getSchedule: c => c.s }).config.outerLns.crossover.solutions).toHaveLength(1);
  });
});

describe('changesGridModel', () => {
  const diff = {
    removed: [{ residentId: 'b', date: '2026-07-03', shiftId: 'POD-D' }],
    added: [{ residentId: 'a', date: '2026-07-01', shiftId: 'PED-D' }],
    changed: [{ residentId: 'a', date: '2026-07-03', from: 'POD-D', to: 'POD-N' }],
  };
  it('builds cells, sorted dates, count', () => {
    const m = changesGridModel(diff);
    expect(m.changeCount).toBe(3);
    expect(m.dates).toEqual(['2026-07-01', '2026-07-03']);
    expect(m.cells.b['2026-07-03']).toEqual({ from: 'POD-D', to: null });
    expect(m.cells.a['2026-07-01']).toEqual({ from: null, to: 'PED-D' });
    expect(m.cells.a['2026-07-03']).toEqual({ from: 'POD-D', to: 'POD-N' });
  });
  it('orders by residentOrder, rest by name', () => {
    expect(changesGridModel(diff, { residentOrder: ['b', 'a'] }).residentIds).toEqual(['b', 'a']);
    expect(changesGridModel(diff, { residentOrder: ['zz', 'b'] }).residentIds).toEqual(['b', 'a']);
    const names = { a: 'Resident Z', b: 'Resident A' };
    expect(changesGridModel(diff, { residentName: id => names[id] }).residentIds).toEqual(['b', 'a']);
  });
  it('guards missing / malformed input', () => {
    for (const bad of [null, undefined, {}, { added: 'x', removed: [null, 3, {}], changed: {} }]) {
      expect(changesGridModel(bad)).toEqual({ residentIds: [], dates: [], cells: {}, changeCount: 0 });
    }
  });
});

describe('shouldAutoOptimize', () => {
  const base = { trigger: 'generate', appSettings: {}, target: 'cloud', result: { schedule: { r1: { '2026-07-01': 'POD-D' } } }, inProgress: false };
  it('runs for Generate and Clear & Regenerate', () => {
    expect(shouldAutoOptimize(base)).toEqual({ run: true, reason: null });
    expect(shouldAutoOptimize({ ...base, trigger: 'clearRegenerate' }).run).toBe(true);
    expect(shouldAutoOptimize({ ...base, target: 'pool:Mac' }).run).toBe(true);
  });
  it('never runs for other triggers', () => {
    for (const trigger of ['regenerateRange', 'regenerateUnlocked', 'fixViolations', 'clearViolators', 'playground', undefined])
      expect(shouldAutoOptimize({ ...base, trigger })).toEqual({ run: false, reason: 'trigger' });
  });
  it('skips when service off, builtin target, run in progress, or empty/missing result', () => {
    expect(shouldAutoOptimize({ ...base, appSettings: { useSolverService: false } }).reason).toBe('service-off');
    expect(shouldAutoOptimize({ ...base, target: 'builtin' }).reason).toBe('builtin');
    expect(shouldAutoOptimize({ ...base, inProgress: true }).reason).toBe('in-progress');
    expect(shouldAutoOptimize({ ...base, result: null }).reason).toBe('no-result');
    expect(shouldAutoOptimize({ ...base, result: { schedule: {} } }).reason).toBe('no-result');
    expect(shouldAutoOptimize({ ...base, result: { schedule: { r1: { d: '' } } } }).reason).toBe('no-result');
  });
  it('budget is 10 minutes', () => {
    expect(AUTO_OPTIMIZE_BUDGET_MINUTES).toBe(10);
    expect(budgetSeconds(AUTO_OPTIMIZE_BUDGET_MINUTES, 300)).toBe(600);
  });
});

describe('autoOptimizeSkipToast', () => {
  it('names the real reason', () => {
    expect(autoOptimizeSkipToast('Every optimizer machine is offline or busy.')).toBe('Optimize skipped: every optimizer machine is offline or busy.');
  });
  it('falls back to the generic line', () => {
    expect(autoOptimizeSkipToast('')).toBe(AUTO_OPTIMIZE_NO_MACHINE_TOAST);
    expect(autoOptimizeSkipToast(undefined)).toBe(AUTO_OPTIMIZE_NO_MACHINE_TOAST);
  });
});

describe('noImprovementMessage', () => {
  const base = { errors: 2, blockingWarnings: 0, belowMin: 40, aboveMax: 0, quality: [41, 0, 0, 2169.6] };
  it('names the first measure where the result is worse (coverage outranks quality)', () => {
    const opt = { ...base, belowMin: 64, quality: [88, 0, 1, 1406] };
    expect(noImprovementMessage(base, opt)).toBe("Not applied: the optimizer's best schedule has more coverage slots below min or above max (64 vs 40 now). Your schedule is unchanged.");
  });
  it('names a quality slot by its label and rounds decimals', () => {
    const opt = { ...base, quality: [41, 0, 0, 2200.04] };
    expect(noImprovementMessage(base, opt)).toMatch(/more fairness \+ shape \(2200 vs 2169\.6 now\)/);
  });
  it('says the scores tie when nothing differs', () => {
    expect(noImprovementMessage(base, { ...base })).toMatch(/^No improvement found: .*scores the same/);
  });
});
