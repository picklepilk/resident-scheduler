// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, afterEach } from 'vitest';
import AreaCoverageMap from './AreaCoverageMap.jsx';
import { computeCoverageByDate } from '../ResidentScheduler.jsx';
import { buildAreaCoverageMap } from '../lib/areaCoverageMap.js';
import { SHIFTS } from '../lib/shifts.js';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root, host;
afterEach(() => { if (root) act(() => root.unmount()); host?.remove(); root = host = null; });

const dates = ['2026-08-16', '2026-08-17', '2026-08-18', '2026-08-19', '2026-08-20'];
const residents = Array.from({ length: 12 }, (_, i) => ({ id: `res-${i}`, name: `Test Resident ${i}` }));
// Deterministic fill covering below / ok / over cases.
function fixtureSchedule() {
  const s = {}; let k = 0;
  for (const r of residents) s[r.id] = {};
  dates.forEach((ds, di) => residents.forEach((r, ri) => {
    if ((ri + di) % 3 === 0) return;
    s[r.id][ds] = SHIFTS[(k++ * 7 + ri) % SHIFTS.length].id;
  }));
  return s;
}

describe('AreaCoverageMap', () => {
  it('renders heat-map, summary and legend; switches to single-day view', () => {
    const schedule = fixtureSchedule();
    host = document.createElement('div'); document.body.appendChild(host);
    root = createRoot(host);
    act(() => root.render(<AreaCoverageMap dates={dates} schedule={schedule} coverage={{}} ayConf={{}} residents={residents} defaultOpen />));
    expect(host.textContent).toMatch(/Below minimum|Every area meets its minimum/);
    expect(host.textContent).toMatch(/Not staffed by residents/);
    expect(host.querySelectorAll('[data-acm-cell]').length).toBeGreaterThan(0);
    const label = host.querySelector('[data-acm-cell]').getAttribute('aria-label');
    expect(label).toMatch(/^(POD|PED|FLEX|MT|TRAUMA), \w{3} \d+: \d+ of min \d+/);
    const dayBtn = [...host.querySelectorAll('button')].find(b => /Single day/i.test(b.textContent));
    act(() => { dayBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(host.querySelector('[data-acm-day-list]')).not.toBeNull();
  });

  it('model totals agree with computeCoverageByDate on the fixture', () => {
    const schedule = fixtureSchedule();
    const old = computeCoverageByDate(dates, schedule, {}, residents, {});
    const m = buildAreaCoverageMap({ dates, schedule, coverage: {}, ayConf: {}, residents });
    for (const ds of dates) {
      let filled = 0, minTotal = 0, below = 0, over = 0;
      for (const a of m.areas) for (const b of m.bands) {
        const c = m.cells[a][ds][b];
        filled += c.filled; minTotal += c.min; below += c.below; over += c.over;
      }
      expect(filled).toBe(old[ds].filled);
      expect(minTotal).toBe(old[ds].minTotal);
      let oBelow = 0, oOver = 0;
      for (const sh of Object.values(old[ds].perShift)) {
        oBelow += Math.max(0, sh.min - sh.count); oOver += Math.max(0, sh.count - sh.max);
      }
      expect(below).toBe(oBelow);
      expect(over).toBe(oOver);
    }
  });
});
