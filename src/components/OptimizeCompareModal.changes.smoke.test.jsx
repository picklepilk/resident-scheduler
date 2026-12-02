// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, afterEach } from 'vitest';
import OptimizeCompareModal from './OptimizeCompareModal.jsx';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const diff = {
  removed: [{ residentId: 'b', date: '2026-07-03', shiftId: 'POD-D' }],
  added: [{ residentId: 'a', date: '2026-07-01', shiftId: 'PED-D' }],
  changed: [{ residentId: 'a', date: '2026-07-03', from: 'POD-D', to: 'POD-N' }],
  kept: 5, total: 7,
};
const names = { a: 'Resident A', b: 'Resident B' };

let root, host;
afterEach(() => { if (root) act(() => root.unmount()); host?.remove(); root = host = null; });

function mount(props = {}) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(<OptimizeCompareModal open machineName="Mac" rows={[]} diff={diff}
    residentName={id => names[id] || id} shiftLabel={id => `L:${id}`} shiftClass={id => `cls-${id}`} {...props} />));
}
const btn = label => [...host.querySelectorAll('[aria-label="Show shifts"] button')].find(b => b.textContent === label);

describe('OptimizeCompareModal changes grid', () => {
  it('shows summary line and day headers', () => {
    mount();
    expect(host.querySelector('[data-testid="changes-summary"]').textContent).toBe('3 changes · 2 residents · 2 days');
    const heads = [...host.querySelectorAll('[data-testid="changes-grid"] thead th')].map(t => t.textContent);
    expect(heads).toEqual(['Resident', 'Wed 1', 'Fri 3']);
  });
  it('defaults to Both with struck old and new shift', () => {
    mount();
    expect(btn('Both').getAttribute('aria-pressed')).toBe('true');
    expect(btn('Before').getAttribute('aria-pressed')).toBe('false');
    expect(host.querySelectorAll('s[data-testid="cell-from"]').length).toBe(3);
    expect(host.textContent).toContain('L:POD-N');
  });
  it('Before and After toggles switch cell content', () => {
    mount();
    act(() => btn('Before').click());
    const grid = host.querySelector('[data-testid="changes-grid"]');
    expect(btn('Before').getAttribute('aria-pressed')).toBe('true');
    expect(grid.querySelector('s')).toBeNull();
    expect(grid.textContent).toContain('L:POD-D');
    expect(grid.textContent).not.toContain('L:POD-N');
    act(() => btn('After').click());
    expect(grid.textContent).toContain('L:POD-N');
    expect(grid.textContent).not.toContain('L:POD-D');
    expect(grid.querySelector('.cls-POD-N')).not.toBeNull();
  });
  it('respects residentOrder and omits grid when no changes', () => {
    mount({ residentOrder: ['b', 'a'] });
    const rows = [...host.querySelectorAll('tbody th[scope="row"]')].map(t => t.textContent);
    expect(rows).toEqual(['Resident B', 'Resident A']);
    act(() => root.unmount()); host.remove();
    mount({ diff: { added: [], removed: [], changed: [], kept: 1, total: 1 } });
    expect(host.querySelector('[data-testid="changes-grid"]')).toBeNull();
  });
});
