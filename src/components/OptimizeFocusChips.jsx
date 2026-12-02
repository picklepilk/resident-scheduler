import React from 'react'; // classic JSX runtime under vitest
import { OPTIMIZE_FOCUS, normalizeFocus } from '../lib/optimizeFocus.js';

// "Focus on" toggle chips (owner 2026-12-02): why optimize again. Controlled; presentational only.
export default function OptimizeFocusChips({ focus = [], onChange, disabled = false, compact = false }) {
  const on = new Set(normalizeFocus(focus));
  const toggle = id => {
    const next = new Set(on);
    if (next.has(id)) next.delete(id); else next.add(id);
    onChange?.(normalizeFocus([...next]));
  };
  return (
    <div className={compact ? 'mt-2' : 'mt-3'} data-testid="optimize-focus">
      <div className="text-xs font-semibold text-gray-600 mb-1" id="optimize-focus-label">Focus on <span className="font-normal text-gray-500">(optional)</span></div>
      <div role="group" aria-labelledby="optimize-focus-label" className="flex flex-wrap gap-1.5">
        {OPTIMIZE_FOCUS.map(f => {
          const pressed = on.has(f.id);
          return (
            <button key={f.id} type="button" aria-pressed={pressed} title={f.help} disabled={disabled} onClick={() => toggle(f.id)}
              data-testid={`focus-chip-${f.id}`}
              className={`tri-focus-chip px-2.5 py-1 text-xs rounded-full border min-h-[32px] focus-visible:outline focus-visible:outline-2 disabled:opacity-50 ${pressed ? 'tri-focus-chip--on bg-gray-800 text-white border-gray-800' : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'}`}
              style={{ outlineColor: 'var(--signal)' }}>{pressed ? '✓ ' : ''}{f.label}</button>
          );
        })}
      </div>
    </div>
  );
}
