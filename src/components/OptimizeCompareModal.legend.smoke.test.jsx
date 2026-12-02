// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, afterEach } from 'vitest';
import OptimizeCompareModal from './OptimizeCompareModal.jsx';
import { compareQuality, QUALITY_HELP, fairnessBreakdown } from '../lib/optimizeFlow.js';
import { FAIRNESS_AXIS_WEIGHTS } from '../lib/scheduleQuality.js';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const summary = { errors: 1, blockingWarnings: 2, belowMin: 3, aboveMax: 0, quality: [4, 5, 6, 7.5] };
const better = { errors: 0, blockingWarnings: 2, belowMin: 1, aboveMax: 0, quality: [1, 5, 7, 6] };
const rows = compareQuality(summary, better);

let root, host;
afterEach(() => { if (root) act(() => root.unmount()); host?.remove(); root = host = null; });
function mount() {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(<OptimizeCompareModal open machineName="Mac" rows={rows} diff={{ added: [], removed: [], changed: [], kept: 0, total: 0 }} />));
}
const click = el => act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })); });

describe('QUALITY_HELP', () => {
  it('covers every row key compareQuality emits', () => {
    expect(rows.map(r => r.key)).toEqual(['errors', 'blockingWarnings', 'belowMin', 'aboveMax', 'quality0', 'quality1', 'quality2', 'quality3']);
    for (const r of rows) expect(typeof QUALITY_HELP[r.key]).toBe('string');
  });
  it('fairness breakdown lists every scored axis with its live weight', () => {
    const b = fairnessBreakdown();
    expect(b.map(x => x.key).sort()).toEqual(Object.keys(FAIRNESS_AXIS_WEIGHTS).sort());
    for (const x of b) { expect(x.weight).toBe(FAIRNESS_AXIS_WEIGHTS[x.key]); expect(x.text.length).toBeGreaterThan(x.key.length); }
  });
});

describe('score legend in the review window', () => {
  it('toggles row help with aria-expanded', () => {
    mount();
    const t = host.querySelector('[data-testid="help-toggle-errors"]');
    expect(t.getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelector('[data-testid="help-errors"]')).toBeNull();
    click(t);
    expect(t.getAttribute('aria-expanded')).toBe('true');
    expect(host.querySelector('[data-testid="help-errors"]').textContent).toContain(QUALITY_HELP.errors);
    click(t);
    expect(host.querySelector('[data-testid="help-errors"]')).toBeNull();
  });
  it('fairness help shows points-per-unit breakdown', () => {
    mount();
    click(host.querySelector('[data-testid="help-toggle-quality3"]'));
    const items = [...host.querySelectorAll('[data-testid="fairness-breakdown"] li')].map(l => l.textContent);
    expect(items.length).toBe(Object.keys(FAIRNESS_AXIS_WEIGHTS).length);
    expect(items.some(t => /10 points per unit/.test(t))).toBe(true);
    expect(items.some(t => /0\.5 points per unit/.test(t))).toBe(true);
  });
  it('reading guide collapses and expands', () => {
    mount();
    const g = host.querySelector('[data-testid="guide-toggle"]');
    expect(host.querySelector('[data-testid="reading-guide"]')).toBeNull();
    click(g);
    expect(g.getAttribute('aria-expanded')).toBe('true');
    expect(host.querySelector('[data-testid="reading-guide"]').textContent).toContain('Lower is better');
  });
  it('keeps table and Accept/Discard', () => {
    mount();
    expect(host.querySelectorAll('tbody tr[data-better]').length).toBe(8);
    const labels = [...host.querySelectorAll('button')].map(b => b.textContent);
    expect(labels).toContain('Accept');
    expect(labels).toContain('Discard');
  });
});
