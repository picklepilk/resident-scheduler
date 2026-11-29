/** @vitest-environment jsdom */
import { describe, it, expect } from 'vitest';
import { betterQuality } from './scheduleQuality.js';
import { sliceSeeds, mergeAttemptScores } from './parallelAttempts.js';
import { scoreAttemptSlice, buildPrecomputedTop, generateScheduleBest, generateScheduleBestWithWorkers } from '../ResidentScheduler.jsx';
import { makeFixture } from './__fixtures__/syntheticRoster.js';

const yieldTick = () => new Promise(r => setTimeout(r, 0));
const OPTS = { attempts: 4, baseSeed: 424242, repair: true };

function pick(res) {
  return { schedule: res.schedule, replay: res.report.replay, attempts: res.report.attempts, baseSeed: res.report.baseSeed };
}

describe('G1 worker attempt scoring equals the sequential path', () => {
  it('2 slices merged + precomputedTop gives the identical winner and replay', async () => {
    const args = makeFixture('standard');
    const seq = generateScheduleBest(args, OPTS);
    const slices = [];
    for (const indices of sliceSeeds(OPTS.attempts, 2)) {
      slices.push(scoreAttemptSlice(args, { baseSeed: OPTS.baseSeed, indices }));
      await yieldTick();
    }
    const merged = mergeAttemptScores(slices, betterQuality);
    expect(merged.length).toBe(OPTS.attempts);
    const pre = buildPrecomputedTop(args, { baseSeed: OPTS.baseSeed, scores: merged });
    expect(pre).not.toBeNull();
    const par = generateScheduleBest(args, { ...OPTS, precomputedTop: pre });
    expect(pick(par)).toEqual(pick(seq));
  }, 240000);

  it('generateScheduleBestWithWorkers via an in-process fake pool matches too, and falls back cleanly', async () => {
    const args = makeFixture('standard');
    const seq = generateScheduleBest(args, OPTS);
    const factory = () => {
      const w = { onmessage: null, onerror: null, onmessageerror: null, terminate() {},
        postMessage(msg) {
          const scores = scoreAttemptSlice(msg.args, msg);
          setTimeout(() => w.onmessage({ data: { ok: true, scores } }), 0);
        } };
      return w;
    };
    const events = [];
    const viaPool = await generateScheduleBestWithWorkers(args, OPTS, p => events.push(p), { workerFactory: factory, workers: 2 });
    expect(pick(viaPool)).toEqual(pick(seq));
    expect(events.some(e => e.phase === 'attempt')).toBe(true);
    const broken = await generateScheduleBestWithWorkers(args, OPTS, null, { workerFactory: () => { throw new Error('no worker'); }, workers: 2 });
    expect(pick(broken)).toEqual(pick(seq));
  }, 360000);

  it("nightStints 'mix': merged slices + precomputedTop deep-equal the sequential 'mix' run (winner mode recorded)", async () => {
    const args = { ...makeFixture('standard'), nightStints: 'mix' };
    const seq = generateScheduleBest(args, OPTS);
    const slices = [];
    for (const indices of sliceSeeds(OPTS.attempts, 2)) {
      slices.push(scoreAttemptSlice(args, { baseSeed: OPTS.baseSeed, indices }));
      await yieldTick();
    }
    const merged = mergeAttemptScores(slices, betterQuality);
    const pre = buildPrecomputedTop(args, { baseSeed: OPTS.baseSeed, scores: merged });
    expect(pre).not.toBeNull();
    const par = generateScheduleBest(args, { ...OPTS, precomputedTop: pre });
    expect(pick(par)).toEqual(pick(seq));
    expect(typeof seq.report.replay.nightStints).toBe('boolean');
  }, 360000);
});
