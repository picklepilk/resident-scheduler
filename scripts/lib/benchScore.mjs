// scripts/lib/benchScore.mjs - pure scoring of solver-live recordings (no fs, no network).
// Compare variants by the TIME-AVERAGED quality (area under the value-versus-time curve), paired by seed, with a sign test.
// A curve row is [t, errors, blocking, rank, rest, quality] (t = seconds). Tier index 0..4 = errors, blocking, rank, rest, quality.
// Lower is better everywhere.

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const numOrNull = (v) => (isNum(v) ? v : null);
const EPS = 1e-9;

// Tier slot a staged-stage objective belongs to: stages 1..4 = tiers 0..3; stages 5 and 6 (quality, outer LNS) = tier 4.
const stageToTier = (stage) => (stage >= 5 ? 4 : stage - 1);

// Curve of a machine record. Prefers the solver's own report.outerLns.curve; otherwise rebuilds it from the harness
// incumbent events (incs). Fallback rows: tiers before the incumbent's stage take their FINAL value (they are fixed once the
// stage is reached), the incumbent's own tier takes its objective, later tiers are null. Always ends with a row at
// final.wall (or final.t) carrying final.tiers. Returns [] when the run has no result.
export function curveFromRecording(m) {
  const fin = m?.final;
  const tiers = Array.isArray(fin?.tiers) && fin.tiers.length >= 5 ? fin.tiers.slice(0, 5).map(numOrNull) : null;
  if (!tiers) return [];
  const rows = [];
  const solverCurve = fin?.report?.outerLns?.curve;
  if (Array.isArray(solverCurve) && solverCurve.length) {
    for (const r of solverCurve) if (Array.isArray(r) && isNum(r[0])) rows.push([r[0], numOrNull(r[1]), numOrNull(r[2]), numOrNull(r[3]), numOrNull(r[4]), numOrNull(r[5])]);
  } else {
    for (const inc of m.incs || []) {
      const s = Number(inc.stage);
      if (!isNum(inc.t) || !(s >= 1) || !isNum(inc.objective) || inc.tier === 'final') continue;
      const k = stageToTier(s);
      const row = [inc.t, null, null, null, null, null];
      for (let i = 0; i < 5; i++) row[i + 1] = i < k ? tiers[i] : i === k ? inc.objective : null;
      rows.push(row);
    }
  }
  rows.sort((a, b) => a[0] - b[0]);
  const end = isNum(fin.wall) ? fin.wall : isNum(fin.t) ? fin.t : (rows.length ? rows[rows.length - 1][0] : 0);
  rows.push([end, ...tiers]);
  rows.sort((a, b) => a[0] - b[0]);
  return rows;
}

// Time-averaged value of tier `tierIndex` over [from, to]: step function (a value holds until the next row), integral / (to - from).
// CHOICE: before the first row with a non-null value for that tier, the first such value is used (backfill), so a variant that
// finds its first solution late is not rewarded for the empty time. Beyond the last row the last value holds. Null if no data.
export function areaUnder(rows, tierIndex, { from = 0, to } = {}) {
  const col = tierIndex + 1;
  const pts = (rows || []).filter((r) => isNum(r[0]) && isNum(r[col])).sort((a, b) => a[0] - b[0]);
  if (!pts.length) return null;
  const end = to ?? pts[pts.length - 1][0];
  if (!(end > from)) return null;
  const cuts = [from, ...pts.map((r) => r[0]).filter((t) => t > from && t < end), end];
  let sum = 0;
  for (let i = 0; i + 1 < cuts.length; i++) {
    let v = pts[0][col];
    for (const r of pts) { if (r[0] <= cuts[i]) v = r[col]; else break; }
    sum += v * (cuts[i + 1] - cuts[i]);
  }
  return sum / (end - from);
}

// Time (solver seconds) when outer LNS started, or null. Sources in order: first progress frame in stage 6 (its solver-side
// `elapsed`, falling back to harness `t`); first stage-6 incumbent event; final.wall minus report.timing.lnsSeconds.
export function lnsWindowStart(m) {
  const f6 = (m?.frames || []).find((f) => f.stage === 6 || f.stageName === 'outerLns');
  if (f6) return isNum(f6.elapsed) ? f6.elapsed : isNum(f6.t) ? f6.t : null;
  const i6 = (m?.incs || []).find((i) => i.stage === 6);
  if (i6 && isNum(i6.t)) return i6.t;
  const ls = m?.final?.report?.timing?.lnsSeconds, wall = m?.final?.wall;
  if (isNum(ls) && isNum(wall)) return Math.max(0, wall - ls);
  return null;
}

// Tag -> input/variant. base4_<input>_<variant> (3 parts) gives both; any other tag is input = tag, variant '-'. A trailing M (Mac-only driver) is stripped.
export function parseTag(tag) {
  const parts = String(tag || '').split('_');
  if (parts.length === 3) return { input: parts[1], variant: parts[2].replace(/M$/, '') };
  return { input: String(tag || '').replace(/M$/, ''), variant: '-' };
}

// One run object per recording x machine. Runs without a final result are dropped.
export function runsFromRecording(rec, { tagRe, machine } = {}) {
  if (!rec?.meta || !Array.isArray(rec.machines)) return [];
  if (tagRe && !tagRe.test(rec.meta.tag)) return [];
  const { input, variant } = parseTag(rec.meta.tag);
  const out = [];
  for (const m of rec.machines) {
    if (machine && m.name !== machine) continue;
    if (!m.final || !Array.isArray(m.final.tiers)) continue;
    out.push({ input, variant, machine: m.name, seed: rec.meta.seed, budget: rec.meta.budget, tag: rec.meta.tag,
      rows: curveFromRecording(m), tiers: m.final.tiers.slice(0, 5), lnsStart: lnsWindowStart(m), report: m.final.report || null });
  }
  return out;
}

// Pair every non-control run with the control run of the same (input, machine, seed). Unpaired runs are dropped.
export function pairRuns(runs, { control }) {
  const key = (r) => `${r.input}\t${r.machine}\t${r.seed}`;
  const ctl = new Map();
  for (const r of runs) if (r.variant === control) ctl.set(key(r), r);
  const pairs = [];
  for (const r of runs) {
    if (r.variant === control) continue;
    const c = ctl.get(key(r));
    if (c) pairs.push({ input: r.input, machine: r.machine, variant: r.variant, seed: r.seed, run: r, ctl: c });
  }
  return pairs;
}

// Exact two-sided binomial sign test (p = 0.5), ties excluded by the caller. n = wins + losses; n = 0 gives p = 1.
export function signTest(wins, losses) {
  const n = wins + losses;
  if (n === 0) return { n, wins, losses, p: 1 };
  const k = Math.min(wins, losses);
  let c = 1, tail = 0; // C(n, i) accumulated for i = 0..k
  for (let i = 0; i <= k; i++) { if (i > 0) c = (c * (n - i + 1)) / i; tail += c; }
  return { n, wins, losses, p: Math.min(1, (2 * tail) / 2 ** n) };
}

const median = (xs) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b), h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };

// Outcome of one pair on one window ('whole' or 'lns'): outcome -1 variant better, 1 worse, 0 tie; null if not comparable.
// Lexicographic: final tiers 0..3 first (a worse earlier tier loses outright), then the quality area.
export function comparePair(pair, window, budget) {
  const { run: a, ctl: b } = pair;
  const to = budget ?? Math.min(a.budget ?? Infinity, b.budget ?? Infinity);
  for (let i = 0; i < 4; i++) {
    if (!isNum(a.tiers[i]) || !isNum(b.tiers[i])) return null;
    if (a.tiers[i] !== b.tiers[i]) return { outcome: a.tiers[i] < b.tiers[i] ? -1 : 1, delta: null, pct: null };
  }
  const from = window === 'lns' ? Math.max(a.lnsStart ?? NaN, b.lnsStart ?? NaN) : 0;
  if (window === 'lns' && !isNum(from)) return null;
  const end = isNum(to) ? to : undefined;
  const aa = areaUnder(a.rows, 4, { from, to: end }), ab = areaUnder(b.rows, 4, { from, to: end });
  if (aa == null || ab == null) return null;
  const delta = aa - ab;
  return { outcome: Math.abs(delta) <= EPS ? 0 : delta < 0 ? -1 : 1, delta, pct: ab !== 0 ? (100 * delta) / ab : null };
}

function tally(pairs, window, budget) {
  let wins = 0, losses = 0, ties = 0; const d = [], pc = [];
  for (const p of pairs) {
    const c = comparePair(p, window, budget);
    if (!c) continue;
    if (c.outcome < 0) wins++; else if (c.outcome > 0) losses++; else ties++;
    if (c.delta != null) d.push(c.delta);
    if (c.pct != null) pc.push(c.pct);
  }
  const st = signTest(wins, losses);
  return { n: wins + losses + ties, wins, losses, ties, p: st.p, medDelta: median(d), medPct: median(pc) };
}

// Per (input, machine, variant) and pooled per variant: { groups: [...], pooled: [...] }, each with .whole and .lns tallies.
export function summarize(pairs, { budget } = {}) {
  const by = new Map(), pool = new Map();
  for (const p of pairs) {
    const k = `${p.input}\t${p.machine}\t${p.variant}`;
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(p);
    if (!pool.has(p.variant)) pool.set(p.variant, []);
    pool.get(p.variant).push(p);
  }
  const mk = (ps) => ({ whole: tally(ps, 'whole', budget), lns: tally(ps, 'lns', budget) });
  const groups = [...by].map(([k, ps]) => { const [input, machine, variant] = k.split('\t'); return { input, machine, variant, ...mk(ps) }; })
    .sort((a, b) => a.input.localeCompare(b.input) || a.variant.localeCompare(b.variant) || a.machine.localeCompare(b.machine));
  const pooled = [...pool].map(([variant, ps]) => ({ variant, ...mk(ps) })).sort((a, b) => a.variant.localeCompare(b.variant));
  return { groups, pooled };
}
