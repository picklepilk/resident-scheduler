// @vitest-environment jsdom
// Render smoke test: mounts the root ResidentScheduler component with a small placeholder roster and
// schedule (localStorage-seeded, dev/unauthenticated, no Supabase) and clicks through every sidebar tab,
// asserting each renders without throwing. Lives under src/walkthrough/ only because vitest.config.js
// includes that glob; src/lib must never import ResidentScheduler.jsx.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
// vitest.config.js has no react plugin, so esbuild uses the classic JSX transform (React.createElement);
// some .jsx files (e.g. WalkthroughRoot) rely on Vite's automatic runtime and do not import React.
globalThis.React = React;

// ── jsdom gaps ──
beforeAll(() => {
  // Node's own (experimental) localStorage global can shadow jsdom's and be unusable: install a Map-backed one.
  const store = new Map();
  const mem = {
    getItem: (k) => (store.has(String(k)) ? store.get(String(k)) : null),
    setItem: (k, v) => { store.set(String(k), String(v)); },
    removeItem: (k) => { store.delete(String(k)); },
    clear: () => store.clear(),
    key: (i) => [...store.keys()][i] ?? null,
    get length() { return store.size; },
  };
  Object.defineProperty(globalThis, 'localStorage', { value: mem, configurable: true, writable: true });
  Object.defineProperty(window, 'localStorage', { value: mem, configurable: true, writable: true });
  window.matchMedia = window.matchMedia || ((q) => ({
    matches: false, media: q, onchange: null,
    addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return false; },
  }));
  globalThis.ResizeObserver = globalThis.ResizeObserver || class { observe() {} unobserve() {} disconnect() {} };
  globalThis.IntersectionObserver = globalThis.IntersectionObserver || class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } };
  globalThis.Worker = class { postMessage() {} terminate() {} addEventListener() {} removeEventListener() {} };
  globalThis.fetch = () => Promise.reject(new Error('network disabled in smoke test'));
  window.scrollTo = () => {};
  Element.prototype.scrollTo = Element.prototype.scrollTo || (() => {});
  Element.prototype.scrollBy = Element.prototype.scrollBy || (() => {});
  Element.prototype.scrollIntoView = Element.prototype.scrollIntoView || (() => {});
  HTMLCanvasElement.prototype.getContext = () => null;
  URL.createObjectURL = URL.createObjectURL || (() => 'blob:stub');
  URL.revokeObjectURL = URL.revokeObjectURL || (() => {});
});

// ── placeholder data ──
const START = '2026-07-06'; // Monday
const dates = Array.from({ length: 28 }, (_, i) => {
  const d = new Date(Date.UTC(2026, 6, 6 + i));
  return d.toISOString().slice(0, 10);
});
const END = dates[dates.length - 1];
const roster = ['A', 'B', 'C', 'D', 'E', 'F'].map((L, i) => ({
  id: `r_${L}`, firstName: 'Resident', lastName: L, category: 'EM_HOME', pgy: (i % 3) + 1,
  blockType: 'EM', chiefRole: null, approvedDatesOff: [], vacationDates: [], jeopardyDates: [],
  jcPresentDates: [], grLectureDates: [],
}));
const schedule = {};
roster.forEach((r, ri) => {
  schedule[r.id] = {};
  dates.forEach((ds, di) => { if ((di + ri) % 3 === 0) schedule[r.id][ds] = ri % 2 ? 'POD-D' : 'FLEX-D'; });
});
const block = {
  id: 'blk_smoke', name: 'Smoke Block', academicYear: 'AY26/27', startDate: START, endDate: END,
  emBlockAssignments: Object.fromEntries(roster.map(r => [r.id, { blockType: 'EM', isChief: false }])),
  offServiceResidents: [], schedule,
  specialDays: { codeBlueDays: [], advocacyDays: [], procDays: [], anesDays: [] },
  conferences: { acepStart: '', acepEnd: '', iteDate: '', aaemStart: '', aaemEnd: '', saemStart: '', saemEnd: '' },
  jeopardySchedule: { pgy1: {}, pgy2: {}, pgy3: {} }, metroJeopardyRanges: [],
};

const TAB_LABELS = ['Dashboard', 'EM Residents', 'Off-Service', 'Shift Matrix', 'Schedule', 'Rules',
  'Rule questions', 'Validation', 'Coverage', 'Jeopardy', 'Requests', 'Settings', "What's New", 'User Guide'];

let container, root, ResidentScheduler, errSpy;

async function mount() {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => { root.render(React.createElement(ResidentScheduler)); });
}

beforeEach(async () => {
  localStorage.clear();
  localStorage.setItem('res_em_roster', JSON.stringify(roster));
  localStorage.setItem('res_current_block', JSON.stringify(block));
  errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  ({ default: ResidentScheduler } = await import('../ResidentScheduler.jsx'));
});

afterEach(async () => {
  await act(async () => { root?.unmount(); });
  container?.remove();
  errSpy.mockRestore();
});

function findTab(label) {
  const nodes = [...container.querySelectorAll('[role="button"], button, a')];
  return nodes.find(n => n.textContent.trim().startsWith(label) && n.closest('aside, nav')) || null;
}

describe('ResidentScheduler render smoke', () => {
  it('mounts the root (Dashboard tab) without throwing', async () => {
    await mount();
    expect(container.innerHTML.length).toBeGreaterThan(500);
    expect(container.textContent).not.toContain('Something went wrong');
  });

  for (const label of TAB_LABELS) {
    it(`renders tab "${label}" without throwing`, async () => {
      await mount();
      const el = findTab(label);
      expect(el, `sidebar entry for ${label}`).not.toBeNull();
      const before = container.querySelector('main')?.innerHTML;
      await act(async () => { el.click(); });
      if (label !== 'Dashboard') expect(container.querySelector('main')?.innerHTML).not.toBe(before);
      await act(async () => { await new Promise(r => setTimeout(r, 20)); });
      expect(container.querySelector('main')?.innerHTML.length ?? 0).toBeGreaterThan(0);
      const crashed = errSpy.mock.calls.some(c => String(c[0]).includes('The above error occurred') || String(c[0]).includes('Uncaught'));
      expect(crashed).toBe(false);
    });
  }
});
