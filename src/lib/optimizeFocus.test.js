import { describe, it, expect } from 'vitest';
import { OPTIMIZE_FOCUS, normalizeFocus, focusConfig, focusOutcome, BASE_WEIGHTS } from './optimizeFocus.js';

describe('normalizeFocus', () => {
  it('keeps known ids in list order, drops junk and duplicates', () => {
    expect(normalizeFocus(['keep', 'runs', 'x', 'runs'])).toEqual(['runs', 'keep']);
    expect(normalizeFocus(null)).toEqual([]);
  });
  it('every focus has a label and help', () => {
    for (const f of OPTIMIZE_FOCUS) { expect(f.label).toBeTruthy(); expect(f.help).toBeTruthy(); }
  });
});

describe('focusConfig', () => {
  it('nothing ticked gives an empty config', () => expect(focusConfig([])).toEqual({}));
  it('runs raises the variety weights', () => {
    const c = focusConfig(['runs']);
    expect(c.weights.varietyRun.perUnit).toBe(BASE_WEIGHTS.varietyRun.perUnit * 4);
    expect(c.weights.pairStack.perUnit).toBe(100);
    expect(c.weights.workShape.areaChurnCost).toBe(24);
  });
  it('coverage adds coverageMiss to the default neighbourhoods', () => {
    expect(focusConfig(['coverage']).outerLns.neighborhoods).toEqual(['nightCleanup', 'qualityWorst', 'coverageMiss']);
  });
  it('fairness and keep', () => {
    const c = focusConfig(['fairness', 'keep']);
    expect(c.weights.fairness).toEqual({ holiday: 160, night: 120, weekend: 80 });
    expect(c.hintStickiness).toBeGreaterThan(0);
  });
});

describe('focusOutcome', () => {
  const base = { errors: 0, blockingWarnings: 2, belowMin: 1, aboveMax: 0, focusMetrics: { varietyRunExcess: 14, nightSpread: 3 } };
  it('offers when the focused metric improves and the gate holds', () => {
    const o = focusOutcome(base, { ...base, focusMetrics: { varietyRunExcess: 5, nightSpread: 4 } }, ['runs']);
    expect(o.offer).toBe(true);
    expect(o.improved).toEqual([{ key: 'varietyRunExcess', label: 'Same-shift run days', before: 14, after: 5 }]);
  });
  it('refuses when coverage got worse', () => {
    expect(focusOutcome(base, { ...base, belowMin: 2, focusMetrics: { varietyRunExcess: 5 } }, ['runs']).offer).toBe(false);
  });
  it('keep alone never offers on its own', () => {
    expect(focusOutcome(base, base, ['keep']).offer).toBe(false);
  });
});
