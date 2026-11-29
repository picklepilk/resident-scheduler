// src/lib/nightStints.js
// Pure helpers for the generator's optional "night stints first" pass (round 3, item G2).
// The pass itself lives in ResidentScheduler.jsx (generateSchedule > nightStintPass) because it must
// reuse the generator's own candidate-pool stages; everything that is plain arithmetic lives here so
// it can be unit-tested without a roster. This module never imports the monolith.
//
// Night share (the "fair night count" per resident): the block's remaining night demand is the sum,
// over every date and night shift, of (coverage MINIMUM - already filled). It is split across the
// night-eligible residents in proportion to their shift target (a resident who works more shifts
// carries proportionally more nights), rounded, then capped at the per-block night goal (6). The
// deficit used for ordering is share minus the nights the resident already has (kept cells).

export const DEFAULT_STINT_OPTS = Object.freeze({
  minLen: 3,          // a stint shorter than this is never kept (undone)
  maxLen: 4,          // preferred stint length when a share has to be split across runs
  singleRunMax: 6,    // a share up to this is ONE run (nightShapePenalty charges every extra run)
  nightCap: 6,        // soft per-block night goal (NIGHT_RULES.targetPerBlock); never planned above
  minShare: 3,        // residents whose share is below this are left to the normal pass
  claim: 1.5,         // multiplier on remaining night demand when sizing shares (measured: 0.7 worse, 1.5 best, 2.5 no better)
});

// residents: [{id, weight}] night-eligible residents (weight = shift target, > 0).
// demand: remaining night minimum slots. existing: {id: nights already on the schedule}.
// Returns Map id -> planned total nights still to place for that resident (>= 0).
export function nightShares(residents, demand, existing = {}, opts = {}) {
  const o = { ...DEFAULT_STINT_OPTS, ...opts };
  const claim = o.claim;
  const totalWeight = residents.reduce((s, r) => s + Math.max(0, r.weight), 0);
  const out = new Map();
  for (const r of residents) {
    const have = existing[r.id] || 0;
    const fair = totalWeight > 0 ? Math.round((demand * claim * Math.max(0, r.weight)) / totalWeight) : 0;
    const share = Math.min(fair, o.nightCap);
    out.set(r.id, Math.max(0, share - have)); // nights still to place
  }
  return out;
}

// entries: [{id, deficit, scarcity}] (scarcity = number of dates the resident can work any night
// shift on; fewer = scarcer = earlier). Larger deficit first, then smaller scarcity, then the
// passed-in rng. Exactly ONE rng() draw per entry, in input order, so the stream consumed is a pure
// function of the entry count. Returns ids in processing order.
export function orderForNights(entries, rng) {
  const keyed = entries.map(e => ({ e, tie: rng() }));
  keyed.sort((a, b) =>
    (b.e.deficit - a.e.deficit) || (a.e.scarcity - b.e.scarcity) || (a.tie - b.tie));
  return keyed.map(k => k.e.id);
}

// Splits one resident's night share into stint lengths. Below minShare: nothing (left to the normal
// pass; a lone 1-2 night stint is exactly the shape this pass exists to avoid). Up to singleRunMax:
// one run (an extra run costs more in nightShapePenalty than a long run). Above that: balanced
// pieces of at most maxLen nights (7 -> [4,3], 8 -> [4,4], 9 -> [3,3,3], 12 -> [4,4,4]).
export function planStints(share, opts = {}) {
  const o = { ...DEFAULT_STINT_OPTS, ...opts };
  const n = Math.min(Math.floor(share), o.nightCap);
  if (n < o.minShare || n < o.minLen) return [];
  if (n <= o.singleRunMax) return [n];
  let k = Math.ceil(n / o.maxLen);
  if (n < k * o.minLen) k = Math.max(1, Math.floor(n / o.minLen));
  const base = Math.floor(n / k), extra = n % k;
  return Array.from({ length: k }, (_, i) => base + (i < extra ? 1 : 0));
}

// Candidate start indices for a stint of `len` consecutive dates. unmet[i] = night minimum slots
// still open on date index i. Deterministic order: windows where EVERY date still has an open slot
// first, then by total open slots (desc), then earliest start.
export function stintStartOrder(unmet, len) {
  const starts = [];
  for (let s = 0; s + len <= unmet.length; s++) {
    let total = 0, full = true;
    for (let i = s; i < s + len; i++) { total += unmet[i]; if (unmet[i] <= 0) full = false; }
    if (total > 0) starts.push({ s, total, full });
  }
  starts.sort((a, b) => (Number(b.full) - Number(a.full)) || (b.total - a.total) || (a.s - b.s));
  return starts.map(x => x.s);
}

// Per-attempt night-stints mode. `setting` is the caller's `nightStints` arg: 'mix' means odd attempt
// indices run with stints ON and even ones OFF (attempt 0, the base seed, is always the old behaviour), so
// best-of-N selection decides per block. Any other value (true/false/options object/undefined) is returned
// unchanged. The ONE place that rule lives: sequential loop, worker slices and buildPrecomputedTop all call it.
export function nightStintsModeFor(setting, idx) {
  return setting === 'mix' ? idx % 2 === 1 : setting;
}
