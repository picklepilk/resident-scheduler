// @vitest-environment jsdom
// JSON backup: gaps not covered by backupRoundTrip.test.js (all 10 keys populated, per-key wrong types, partial backups,
// idempotence across a remount, nested ayData/blocks_history fields). Same harness as backupRoundTrip.test.js.
// (original header) JSON backup export -> import round trip, driven through the real Settings tab (the export/import logic
// lives inline in ResidentScheduler.jsx's SettingsTab; src/lib must never import that file, so this test
// sits under src/walkthrough/ like the render smoke test). Placeholder data only. Dev/unauthenticated, no
// Supabase: import writes localStorage then calls window.location.reload (jsdom: "not implemented", swallowed).
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.React = React;

import { BACKUP_KEY_SHAPES } from '../lib/backupShape.js';

const LS_KEYS = ['res_em_roster', 'res_current_block', 'res_blocks_history', 'res_eligibility_overrides', 'res_ay_data',
  'res_app_settings', 'res_day_rules', 'res_coverage', 'res_tab_order', 'res_import_log'];
const DEVICE_LOCAL = ['res_dark_mode', 'res_demo_mode', 'res_whats_new_seen', 'res_ui_prefs'];

let blobs = [];
beforeAll(() => {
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
  globalThis.fetch = () => Promise.reject(new Error('network disabled in test'));
  window.scrollTo = () => {};
  Element.prototype.scrollTo = Element.prototype.scrollTo || (() => {});
  Element.prototype.scrollBy = Element.prototype.scrollBy || (() => {});
  Element.prototype.scrollIntoView = Element.prototype.scrollIntoView || (() => {});
  HTMLCanvasElement.prototype.getContext = () => null;
  URL.createObjectURL = (b) => { blobs.push(b); return 'blob:stub'; };
  URL.revokeObjectURL = () => {};
  HTMLAnchorElement.prototype.click = function () {}; // no navigation on the download anchor
});


const D = Array.from({ length: 14 }, (_, i) => new Date(Date.UTC(2026, 6, 6 + i)).toISOString().slice(0, 10));
const roster = ['A', 'B'].map((L, i) => ({
  id: `r_${L}`, firstName: 'Resident', lastName: L, category: 'EM_HOME', pgy: i + 1, blockType: 'EM', chiefRole: null,
  approvedDatesOff: [], vacationDates: [], jeopardyDates: [], jcPresentDates: [], grLectureDates: [],
}));
const mkBlock = (id, published) => ({
  id, name: `Block ${id}`, academicYear: 'AY26/27', startDate: D[0], endDate: D[13],
  emBlockAssignments: { r_A: { blockType: 'EM', isChief: false }, r_B: { blockType: 'EM', isChief: false } },
  offServiceResidents: [], schedule: { r_A: { [D[0]]: 'POD-D' }, r_B: { [D[1]]: 'POD-N' } },
  specialDays: { codeBlueDays: [], advocacyDays: [], procDays: [], anesDays: [] },
  conferences: { acepStart: '', acepEnd: '', iteDate: '', aaemStart: '', aaemEnd: '', saemStart: '', saemEnd: '' },
  jeopardySchedule: { pgy1: {}, pgy2: {}, pgy3: {} }, metroJeopardyRanges: [],
  handOverrides: { r_A: { [D[2]]: 'POD-N' } }, issueAcks: { k1: true }, published,
});
const AY_DATA = { 'AY26/27': {
  rotations: [{ id: 'rot1', residentId: 'r_A', name: 'Placeholder Rotation', startDate: D[0], endDate: D[13] }],
  twelveHourWindows: [{ id: 'w1', start: D[0], end: D[6] }],
} };
const FULL = {
  res_em_roster: roster,
  res_current_block: mkBlock('cur', false),
  res_blocks_history: [mkBlock('h1', true), mkBlock('h2', false)],
  res_eligibility_overrides: { added: { 'POD-D': ['r_A'] }, removed: {} },
  res_ay_data: AY_DATA,
  res_app_settings: { jeopardyLog: [{ id: 'jl1', residentId: 'r_A', date: D[3], note: 'placeholder' }], marker: 'full' },
  res_day_rules: {},
  res_coverage: {},
  res_tab_order: ['schedule', 'settings'],
  res_import_log: [{ at: '2026-07-01T00:00:00.000Z', kind: 'placeholder' }],
};

let container, root, ResidentScheduler, errSpy;
async function mount() {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => { root.render(React.createElement(ResidentScheduler)); });
  const tab = [...container.querySelectorAll('[role="button"], button, a')]
    .find(n => n.textContent.trim().startsWith('Settings') && n.closest('aside, nav'));
  await act(async () => { tab.click(); });
}
async function unmount() { await act(async () => { root?.unmount(); }); container?.remove(); }
const btn = (label) => [...container.querySelectorAll('button')].find(b => b.textContent.includes(label));
const readBlob = (b) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsText(b); });
async function exportDoc() {
  blobs = [];
  await act(async () => { btn('Export Backup').click(); });
  expect(blobs.length).toBe(1);
  return JSON.parse(await readBlob(blobs[0]));
}
async function importText(text) {
  const input = container.querySelector('input[type="file"][accept*="json"]');
  const file = new File([text], 'backup.json', { type: 'application/json' });
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise(r => setTimeout(r, 60));
  });
}
const ls = (k) => localStorage.getItem(k);
const snapAll = () => Object.fromEntries(LS_KEYS.map(k => [k, ls(k)]));

beforeEach(async () => {
  localStorage.clear();
  for (const [k, v] of Object.entries(FULL)) localStorage.setItem(k, JSON.stringify(v));
  for (const k of DEVICE_LOCAL) localStorage.setItem(k, JSON.stringify(k === 'res_demo_mode' ? false : 'device-value'));
  errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  ({ default: ResidentScheduler } = await import('../ResidentScheduler.jsx'));
  await mount();
});
afterEach(async () => { await unmount(); errSpy.mockRestore(); });

describe('JSON backup gaps', () => {
  it('exports all 10 populated keys with nested ayData, published flags and jeopardyLog intact', async () => {
    const doc = await exportDoc();
    expect(Object.keys(doc.data).sort()).toEqual([...LS_KEYS].sort());
    for (const k of LS_KEYS) expect(doc.data[k], k).not.toBeNull();
    expect(doc.data.res_ay_data['AY26/27'].rotations).toEqual(AY_DATA['AY26/27'].rotations);
    expect(doc.data.res_ay_data['AY26/27'].twelveHourWindows).toEqual(AY_DATA['AY26/27'].twelveHourWindows);
    expect(doc.data.res_blocks_history.map(b => b.published)).toEqual([true, false]);
    expect(doc.data.res_app_settings.jeopardyLog).toEqual(FULL.res_app_settings.jeopardyLog);
  });

  it('wipe + import restores every key byte-equal to the exported value', async () => {
    const doc = await exportDoc();
    const text = JSON.stringify(doc);
    for (const k of LS_KEYS) localStorage.removeItem(k);
    await importText(text);
    for (const k of LS_KEYS) expect(ls(k), k).toBe(JSON.stringify(doc.data[k]));
  });

  it('export -> import -> remount -> export is idempotent (same data, device-local keys untouched)', async () => {
    const doc1 = await exportDoc();
    for (const k of LS_KEYS) localStorage.removeItem(k);
    await importText(JSON.stringify(doc1));
    const dev = Object.fromEntries(DEVICE_LOCAL.map(k => [k, ls(k)]));
    await unmount();
    await mount();
    const doc2 = await exportDoc();
    expect(doc2.data).toEqual(doc1.data);
    expect(doc2.app).toBe(doc1.app);
    expect(doc2.demo).toBe(false);
    for (const k of DEVICE_LOCAL) expect(ls(k)).toBe(dev[k]);
  });

  it('partial backup (one key) replaces only that key and keeps all others', async () => {
    const before = snapAll();
    const tabs = ['settings', 'schedule'];
    await importText(JSON.stringify({ app: 'resident-scheduler', demo: false, data: { res_tab_order: tabs } }));
    expect(JSON.parse(ls('res_tab_order'))).toEqual(tabs);
    for (const k of LS_KEYS) if (k !== 'res_tab_order') expect(ls(k), k).toBe(before[k]);
  });

  it('unknown and device-local keys inside an envelope data object are ignored', async () => {
    const before = snapAll();
    const dev = Object.fromEntries(DEVICE_LOCAL.map(k => [k, ls(k)]));
    await importText(JSON.stringify({ data: {
      res_tab_order: ['a'], res_bogus: [1], res_dark_mode: 'evil', res_demo_mode: true, res_whats_new_seen: 'x', res_ui_prefs: { evil: 1 },
    } }));
    expect(JSON.parse(ls('res_tab_order'))).toEqual(['a']);
    expect(ls('res_bogus')).toBeNull();
    for (const k of ['res_dark_mode', 'res_demo_mode', 'res_whats_new_seen']) expect(ls(k), k).toBe(dev[k]);
    expect(ls('res_ui_prefs')).not.toContain('evil');
    for (const k of LS_KEYS) if (k !== 'res_tab_order') expect(ls(k), k).toBe(before[k]);
  });

  for (const k of LS_KEYS) {
    const arr = BACKUP_KEY_SHAPES[k] === 'array';
    it(`${k}: wrong-typed value skipped, good sibling key imported, local value kept`, async () => {
      const before = ls(k);
      const bad = arr ? { not: 'a list' } : ['not', 'an object'];
      const sibling = k === 'res_tab_order' ? 'res_import_log' : 'res_tab_order';
      const good = BACKUP_KEY_SHAPES[sibling] === 'array' ? ['sib'] : { sib: 1 };
      await importText(JSON.stringify({ data: { [k]: bad, [sibling]: good } }));
      expect(ls(k)).toBe(before);
      expect(JSON.parse(ls(sibling))).toEqual(good);
      expect(container.textContent).toContain('Skipped 1 item with an unexpected format');
    });
  }

  it('skipped-keys toast lists every skipped label when several are wrong', async () => {
    await importText(JSON.stringify({ data: { res_tab_order: ['ok'], res_em_roster: 5, res_coverage: [], res_import_log: 'x' } }));
    expect(container.textContent).toContain('Skipped 3 items with an unexpected format');
    for (const l of ['EM roster', 'coverage', 'import history']) expect(container.textContent).toContain(l);
  });

  it('a wrong-typed envelope data field (string/array) imports nothing', async () => {
    const before = snapAll();
    for (const data of ['str', [1, 2], 7]) await importText(JSON.stringify({ app: 'resident-scheduler', data }));
    for (const k of LS_KEYS) expect(ls(k), k).toBe(before[k]);
  });

  it('empty arrays and empty objects are valid values and do overwrite', async () => {
    await importText(JSON.stringify({ data: { res_blocks_history: [], res_ay_data: {} } }));
    expect(JSON.parse(ls('res_blocks_history'))).toEqual([]);
    expect(JSON.parse(ls('res_ay_data'))).toEqual({});
  });

  it('import preserves a published flag on history blocks verbatim', async () => {
    const hist = [mkBlock('x1', true), mkBlock('x2', false)];
    await importText(JSON.stringify({ data: { res_blocks_history: hist } }));
    expect(JSON.parse(ls('res_blocks_history')).map(b => b.published)).toEqual([true, false]);
  });
});
