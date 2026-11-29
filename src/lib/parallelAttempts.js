// Pure helpers for spreading generateScheduleBest's seeded attempts over Web Workers (G1).
// Attempt i always uses seed (baseSeed + i * 0x9E3779B9) >>> 0, so ANY partition of indices
// reproduces the sequential seeds; only the winner selection needs care (ties -> lower idx).

// clamp(hardwareConcurrency - 1, 1, 4). A result below 2 means: run sequentially.
export function chooseWorkerCount(hardwareConcurrency) {
  const hc = Number.isFinite(hardwareConcurrency) ? Math.floor(hardwareConcurrency) : 1;
  return Math.max(1, Math.min(4, hc - 1));
}

// Round-robin partition of 0..attempts-1 into `workers` slices (empty slices dropped).
export function sliceSeeds(attempts, workers) {
  const w = Math.max(1, Math.floor(workers) || 1);
  const slices = Array.from({ length: w }, () => []);
  for (let i = 0; i < attempts; i++) slices[i % w].push(i);
  return slices.filter(s => s.length);
}

// Flatten per-worker [{idx, seed, score}] lists, best first. Ties go to the LOWER idx: the
// sequential loop pushes attempts in index order and Array.sort is stable, so an equal-quality
// earlier attempt stays ahead.
export function mergeAttemptScores(slices, better) {
  const all = [];
  for (const s of slices) for (const e of s) all.push(e);
  all.sort((a, b) => (better(a.score, b.score) ? -1 : better(b.score, a.score) ? 1 : a.idx - b.idx));
  return all;
}
