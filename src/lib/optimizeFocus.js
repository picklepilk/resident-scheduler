// src/lib/optimizeFocus.js
// "Optimize again because..." focus toggles (owner 2026-12-02). Pure: no React, no ResidentScheduler import.
//
// Each focus id maps onto levers the solver already accepts (solver-service/docs/PAYLOAD_SCHEMA.md):
//   config.weights        partial per-term overrides, merged over default_weights.json (objective.py merged_weights)
//   config.outerLns       neighbourhood list (absent = nightCleanup + qualityWorst)
//   config.hintStickiness cost per cell changed away from the current grid (0 = off)
// Weights are ABSOLUTE values: BASE_WEIGHTS mirrors solver-service/config/default_weights.json and must be
// kept in step with it when a default changes.

export const BASE_WEIGHTS = {
  varietyRun: { perUnit: 500 },
  pairStack: { perUnit: 50 },
  workShape: { areaChurnCost: 12 },
  fairness: { holiday: 80, night: 60, weekend: 40 },
  isolatedNight: { perUnit: 300 },
  shortNightStint: { perUnit: 60 },
};

export const DEFAULT_NEIGHBORHOODS = ['nightCleanup', 'qualityWorst'];
export const FOCUS_HINT_STICKINESS = 40;

export const OPTIMIZE_FOCUS = [
  { id: 'runs', label: 'Too many same-shift runs', help: 'Push harder against the same day or evening shift several days in a row.' },
  { id: 'coverage', label: 'Coverage gaps', help: 'Spend extra search on days that are below a shift minimum.' },
  { id: 'fairness', label: 'Uneven nights, weekends or holidays', help: 'Weigh fair sharing of nights, weekends and holidays (and lone nights) more.' },
  { id: 'keep', label: 'Keep my schedule mostly as is', help: 'Prefer small changes to the current grid over a large reshuffle.' },
];
const FOCUS_IDS = new Set(OPTIMIZE_FOCUS.map(f => f.id));

// Untrusted list (device state, UI) -> unique known ids in OPTIMIZE_FOCUS order.
export function normalizeFocus(ids) {
  if (!Array.isArray(ids)) return [];
  const want = new Set(ids.filter(id => FOCUS_IDS.has(id)));
  return OPTIMIZE_FOCUS.map(f => f.id).filter(id => want.has(id));
}

const scale = (term, keys, k) => Object.fromEntries(keys.map(key => [key, Math.round(BASE_WEIGHTS[term][key] * k)]));

// Focus ids -> extra solver config (merged last into the job config). {} when nothing is ticked.
export function focusConfig(ids) {
  const f = normalizeFocus(ids);
  const out = {};
  const weights = {};
  if (f.includes('runs')) {
    weights.varietyRun = scale('varietyRun', ['perUnit'], 4);
    weights.pairStack = scale('pairStack', ['perUnit'], 2);
    weights.workShape = scale('workShape', ['areaChurnCost'], 2);
  }
  if (f.includes('fairness')) {
    weights.fairness = scale('fairness', ['holiday', 'night', 'weekend'], 2);
    weights.isolatedNight = scale('isolatedNight', ['perUnit'], 2);
    weights.shortNightStint = scale('shortNightStint', ['perUnit'], 2);
  }
  if (Object.keys(weights).length) out.weights = weights;
  if (f.includes('coverage')) out.outerLns = { neighborhoods: [...DEFAULT_NEIGHBORHOODS, 'coverageMiss'] };
  if (f.includes('keep')) out.hintStickiness = FOCUS_HINT_STICKINESS;
  return out;
}

// Which metric each focus id judges by (lower is better). 'keep' has no metric.
// Summaries may carry `focusMetrics: { varietyRunExcess, nightSpread, weekendSpread, holidaySpread }`;
// coverage is judged on the summary's own belowMin.
const FOCUS_METRIC = {
  runs: [['varietyRunExcess', 'Same-shift run days']],
  coverage: [['belowMin', 'Coverage below min']],
  fairness: [['nightSpread', 'Night spread'], ['weekendSpread', 'Weekend spread'], ['holidaySpread', 'Holiday spread']],
};
const n = v => (Number.isFinite(Number(v)) ? Number(v) : 0);

// Focused-run acceptance (plan B3). Offer the result when errors, blocking warnings and coverage
// (belowMin + aboveMax) are not worse AND at least one focused metric improved; the caller still
// offers any strict improvement as before. -> { offer, improved: [{key,label,before,after}], worse: [...] }
export function focusOutcome(cur, opt, ids) {
  const f = normalizeFocus(ids).filter(id => FOCUS_METRIC[id]);
  const res = { offer: false, improved: [], worse: [] };
  if (!f.length || !cur || !opt) return res;
  const gateOk = n(opt.errors) <= n(cur.errors)
    && n(opt.blockingWarnings) <= n(cur.blockingWarnings)
    && n(opt.belowMin) + n(opt.aboveMax) <= n(cur.belowMin) + n(cur.aboveMax);
  const cm = cur.focusMetrics || {}, om = opt.focusMetrics || {};
  for (const id of f) {
    for (const [key, label] of FOCUS_METRIC[id]) {
      const pick = (s, m) => n(key === 'belowMin' ? s.belowMin : m[key]);
      const row = { key, label, before: pick(cur, cm), after: pick(opt, om) };
      if (row.after < row.before) res.improved.push(row);
      else if (row.after > row.before) res.worse.push(row);
    }
  }
  res.offer = gateOk && res.improved.length > 0;
  return res;
}
