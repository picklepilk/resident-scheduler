import { describe, it, expect, vi, afterEach } from 'vitest';
import { chooseWorkerCount, sliceSeeds, mergeAttemptScores } from './parallelAttempts.js';
import { runAttemptsInWorkers } from './attemptPool.js';

describe('chooseWorkerCount', () => {
  it('clamps hc-1 to 1..4', () => {
    expect(chooseWorkerCount(1)).toBe(1);
    expect(chooseWorkerCount(2)).toBe(1);
    expect(chooseWorkerCount(3)).toBe(2);
    expect(chooseWorkerCount(5)).toBe(4);
    expect(chooseWorkerCount(32)).toBe(4);
    expect(chooseWorkerCount(undefined)).toBe(1);
  });
});

describe('sliceSeeds', () => {
  it('covers every index exactly once, round-robin', () => {
    for (const [a, w] of [[20, 4], [20, 3], [3, 4], [1, 2], [0, 2]]) {
      const slices = sliceSeeds(a, w);
      const flat = slices.flat().sort((x, y) => x - y);
      expect(flat).toEqual(Array.from({ length: a }, (_, i) => i));
      expect(slices.length).toBeLessThanOrEqual(w);
    }
    expect(sliceSeeds(7, 3)).toEqual([[0, 3, 6], [1, 4], [2, 5]]);
  });
});

describe('mergeAttemptScores', () => {
  const better = (a, b) => a.v < b.v; // lower is better
  it('orders best first and breaks ties to the lower idx', () => {
    const merged = mergeAttemptScores([
      [{ idx: 1, seed: 1, score: { v: 5 } }, { idx: 3, seed: 3, score: { v: 2 } }],
      [{ idx: 0, seed: 0, score: { v: 5 } }, { idx: 2, seed: 2, score: { v: 2 } }],
    ], better);
    expect(merged.map(e => e.idx)).toEqual([2, 3, 0, 1]);
  });
  it('matches the sequential stable-sort rule', () => {
    const rnd = [3, 1, 3, 2, 1, 3, 2, 1];
    const seq = [];
    rnd.forEach((v, idx) => { seq.push({ idx, score: { v } }); seq.sort((a, b) => (better(a.score, b.score) ? -1 : better(b.score, a.score) ? 1 : 0)); });
    const slices = sliceSeeds(rnd.length, 3).map(s => s.map(idx => ({ idx, seed: idx, score: { v: rnd[idx] } })));
    expect(mergeAttemptScores(slices, better).map(e => e.idx)).toEqual(seq.map(e => e.idx));
  });
});

function fakeFactory(behaviour) {
  const made = [];
  const factory = () => {
    const w = { terminated: false, onmessage: null, onerror: null, onmessageerror: null,
      terminate() { this.terminated = true; },
      postMessage(msg) { behaviour(w, msg); } };
    made.push(w);
    return w;
  };
  return { factory, made };
}

describe('runAttemptsInWorkers', () => {
  afterEach(() => { vi.useRealTimers(); delete globalThis.__RS_NO_ATTEMPT_WORKERS; });
  const base = { args: {}, baseSeed: 1, attempts: 6, workers: 2, better: (a, b) => a.v < b.v };

  it('merges answers from correct workers', async () => {
    const { factory, made } = fakeFactory((w, msg) => {
      queueMicrotask(() => w.onmessage({ data: { progress: 1 } }));
      queueMicrotask(() => w.onmessage({ data: { ok: true, scores: msg.indices.map(idx => ({ idx, seed: idx, score: { v: idx % 2 } })) } }));
    });
    const prog = [];
    const r = await runAttemptsInWorkers({ ...base, workerFactory: factory, onProgress: p => prog.push(p) });
    expect(r.attemptsRun).toBe(6);
    expect(r.scores.map(e => e.idx)).toEqual([0, 2, 4, 1, 3, 5]);
    expect(made.every(w => w.terminated)).toBe(true);
    expect(prog.length).toBeGreaterThan(0);
  });
  it('null when constructor throws', async () => {
    expect(await runAttemptsInWorkers({ ...base, workerFactory: () => { throw new Error('no'); } })).toBeNull();
  });
  it('null on worker error, terminating all', async () => {
    const { factory, made } = fakeFactory(w => queueMicrotask(() => w.onerror({})));
    expect(await runAttemptsInWorkers({ ...base, workerFactory: factory })).toBeNull();
    expect(made.every(w => w.terminated)).toBe(true);
  });
  it('null on {ok:false}', async () => {
    const { factory } = fakeFactory(w => queueMicrotask(() => w.onmessage({ data: { ok: false, error: 'x' } })));
    expect(await runAttemptsInWorkers({ ...base, workerFactory: factory })).toBeNull();
  });
  it('null when postMessage throws (un-cloneable args)', async () => {
    const { factory } = fakeFactory(() => { throw new Error('DataCloneError'); });
    expect(await runAttemptsInWorkers({ ...base, workerFactory: factory })).toBeNull();
  });
  it('null after 10 s of silence', async () => {
    vi.useFakeTimers();
    const { factory, made } = fakeFactory(() => {});
    const p = runAttemptsInWorkers({ ...base, workerFactory: factory });
    await vi.advanceTimersByTimeAsync(10001);
    expect(await p).toBeNull();
    expect(made.every(w => w.terminated)).toBe(true);
  });
  it('null when disabled, single worker or no Worker global', async () => {
    const { factory } = fakeFactory(() => {});
    globalThis.__RS_NO_ATTEMPT_WORKERS = true;
    expect(await runAttemptsInWorkers({ ...base, workerFactory: factory })).toBeNull();
    delete globalThis.__RS_NO_ATTEMPT_WORKERS;
    expect(await runAttemptsInWorkers({ ...base, workers: 1, workerFactory: factory })).toBeNull();
    expect(await runAttemptsInWorkers({ ...base, workers: undefined, hardwareConcurrency: 2, workerFactory: factory })).toBeNull();
    expect(await runAttemptsInWorkers({ ...base })).toBeNull();
  });
});
