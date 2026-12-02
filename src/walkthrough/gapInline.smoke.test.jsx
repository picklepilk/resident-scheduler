// @vitest-environment jsdom
// Before You Generate popup: inline editors under gap rows resolve gaps live. Mounts the real
// ReadinessWarningPanel + GapInlineEditor with a small stateful harness (placeholder names only).
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import React, { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ReadinessWarningPanel, GapInlineEditor, jcPresenterRosterUpdater } from '../ResidentScheduler.jsx';
import { computeSetupGaps, blockingGapCount, generatePrimaryLabel } from '../lib/setupReadiness.js';
import { loggedDatesInRange } from '../lib/ruleDates.js';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.React = React;
beforeAll(() => {
  const store = new Map();
  const mem = { getItem: k => (store.has(String(k)) ? store.get(String(k)) : null), setItem: (k, v) => { store.set(String(k), String(v)); },
    removeItem: k => { store.delete(String(k)); }, clear: () => store.clear(), key: i => [...store.keys()][i] ?? null, get length() { return store.size; } };
  Object.defineProperty(globalThis, 'localStorage', { value: mem, configurable: true, writable: true });
});

const START = '2026-07-06', END = '2026-08-09';
const roster0 = [1, 2].map(p => ({ id: `r_${p}`, firstName: 'Resident', lastName: `P${p}`, category: 'EM_HOME', pgy: p, jcPresentDates: [] }));
const rosterAll = [1, 2, 3].map(p => ({ id: `r_${p}`, firstName: 'Resident', lastName: `P${p}`, category: 'EM_HOME', pgy: p, jcPresentDates: [] }));

function Harness({ onLabel }) {
  const [block, setBlock] = useState({ startDate: START, endDate: END, academicYear: '2026-2027', specialDays: { codeBlueDays: [] } });
  const [ayConf, setAyConf] = useState({});
  const [roster, setRoster] = useState(rosterAll);
  const hasFF = loggedDatesInRange('firstFriday', ayConf, START, END).length > 0;
  const { gaps } = computeSetupGaps({
    block,
    missingSpecialDayLists: (block.specialDays.codeBlueDays || []).length ? [] : [{ key: 'codeBlueDays', label: 'Code Blue days' }],
    missingRuleDates: hasFF ? [] : [{ ruleKey: 'firstFriday', label: 'First Friday', message: 'No First Friday dates logged' }],
    jcGaps: roster.some(r => r.pgy === 2 && r.jcPresentDates.includes('2026-07-07')) ? [] : [{ dateStr: '2026-07-07', pgy: 2 }],
  });
  const all = [...gaps, { id: 'holidaysMissing', severity: 'advisory', label: 'No holidays configured', detail: 'x', fixTarget: { tab: 'dashboard' }, suppresses: [] }];
  onLabel(generatePrimaryLabel(blockingGapCount(all)));
  return (
    <ReadinessWarningPanel messages={[]} gaps={all} pressure={null} onFix={() => {}}
      renderInline={g => (
        <GapInlineEditor gap={g} block={block} ayConf={ayConf} dayRules={{}} blocksHistory={[]} allResidents={roster}
          onSpecialDays={(f, d) => setBlock(b => ({ ...b, specialDays: { ...b.specialDays, [f]: d } }))}
          onAyConf={setAyConf}
          onAssignJc={(ds, pgy, id) => setRoster(jcPresenterRosterUpdater(ds, pgy, id))}/>
      )}/>
  );
}

let root, host;
afterEach(() => { if (root) act(() => root.unmount()); host?.remove(); root = host = null; });

describe('Before You Generate inline editors', () => {
  it('shows inline editors only for editable kinds, with Fix buttons kept', () => {
    host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
    let label; act(() => root.render(<Harness onLabel={l => { label = l; }}/>));
    expect(host.querySelector('[data-testid="inline-specialDays:codeBlueDays"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="inline-ruleDates:firstFriday"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="inline-jcPresenter:2026-07-07:2"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="inline-holidaysMissing"]')).toBeNull();
    expect(host.textContent).toContain('Fix in Dashboard');
    expect(label).toBe('Generate Anyway');
  });

  it('entering data resolves gaps live and flips the label', () => {
    host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
    let label; act(() => root.render(<Harness onLabel={l => { label = l; }}/>));
    // JC presenter select
    const sel = host.querySelector('select[aria-label^="PGY-2 presenter"]');
    expect(sel.options.length).toBe(1 + 1);
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
      setter.call(sel, 'r_2'); sel.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(host.textContent).not.toContain('No PGY-2 JC presenter');
    expect(label).toBe('Generate Anyway'); // code blue + first friday still open
    // First Friday: Suggest for this block
    const ff = host.querySelector('[data-testid="inline-ruleDates:firstFriday"]');
    const sug = [...ff.querySelectorAll('button')].find(b => b.textContent === 'Suggest for this block');
    act(() => sug.click());
    expect(host.textContent).not.toContain('No First Friday dates logged');
    // Code blue: type a date and add
    const cb = host.querySelector('[data-testid="inline-specialDays:codeBlueDays"]');
    const input = cb.querySelector('input[type="date"]');
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, '2026-07-15'); input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const add = [...cb.querySelectorAll('button')].find(b => /add/i.test(b.textContent) || b.querySelector('svg'));
    act(() => add.click());
    expect(host.textContent).not.toContain('No code blue days');
    expect(label).toBe('Generate');
  });
});
