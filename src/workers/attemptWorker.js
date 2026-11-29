// Web Worker for G1: scores a slice of generateScheduleBest's seeded attempts off the main thread.
import { scoreAttemptSlice } from '../ResidentScheduler.jsx';

self.onmessage = ev => {
  try {
    const { args, baseSeed, indices, deadline, stride } = ev.data;
    const scores = scoreAttemptSlice(args, {
      baseSeed, indices, deadline, stride,
      onAttempt: n => self.postMessage({ progress: n }),
    });
    if (!scores) self.postMessage({ ok: false, error: 'attempt returned null' });
    else self.postMessage({ ok: true, scores });
  } catch (e) {
    self.postMessage({ ok: false, error: String((e && e.message) || e) });
  }
};
