import React, { useEffect, useRef, useState } from 'react'; // classic JSX runtime under vitest
import { pollSolveJob } from '../lib/solverJobs.js';
import { aggregateBestOfJobs } from '../lib/optimizeFlow.js';
import { describeOptimizeNow, trackOptimizeProgress, formatTimeLeft } from '../lib/optimizeProgress.js';

// Header chip: shows the state of the persisted Optimize job (localStorage `res_long_solve_job`) on EVERY
// tab. It polls the job itself (every 5 s), so it works while ScheduleGrid is unmounted. It never writes the
// job: "dismiss" only hides it for this session, so ScheduleGrid's own copy of the job stays authoritative.
export const OPTIMIZE_JOB_KEY = 'res_long_solve_job';
export const CHIP_POLL_MS = 5000;
const TERMINAL = new Set(['done', 'failed', 'cancelled', 'lost']);

function readJobRaw() {
  try { return localStorage.getItem(OPTIMIZE_JOB_KEY) || ''; } catch { return ''; }
}
function parseJob(raw) {
  if (!raw) return null;
  try { const j = JSON.parse(raw); return j && typeof j === 'object' && j.jobId ? j : null; } catch { return null; }
}

// onStatus({ state: 'running'|'done'|null, stepIndex, stepCount }) lets the App set the tab title.
// getToken: async () => access token | null (only called for non-local jobs).
export default function OptimizeStatusChip({ onOpen, onStatus, getToken = null, pollMs = CHIP_POLL_MS }) {
  const [raw, setRaw] = useState(readJobRaw);
  const [view, setView] = useState(null); // aggregate/plain job view | 'lost' | null
  const [tracker, setTracker] = useState(null);
  const [dismissed, setDismissed] = useState(null); // jobId hidden by the user
  const [announce, setAnnounce] = useState('');
  const job = parseJob(raw);
  const jobId = job?.jobId || null;

  // Notice job changes made by ScheduleGrid (same window: no storage event) and by other tabs.
  useEffect(() => {
    const read = () => setRaw(prev => { const n = readJobRaw(); return n === prev ? prev : n; });
    const t = setInterval(read, 1000);
    window.addEventListener('storage', read);
    return () => { clearInterval(t); window.removeEventListener('storage', read); };
  }, []);

  const jobRef = useRef(job); jobRef.current = job;
  useEffect(() => {
    setView(null); setTracker(null);
    if (!jobId) return undefined;
    let stopped = false, busy = false, timer = null;
    async function pollOnce() {
      const j = jobRef.current;
      if (busy || !j || stopped) return;
      busy = true;
      try {
        const token = (!j.usingLocal && getToken) ? await getToken().catch(() => null) : null;
        let v;
        if (Array.isArray(j.jobs) && j.jobs.length) {
          const entries = await Promise.all(j.jobs.map(async m => {
            try { return { machine: m.name, view: await pollSolveJob(m.jobId, { accessToken: token, url: m.url }) }; } catch { return { machine: m.name, view: null }; }
          }));
          v = aggregateBestOfJobs(entries);
        } else {
          v = await pollSolveJob(j.jobId, { accessToken: token, url: j.solverTargetUrl });
        }
        if (stopped) return;
        const lost = v === 'lost' || v?.lost || v?.status === 'lost';
        setView(lost ? 'lost' : v);
        if (!lost && v?.progress) setTracker(prev => trackOptimizeProgress(prev, v.progress, Date.now()));
        if (lost || TERMINAL.has(v?.status)) { clearInterval(timer); timer = null; }
      } catch { /* transient: keep the last view, try again next tick */ } finally { busy = false; }
    }
    pollOnce();
    timer = setInterval(pollOnce, pollMs);
    return () => { stopped = true; if (timer) clearInterval(timer); };
  }, [jobId, pollMs]); // eslint-disable-line react-hooks/exhaustive-deps

  const status = !job ? null : view === 'lost' ? 'lost' : (view?.status || 'running');
  const running = status === 'running' || status === 'queued';
  const now = job && running ? describeOptimizeNow(view && view !== 'lost' ? view.progress : null, { status }) : null;
  const state = !job ? null : running ? 'running' : status === 'done' ? 'done' : null;

  const stepIndex = now?.stepIndex ?? -1, stepCount = now?.stepCount ?? 0;
  useEffect(() => { onStatus?.({ state, stepIndex, stepCount }); }, [state, stepIndex, stepCount]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onStatus?.({ state: null, stepIndex: -1, stepCount: 0 }), []); // eslint-disable-line react-hooks/exhaustive-deps

  // Screen-reader text changes on step changes only, never every second.
  const stepKey = status === 'running' ? `${stepIndex}` : status;
  useEffect(() => {
    if (!job) { setAnnounce(''); return; }
    if (status === 'running') setAnnounce(now.stepIndex >= 0 ? `Optimize step ${now.stepIndex + 1} of ${now.stepCount}: ${now.sentence}` : 'Optimize started');
    else if (status === 'queued') setAnnounce('Optimize is waiting for the machine');
    else if (status === 'done') setAnnounce('Optimize finished. Review it on the Schedule tab.');
    else if (status === 'failed' || status === 'cancelled') setAnnounce('Optimize stopped without a result.');
    else if (status === 'lost') setAnnounce('Optimize run was lost.');
  }, [stepKey, jobId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!job || dismissed === jobId) return null;

  const machine = (() => {
    if (job.usingLocal) return 'this computer';
    if (Array.isArray(job.jobs) && job.jobs.length > 1 && view && view !== 'lost') {
      const first = (view.perMachine || []).find(p => p.status === 'running') || (view.perMachine || [])[0];
      if (first?.machine) return first.machine;
    }
    return job.machineName || 'the cloud optimizer';
  })();
  const improvements = tracker?.improvements || 0;
  const left = now ? formatTimeLeft(now.timeLeftSeconds) : '';
  const full = status === 'queued' ? `Optimizing on ${machine} · waiting for the machine`
    : [`Optimizing on ${machine}`,
       now?.stepIndex >= 0 ? `Step ${now.stepIndex + 1} of ${now.stepCount}: ${now.stepLabel}` : 'Starting',
       left ? `${left} left` : null,
       improvements > 0 ? `${improvements} improvement${improvements === 1 ? '' : 's'}` : null].filter(Boolean).join(' · ');
  const compact = now?.stepIndex >= 0 ? `Optimizing ${now.stepIndex + 1}/${now.stepCount}` : 'Optimizing';

  let body;
  if (running) {
    body = (<>
      <span className="tri-optimize-dot" aria-hidden="true"/>
      <span className="sm:hidden">{compact}</span>
      <span className="hidden sm:inline truncate">{full}</span>
    </>);
  } else if (status === 'done') {
    body = (<><span className="tri-optimize-dot tri-optimize-dot--done" aria-hidden="true"/><span className="truncate">Optimize finished · Review</span></>);
  } else {
    const text = status === 'lost' ? 'Optimize run was lost' : status === 'cancelled' ? 'Optimize stopped' : 'Optimize did not finish';
    body = (<><span className="tri-optimize-dot tri-optimize-dot--idle" aria-hidden="true"/><span className="truncate">{text}</span></>);
  }

  return (
    <span className="inline-flex items-center gap-1 min-w-0 flex-none no-print" data-testid="optimize-status-chip">
      <button type="button" onClick={() => onOpen?.()} className="tri-optimize-chip"
        title="Show the Optimize progress on the Schedule tab">
        {body}
      </button>
      {!running && status !== 'done' && (
        <button type="button" className="tri-optimize-chip-x" aria-label="Dismiss Optimize status" onClick={() => setDismissed(jobId)}>×</button>
      )}
      <span className="sr-only" role="status" aria-live="polite" data-testid="optimize-chip-live">{announce}</span>
    </span>
  );
}
