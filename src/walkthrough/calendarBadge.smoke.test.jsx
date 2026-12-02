// @vitest-environment jsdom
// Calendar chips show a resident type + PGY badge (placeholder names only).
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { ScheduleCalendarView, MonthCalendarView } from '../ResidentScheduler.jsx';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.React = React;
beforeAll(() => {
  const store = new Map();
  const mem = { getItem: k => (store.has(String(k)) ? store.get(String(k)) : null), setItem: (k, v) => { store.set(String(k), String(v)); },
    removeItem: k => { store.delete(String(k)); }, clear: () => store.clear(), key: i => [...store.keys()][i] ?? null, get length() { return store.size; } };
  Object.defineProperty(globalThis, 'localStorage', { value: mem, configurable: true, writable: true });
});

const START = '2026-07-06', END = '2026-07-12';
const dates = ['2026-07-06', '2026-07-07', '2026-07-08', '2026-07-09', '2026-07-10', '2026-07-11', '2026-07-12'];
const residents = [
  { id: 'a', firstName: 'Resident', lastName: 'Alpha', category: 'EM_HOME', pgy: 2 },
  { id: 'b', firstName: 'Resident', lastName: 'Bravo', category: 'EM_BAMC', pgy: 1 },
  { id: 'c', firstName: 'Resident', lastName: 'Charlie', category: 'PEDS', pgy: 3 },
];
const sched = { a: { '2026-07-06': 'POD-D' }, b: { '2026-07-06': 'POD-D' }, c: { '2026-07-06': 'POD-D' } };

let root, host;
afterEach(() => { if (root) act(() => root.unmount()); host?.remove(); root = host = null; });

function mount(el) { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); act(() => root.render(el)); }
function check() {
  const badges = [...host.querySelectorAll('[data-testid="resident-badge"]')];
  expect(badges.map(b => b.textContent)).toEqual(['EM2', 'BAMC1', 'PEDS3']);
  expect(badges.map(b => b.dataset.kind)).toEqual(['emHome', 'bamc', 'offService']);
  expect(host.querySelector('[data-testid="resident-badge-legend"]')).not.toBeNull();
}

describe('calendar resident badges', () => {
  it('week view', () => {
    mount(<ScheduleCalendarView dates={dates} residents={residents} sched={sched} coverageByDate={{}} areaFilter="ALL" onChipClick={() => {}} jcDaySet={new Set()}/>);
    check();
  });
  it('month view', () => {
    mount(<MonthCalendarView dates={dates} residents={residents} sched={sched} coverageByDate={{}} areaFilter="ALL" blockStart={START} blockEnd={END} onChipClick={() => {}}/>);
    check();
  });
});
