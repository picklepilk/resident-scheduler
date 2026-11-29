// scripts/bench-score.mjs - time-averaged (area under curve) variant comparison over solver-live recordings, paired by seed.
//   node scripts/bench-score.mjs --dir C:/Users/amade/bench/rs-live --tag "<regex>" --control <variant> [--machine mac] [--budget 300] [--json out.json]
// Recordings are read from --dir (outside the repo; they hold resident ids). Prints metrics only.
import fs from 'node:fs';
import path from 'node:path';
import { runsFromRecording, pairRuns, summarize } from './lib/benchScore.mjs';

const argv = process.argv.slice(2);
const opt = (n, d = null) => { const i = argv.indexOf(n); return i >= 0 && argv[i + 1] !== undefined && !argv[i + 1].startsWith('--') ? argv[i + 1] : d; };
const DIR = opt('--dir', 'C:/Users/amade/bench/rs-live');
const CONTROL = opt('--control', 'control');
const MACHINE = opt('--machine');
const BUDGET = opt('--budget') ? Number(opt('--budget')) : undefined;
const tagRe = new RegExp(opt('--tag', 'base4'));

const runs = [];
let files = [];
try { files = fs.readdirSync(DIR).filter((f) => f.endsWith('.json') && !f.startsWith('replay')); } catch (e) { console.log(`cannot read ${DIR}: ${e.message}`); }
for (const f of files) {
  let rec; try { rec = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')); } catch { continue; }
  runs.push(...runsFromRecording(rec, { tagRe, machine: MACHINE }));
}
if (!runs.length) { console.log('no recordings matched'); process.exit(0); }

const pairs = pairRuns(runs, { control: CONTROL });
const sum = summarize(pairs, { budget: BUDGET });
const f1 = (v) => (v == null ? '-' : v.toFixed(2));
const cell = (t) => `${t.wins}/${t.losses}/${t.ties} p=${t.p.toFixed(3)} d%=${f1(t.medPct)}`;
console.log(`## ${runs.length} runs, ${pairs.length} pairs vs control "${CONTROL}" (area = time-averaged tier-4 quality, lower better; w/l/t = variant wins/losses/ties)\n`);
console.log('| input | variant | mach | whole: w/l/t p d% | LNS window: w/l/t p d% |'); console.log('|---|---|---|---|---|');
for (const g of sum.groups) console.log(`| ${g.input} | ${g.variant} | ${g.machine} | ${cell(g.whole)} | ${cell(g.lns)} |`);
console.log('\n## pooled per variant\n');
for (const p of sum.pooled) console.log(`${p.variant}: whole ${p.whole.wins}/${p.whole.losses}/${p.whole.ties}, p=${p.whole.p.toFixed(3)}, median delta ${f1(p.whole.medPct)}% | LNS window ${p.lns.wins}/${p.lns.losses}/${p.lns.ties}, p=${p.lns.p.toFixed(3)}, median delta ${f1(p.lns.medPct)}%`);

// scorer-parity counts + timing, per variant (all runs incl. control). report.traumaCapExcess is a list (one row per resident over the cap);
// shortNightStint and area-churn cost are objective terms only, not report keys (solver/report/*), so they print n/a unless a future report adds them.
const cnt = (v) => (typeof v === 'number' ? v : Array.isArray(v) ? v.length : null);
const meanOf = (xs) => { const v = xs.filter((x) => typeof x === 'number' && Number.isFinite(x)); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
const fmt = (v) => (v == null ? 'n/a' : Number.isInteger(v) ? String(v) : v.toFixed(1));
console.log('\n## report extras per variant (mean over runs that carry them; n/a = absent)\n');
for (const variant of [...new Set(runs.map((r) => r.variant))].sort()) {
  const rs = runs.filter((r) => r.variant === variant);
  const m = (get) => fmt(meanOf(rs.map((r) => get(r.report || {}))));
  console.log(`${variant}: traumaCapExcess ${m((x) => cnt(x.traumaCapExcess))} | shortNightStint ${m((x) => cnt(x.shortNightStint))} | areaChurn ${m((x) => cnt(x.areaChurn))} | lnsPresolveSeconds ${m((x) => x.timing?.lnsPresolveSeconds)} | lnsSearchSeconds ${m((x) => x.timing?.lnsSearchSeconds)} | lnsProbedSteps ${m((x) => x.timing?.lnsProbedSteps)}`);
}
if (opt('--json')) fs.writeFileSync(opt('--json'), JSON.stringify({ control: CONTROL, ...sum }, null, 1));
