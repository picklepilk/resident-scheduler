import React, { useEffect, useRef, useState } from 'react'; // React in scope for the classic JSX runtime under vitest
import OptimizeFocusChips from './OptimizeFocusChips.jsx';
import { formatQualityValue, changesGridModel, QUALITY_HELP, SCORE_READING_GUIDE, fairnessBreakdown } from '../lib/optimizeFlow.js';

// Before/after compare for "Optimize on a solver machine". Presentational only: the parent computes
// rows (compareQuality) and diff (diffSchedules) from src/lib/optimizeFlow.js. Markup mirrors the
// bestOf (optional): { line, machines: [{machine, gapPct, rank, vector:[...]}] } from pickBestOfMachines for "Best of" runs.
// ResidentScheduler `Modal` primitive (scrim bg-black/50, full-screen sheet below sm:, role=dialog).

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function toneClass(better) {
  if (better === true) return 'text-green-700 font-semibold';
  if (better === false) return 'text-red-700 font-semibold';
  return 'text-gray-500';
}

const MODES = [['before', 'Before'], ['after', 'After'], ['both', 'Both']];

function dayHeader(date) {
  const [y, m, d] = String(date).split('-').map(Number);
  if (!y || !m || !d) return String(date);
  const dt = new Date(y, m - 1, d); // local date, never UTC
  return `${dt.toLocaleDateString('en-US', { weekday: 'short' })} ${d}`;
}

function ChangesGrid({ diff, residentOrder, residentName, shiftLabel, shiftClass }) {
  const [mode, setMode] = useState('both');
  const model = changesGridModel(diff, { residentOrder, residentName });
  if (!model.changeCount) return null;
  const chip = sid => (typeof shiftClass === 'function' ? shiftClass(sid) : '') || '';
  const pill = (sid, extra = '') => (sid
    ? <span className={`tri-changes-chip inline-block px-1 rounded ${chip(sid)} ${extra}`}>{shiftLabel(sid)}</span>
    : <span className={`tri-changes-off text-gray-500 ${extra}`}>off</span>);
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  return (
    <div className="mt-4" data-testid="changes-grid">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
        <div className="text-sm font-semibold text-gray-800">Changes</div>
        <div role="group" aria-label="Show shifts" className="inline-flex rounded-lg border border-gray-300 overflow-hidden">
          {MODES.map(([k, label]) => (
            <button key={k} type="button" aria-pressed={mode === k} onClick={() => setMode(k)}
              className={`tri-changes-toggle px-3 py-1 text-xs min-h-[32px] focus-visible:outline focus-visible:outline-2 ${mode === k ? 'tri-changes-toggle--on bg-gray-800 text-white' : 'bg-white text-gray-700 hover:bg-gray-50'}`}
              style={{ outlineColor: 'var(--signal)' }}>{label}</button>
          ))}
        </div>
      </div>
      <div className="text-xs text-gray-600 mb-1" data-testid="changes-summary">
        {plural(model.changeCount, 'change')} · {plural(model.residentIds.length, 'resident')} · {plural(model.dates.length, 'day')}
      </div>
      <div className="overflow-auto max-h-72 border border-gray-200 rounded">
        <table className="text-[11px] border-collapse">
          <thead>
            <tr>
              <th className="tri-changes-sticky sticky top-0 left-0 z-20 bg-white px-2 py-1 text-left font-medium text-gray-500 border-b border-r border-gray-200">Resident</th>
              {model.dates.map(dt => (
                <th key={dt} className="tri-changes-sticky sticky top-0 z-10 bg-white px-1.5 py-1 font-medium text-gray-500 border-b border-gray-200 whitespace-nowrap">{dayHeader(dt)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {model.residentIds.map(rid => (
              <tr key={rid}>
                <th scope="row" className="tri-changes-sticky sticky left-0 z-10 bg-white px-2 py-1 text-left font-medium text-gray-700 border-r border-t border-gray-100 whitespace-nowrap">{residentName(rid)}</th>
                {model.dates.map(dt => {
                  const c = model.cells[rid]?.[dt];
                  if (!c) return <td key={dt} className="px-1.5 py-1 text-center text-gray-300 border-t border-gray-100">.</td>;
                  return (
                    <td key={dt} data-changed="true" className="px-1.5 py-1 text-center border-t border-gray-100 whitespace-nowrap align-top">
                      {mode === 'before' && pill(c.from)}
                      {mode === 'after' && pill(c.to)}
                      {mode === 'both' && (
                        <>
                          <s className="block text-gray-500 opacity-70" data-testid="cell-from">{c.from ? shiftLabel(c.from) : 'off'}</s>
                          <span className="block" data-testid="cell-to">{pill(c.to, 'font-semibold ring-1 ring-blue-400')}</span>
                        </>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function CellList({ title, items, render, defaultOpen = false }) {
  const [open, setOpen] = useState(defaultOpen);
  const n = items.length;
  return (
    <div className="mt-3">
      <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open} disabled={n === 0}
        className="text-sm font-semibold text-gray-800 disabled:text-gray-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 rounded"
        style={{ outlineColor: 'var(--signal)' }}>
        {n > 0 ? (open ? '▾ ' : '▸ ') : ''}{title} ({n})
      </button>
      {open && n > 0 && (
        <ul className="mt-1 max-h-48 overflow-y-auto text-xs text-gray-700 border border-gray-200 rounded divide-y divide-gray-100">
          {items.map((it, i) => <li key={i} className="px-2 py-1">{render(it)}</li>)}
        </ul>
      )}
    </div>
  );
}

export default function OptimizeCompareModal({ open, machineName, rows = [], diff, remainingErrors = [], bestOf = null, stoppedEarly = null, note = null, residentName = id => id, shiftLabel = id => id, residentOrder = undefined, shiftClass = undefined, focus = null, onFocusChange = undefined, onAccept, onAcceptAndOptimize = undefined, onDiscard }) {
  const [openHelp, setOpenHelp] = useState({});
  const [guideOpen, setGuideOpen] = useState(false);
  const dialogRef = useRef(null);
  const acceptRef = useRef(null);
  const onDiscardRef = useRef(onDiscard);
  onDiscardRef.current = onDiscard;

  useEffect(() => {
    if (!open) return undefined;
    const prev = typeof document !== 'undefined' ? document.activeElement : null;
    acceptRef.current?.focus();
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); onDiscardRef.current?.(); return; }
      if (e.key !== 'Tab' || !dialogRef.current) return;
      const els = Array.from(dialogRef.current.querySelectorAll(FOCUSABLE));
      if (!els.length) { e.preventDefault(); return; }
      const first = els[0], last = els[els.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || !dialogRef.current.contains(active))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (active === last || !dialogRef.current.contains(active))) { e.preventDefault(); first.focus(); }
    }
    document.addEventListener('keydown', onKey, true);
    return () => { document.removeEventListener('keydown', onKey, true); try { prev?.focus?.(); } catch { /* ignore */ } };
  }, [open]);

  if (!open) return null;
  const d = diff || { added: [], removed: [], changed: [], kept: 0, total: 0 };
  const title = `Optimized on ${machineName || 'solver machine'}`;
  const nErr = remainingErrors.length;
  const cellRow = c => `${residentName(c.residentId)} · ${c.date} · ${shiftLabel(c.shiftId)}`;
  const removed = [...d.removed, ...d.changed.map(c => ({ residentId: c.residentId, date: c.date, shiftId: c.from }))];
  const added = [...d.added, ...d.changed.map(c => ({ residentId: c.residentId, date: c.date, shiftId: c.to }))];

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center sm:p-4 z-50">
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-label={title}
        className="bg-white shadow-2xl flex flex-col w-full h-full max-h-[100dvh] rounded-none sm:h-auto sm:max-h-[90vh] sm:rounded-xl sm:w-full sm:max-w-2xl">
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-200 shrink-0">
          <h2 className="text-base font-semibold text-gray-800">{title}</h2>
        </div>
        <div className="overflow-y-auto flex-1 px-5 py-4">
          {note && (
            <div className="mb-3 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-700" data-testid="compare-note">{note}</div>
          )}
          {stoppedEarly && (
            <div className="mb-3 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-700" data-testid="stopped-early">
              {stoppedEarly}. This is the best schedule found up to that point.
            </div>
          )}
          {bestOf?.line && (
            <div className="mb-3 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-800" data-testid="best-of-line">
              <div className="font-semibold">{bestOf.line}</div>
              {Array.isArray(bestOf.machines) && bestOf.machines.length > 1 && (
                <table className="mt-1 w-full text-xs">
                  <thead><tr className="text-left text-blue-700"><th className="font-medium">Machine</th><th className="font-medium text-right">Errors</th><th className="font-medium text-right">Warnings</th><th className="font-medium text-right">Coverage</th><th className="font-medium text-right">Behind</th></tr></thead>
                  <tbody>
                    {bestOf.machines.map(m => (
                      <tr key={m.machine} className="border-t border-blue-100">
                        <td className="py-0.5">{m.machine}{m.rank === 0 ? ' (won)' : ''}</td>
                        {[0, 1, 2].map(i => <td key={i} className="py-0.5 text-right tabular-nums">{formatQualityValue(m.vector?.[i] ?? 0)}</td>)}
                        <td className="py-0.5 text-right tabular-nums">{m.rank === 0 ? '-' : m.gapPct === 0 ? 'tied' : `${formatQualityValue(m.gapPct)}%`}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}
          <div className="text-sm font-semibold text-gray-800 mb-1">Current {'→'} Optimized <span className="font-normal text-gray-500">(lower is better)</span></div>
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-gray-500">
                <th className="py-1 font-medium">Measure</th>
                <th className="py-1 font-medium text-right">Current</th>
                <th className="py-1 font-medium text-right">Optimized</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(r => {
                const help = QUALITY_HELP[r.key];
                const isOpen = !!openHelp[r.key];
                return (
                  <React.Fragment key={r.key}>
                    <tr data-better={String(r.better)} className="border-t border-gray-100">
                      <td className="py-1 text-gray-700">
                        {r.label}
                        {help && (
                          <button type="button" aria-expanded={isOpen} aria-controls={`score-help-${r.key}`} aria-label={`What does ${r.label} mean?`}
                            data-testid={`help-toggle-${r.key}`} onClick={() => setOpenHelp(o => ({ ...o, [r.key]: !o[r.key] }))}
                            className="ml-1.5 inline-flex items-center justify-center w-6 h-6 text-xs rounded-full border border-gray-300 text-gray-600 hover:bg-gray-50 focus-visible:outline focus-visible:outline-2"
                            style={{ outlineColor: 'var(--signal)' }}>?</button>
                        )}
                      </td>
                      <td className="py-1 text-right tabular-nums text-gray-700">{formatQualityValue(r.before)}</td>
                      <td className={`py-1 text-right tabular-nums ${toneClass(r.better)}`}>
                        {formatQualityValue(r.after)}{r.better === true ? ' ✓' : r.better === false ? ' ✗' : ''}
                      </td>
                    </tr>
                    {help && isOpen && (
                      <tr>
                        <td colSpan={3} className="pb-2">
                          <div id={`score-help-${r.key}`} data-testid={`help-${r.key}`} className="rounded bg-gray-50 border border-gray-200 px-2 py-1.5 text-xs text-gray-700">
                            <p>{help}</p>
                            {r.key === 'quality3' && (
                              <ul className="mt-1 list-disc pl-5" data-testid="fairness-breakdown">
                                {fairnessBreakdown().map(b => <li key={b.key}>{b.text}: {formatQualityValue(b.weight)} {b.weight === 1 ? 'point' : 'points'} per unit</li>)}
                              </ul>
                            )}
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
          <div className="mt-2">
            <button type="button" aria-expanded={guideOpen} aria-controls="score-reading-guide" data-testid="guide-toggle" onClick={() => setGuideOpen(o => !o)}
              className="text-xs font-semibold text-gray-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 rounded"
              style={{ outlineColor: 'var(--signal)' }}>{guideOpen ? '▾ ' : '▸ '}How to read these scores</button>
            {guideOpen && (
              <ul id="score-reading-guide" data-testid="reading-guide" className="mt-1 list-disc pl-5 text-xs text-gray-700">
                {SCORE_READING_GUIDE.map((t, i) => <li key={i}>{t}</li>)}
              </ul>
            )}
          </div>

          <ChangesGrid diff={d} residentOrder={residentOrder} residentName={residentName} shiftLabel={shiftLabel} shiftClass={shiftClass} />

          <CellList title="Removed" items={removed} render={cellRow} />
          <CellList title="Added" items={added} render={cellRow} />
          <p className="mt-2 text-sm text-gray-600">Kept {d.kept} of {d.total} current shifts.</p>

          {nErr > 0 && (
            <div className="mt-4 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              <div className="font-semibold">Why {nErr} {nErr === 1 ? 'error remains' : 'errors remain'}</div>
              <ul className="mt-1 list-disc pl-5 text-xs">
                {remainingErrors.slice(0, 5).map((m, i) => <li key={i}>{m}</li>)}
              </ul>
              {nErr > 5 && <div className="mt-1 text-xs">+{nErr - 5} more</div>}
            </div>
          )}
        </div>
        <div className="px-5 py-3 border-t border-gray-200 shrink-0">
        {onFocusChange && <div className="mb-3 -mt-1"><OptimizeFocusChips focus={focus || []} onChange={onFocusChange} compact/></div>}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={() => onDiscard?.()}
            className="px-4 py-2 text-sm rounded-lg border border-gray-300 text-gray-700 hover:bg-gray-50 min-h-[44px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
            style={{ outlineColor: 'var(--signal)' }}>Discard</button>
          <button type="button" ref={acceptRef} onClick={() => onAccept?.()}
            className="px-4 py-2 text-sm rounded-lg bg-blue-600 text-white hover:bg-blue-700 min-h-[44px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
            style={{ outlineColor: 'var(--signal)' }}>Accept</button>
          {onAcceptAndOptimize && (
            <button type="button" onClick={() => onAcceptAndOptimize()} data-testid="accept-and-optimize"
              className="px-4 py-2 text-sm rounded-lg border border-blue-600 text-blue-700 hover:bg-blue-50 min-h-[44px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
              style={{ outlineColor: 'var(--signal)' }}>Accept and optimize again</button>
          )}
        </div>
        </div>
      </div>
    </div>
  );
}
