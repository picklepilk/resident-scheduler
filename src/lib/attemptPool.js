// Runs seeded generator attempts in Web Workers (G1). Pure plumbing: never imports
// ResidentScheduler.jsx (the worker file does). The default Worker factory is injected by
// src/main.jsx via setDefaultWorkerFactory so this module has no `new Worker(...)` reference and the
// worker bundle (which imports the monolith -> this file) does not recurse into itself.
// Escape hatch: globalThis.__RS_NO_ATTEMPT_WORKERS = true forces the sequential path.
import { chooseWorkerCount, sliceSeeds, mergeAttemptScores } from './parallelAttempts.js';

let defaultFactory = null;
export function setDefaultWorkerFactory(f) { defaultFactory = f; }

export const WORKER_SILENCE_MS = 10000;

// Resolves { scores: merged [{idx,seed,score}] best first, attemptsRun } or null (caller runs sequentially).
// Fallback (null, all workers terminated): no Worker support, constructor throw, worker error /
// messageerror / {ok:false}, un-cloneable args (postMessage throws), or silenceMs with no message.
export function runAttemptsInWorkers({ args, baseSeed, attempts, deadline = 0, workerFactory, workers, better, onProgress, hardwareConcurrency, silenceMs = WORKER_SILENCE_MS }) {
  return new Promise(resolve => {
    const g = globalThis;
    const factory = workerFactory || defaultFactory;
    const n = workers ?? chooseWorkerCount(hardwareConcurrency ?? g.navigator?.hardwareConcurrency);
    if (g.__RS_NO_ATTEMPT_WORKERS || n < 2 || !factory || (!workerFactory && typeof g.Worker === 'undefined')) { resolve(null); return; }
    const slices = sliceSeeds(attempts, n);
    const live = [];
    const results = new Array(slices.length).fill(null);
    const doneCount = new Array(slices.length).fill(0);
    let pending = slices.length;
    let settled = false;
    let timer = null;
    const startedAt = Date.now();
    const finish = value => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const w of live) { try { w.terminate(); } catch { /* ignore */ } }
      resolve(value);
    };
    const bump = () => { clearTimeout(timer); timer = setTimeout(() => finish(null), silenceMs); };
    try {
      slices.forEach((indices, k) => {
        const w = factory();
        live.push(w);
        w.onerror = () => finish(null);
        w.onmessageerror = () => finish(null);
        w.onmessage = ev => {
          const m = ev && ev.data;
          if (!m || settled) return;
          if (m.ok === false) { finish(null); return; }
          bump();
          if (m.ok === true) {
            results[k] = m.scores;
            if (--pending === 0) {
              const merged = mergeAttemptScores(results, better);
              finish({ scores: merged, attemptsRun: merged.length });
            }
          } else if (typeof m.progress === 'number') {
            doneCount[k] = m.progress;
            if (onProgress) {
              const done = doneCount.reduce((a, b) => a + b, 0);
              let total = attempts;
              if (deadline && done > 0) {
                const per = (Date.now() - startedAt) / done;
                total = Math.max(attempts, done + Math.floor(Math.max(0, deadline - Date.now()) / Math.max(1, per)));
              }
              onProgress({ done: Math.min(done, total), total });
            }
          }
        };
        w.postMessage({ args, baseSeed, indices, deadline, stride: slices.length });
      });
      bump();
    } catch {
      finish(null);
    }
  });
}
