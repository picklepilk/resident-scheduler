import { describe, it, expect } from 'vitest';
import { describeOptimizeNow, optimizeTabTitle, formatTimeLeft, NEIGHBORHOOD_LABELS } from './optimizeProgress.js';

describe('describeOptimizeNow', () => {
  it('uses stageName when present', () => {
    const r = describeOptimizeNow({ stage: 1, stages: 6, stageName: 'quality', elapsed: 100, budget: 300 }, { status: 'running' });
    expect(r).toMatchObject({ stepIndex: 4, stepCount: 6, stepLabel: 'Fairness & variety', timeLeftSeconds: 200 });
    expect(r.sentence).toBe('Evening out shifts, nights and same-shift runs');
  });
  it('falls back to the positional stage on old hosts', () => {
    const r = describeOptimizeNow({ stage: 1, stages: 6, elapsed: 5, budget: 60 }, { status: 'running' });
    expect(r).toMatchObject({ stepIndex: 0, stepLabel: 'Hard rules', sentence: 'Making sure no hard rule is broken', timeLeftSeconds: 55 });
    expect(describeOptimizeNow({ stage: 3, stages: 5 }, {}).sentence).toBe('Filling every shift to its minimum');
    expect(describeOptimizeNow({ stage: 3, stages: 5 }, {}).stepCount).toBe(5);
  });
  it('describes polishing with neighbourhood, pass and improvements', () => {
    const r = describeOptimizeNow({ stage: 6, stages: 6, stageName: 'outerLns', lns: { neighborhood: 'nightCleanup', iteration: 12, accepted: 3 } }, { status: 'running' });
    expect(r.sentence).toBe('Polishing: breaking up night runs (pass 12, 3 improvements kept)');
    expect(describeOptimizeNow({ stage: 6, stages: 6, lns: { neighborhood: 'x', iteration: 1, accepted: 1 } }, {}).sentence)
      .toBe('Polishing: re-solving small pieces of the schedule (pass 1, 1 improvement kept)');
    expect(describeOptimizeNow({ stage: 6, stages: 6 }, {}).sentence).toBe('Polishing: re-solving small pieces of the schedule');
  });
  it('labels every neighbourhood', () => {
    expect(Object.keys(NEIGHBORHOOD_LABELS)).toHaveLength(9);
  });
  it('handles missing progress, queued, done, weighted', () => {
    expect(describeOptimizeNow(null, { status: 'running' })).toMatchObject({ stepIndex: -1, timeLeftSeconds: null, sentence: 'Starting up' });
    expect(describeOptimizeNow(null, { status: 'queued' }).sentence).toBe('Waiting for the machine to start');
    expect(describeOptimizeNow({ stages: 6, stage: 6 }, { status: 'done' })).toMatchObject({ stepIndex: 5, timeLeftSeconds: 0, sentence: 'Finished' });
    expect(describeOptimizeNow({ stage: 1, stages: 1, stageName: 'weighted' }, {})).toMatchObject({ stepCount: 1, stepIndex: 0 });
  });
  it('clamps time left at zero', () => {
    expect(describeOptimizeNow({ stage: 2, stages: 6, elapsed: 400, budget: 300 }, {}).timeLeftSeconds).toBe(0);
  });
});

describe('titles and time', () => {
  it('formats the tab title', () => {
    expect(optimizeTabTitle('Resident Scheduler', 'running', 2, 6)).toBe('(Optimizing 3/6) Resident Scheduler');
    expect(optimizeTabTitle('Resident Scheduler', 'running', -1, 6)).toBe('(Optimizing) Resident Scheduler');
    expect(optimizeTabTitle('Resident Scheduler', 'done')).toBe('(Optimize done) Resident Scheduler');
    expect(optimizeTabTitle('Resident Scheduler', null)).toBe('Resident Scheduler');
  });
  it('formats time left', () => {
    expect(formatTimeLeft(372)).toBe('6:12');
    expect(formatTimeLeft(null)).toBe('');
  });
});
