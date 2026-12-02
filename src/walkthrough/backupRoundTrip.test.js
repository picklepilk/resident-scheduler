// @vitest-environment jsdom
// JSON backup export -> import round trip, driven through the real Settings tab (the export/import logic
// lives inline in ResidentScheduler.jsx's SettingsTab; src/lib must never import that file, so this test
// sits under src/walkthrough/ like the render smoke test). Placeholder data only. Dev/unauthenticated, no
// Supabase: import writes localStorage then calls window.location.reload (jsdom: "not implemented", swallowed).
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.React = React;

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

const START = '2026-07-06';
const dates = Array.from({ length: 28 }, (_, i) => new Date(Date.UTC(2026, 6, 6 + i)).toISOString().slice(0, 10));
const roster = ['A', 'B', 'C'].map((L, i) => ({
  id: `r_${L}`, firstName: 'Resident', lastName: L, category: 'EM_HOME', pgy: i + 1,
  blockType: 'EM', chiefRole: null, approvedDatesOff: [], vacationDates: [], jeopardyDates: [],
  jcPresentDates: [], grLectureDates: [],
}));
const schedule = {};
roster.forEach((r, ri) => { schedule[r.id] = {}; dates.forEach((ds, di) => { if ((di + ri) % 3 === 0) schedule[r.id][ds] = 'POD-D'; }); });
const block = {
  id: 'blk_rt', name: 'RoundTrip Block', academicYear: 'AY26/27', startDate: START, endDate: dates[27],
  emBlockAssignments: Object.fromEntries(roster.map(r => [r.id, { blockType: 'EM', isChief: false }])),
  offServiceResidents: [], schedule,
  specialDays: { codeBlueDays: [], advocacyDays: [], procDays: [], anesDays: [] },
  conferences: { acepStart: '', acepEnd: '', iteDate: '', aaemStart: '', aaemEnd: '', saemStart: '', saemEnd: '' },
  jeopardySchedule: { pgy1: {}, pgy2: {}, pgy3: {} }, metroJeopardyRanges: [],
  handOverrides: { r_A: { [dates[1]]: 'POD-N' } },
  issueAcks: { 'ack-key-1': true },
  generatedWithGaps: false,
};
const JLOG = [{ id: 'jl1', residentId: 'r_A', date: dates[2], note: 'placeholder' }];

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

const btn = (label) => [...container.querySelectorAll('button')].find(b => b.textContent.includes(label));
const fileInput = () => container.querySelector('input[type="file"][accept*="json"]');
const readBlob = (b) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsText(b); });

async function exportDoc() {
  blobs = [];
  await act(async () => { btn('Export Backup').click(); });
  expect(blobs.length).toBe(1);
  return JSON.parse(await readBlob(blobs[0]));
}

async function importText(text) {
  const input = fileInput();
  const file = new File([text], 'backup.json', { type: 'application/json' });
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise(r => setTimeout(r, 60)); // FileReader onload + async handler
  });
}

const ls = (k) => localStorage.getItem(k);

beforeEach(async () => {
  localStorage.clear();
  localStorage.setItem('res_em_roster', JSON.stringify(roster));
  localStorage.setItem('res_current_block', JSON.stringify(block));
  localStorage.setItem('res_app_settings', JSON.stringify({ jeopardyLog: JLOG }));
  for (const k of DEVICE_LOCAL) localStorage.setItem(k, JSON.stringify(k === 'res_demo_mode' ? false : 'device-value'));
  errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  ({ default: ResidentScheduler } = await import('../ResidentScheduler.jsx'));
  await mount();
});

afterEach(async () => {
  await act(async () => { root?.unmount(); });
  container?.remove();
  errSpy.mockRestore();
});

describe('JSON backup export/import', () => {
  it('export envelope has app tag, demo=false and exactly the LS_BACKUP_KEYS in data', async () => {
    const doc = await exportDoc();
    expect(doc.app).toBe('resident-scheduler');
    expect(doc.demo).toBe(false);
    expect(typeof doc.exportedAt).toBe('string');
    expect(Object.keys(doc.data).sort()).toEqual([...LS_KEYS].sort());
    for (const k of LS_KEYS) {
      const raw = ls(k);
      expect(doc.data[k]).toEqual(raw == null ? null : JSON.parse(raw));
    }
  });

  it('excludes device-local keys from the export', async () => {
    const doc = await exportDoc();
    for (const k of DEVICE_LOCAL) expect(doc.data).not.toHaveProperty(k);
    expect(JSON.stringify(doc)).not.toContain('device-value');
  });

  it('keeps snapshot optional fields and appSettings.jeopardyLog in the export', async () => {
    const doc = await exportDoc();
    expect(doc.data.res_current_block.handOverrides).toEqual(block.handOverrides);
    expect(doc.data.res_current_block.issueAcks).toEqual(block.issueAcks);
    expect(doc.data.res_app_settings.jeopardyLog).toEqual(JLOG);
  });

  it('import of an export restores identical localStorage values and leaves device-local keys alone', async () => {
    const doc = await exportDoc();
    const text = JSON.stringify(doc);
    for (const k of LS_KEYS) localStorage.removeItem(k);
    localStorage.setItem('res_dark_mode', JSON.stringify('changed-after-export'));
    await importText(text);
    for (const k of LS_KEYS) {
      if (doc.data[k] == null) expect(ls(k)).toBeNull();
      else expect(JSON.parse(ls(k))).toEqual(doc.data[k]);
    }
    const restored = JSON.parse(ls('res_current_block'));
    expect(restored.handOverrides).toEqual(block.handOverrides);
    expect(restored.issueAcks).toEqual(block.issueAcks);
    expect(JSON.parse(ls('res_app_settings')).jeopardyLog).toEqual(JLOG);
    expect(ls('res_dark_mode')).toBe(JSON.stringify('changed-after-export'));
  });

  it('accepts a bare data object (no envelope) and ignores unknown and device-local keys', async () => {
    const before = ls('res_em_roster');
    const other = [{ ...roster[0], id: 'r_Z', lastName: 'Z' }];
    await importText(JSON.stringify({ res_em_roster: other, res_dark_mode: 'evil', res_ui_prefs: { x: 1 }, res_bogus: 1 }));
    expect(JSON.parse(ls('res_em_roster'))).toEqual(other);
    expect(before).not.toBe(ls('res_em_roster'));
    expect(ls('res_dark_mode')).toBe(JSON.stringify('device-value'));
    expect(ls('res_ui_prefs')).not.toContain('"x":1'); // app normalizes its own prefs; the file's value never lands
    expect(ls('res_bogus')).toBeNull();
  });

  it('null/missing keys in the file do not overwrite existing local values', async () => {
    const before = ls('res_current_block');
    await importText(JSON.stringify({ app: 'resident-scheduler', demo: false, data: { res_em_roster: [roster[0]], res_current_block: null } }));
    expect(JSON.parse(ls('res_em_roster'))).toEqual([roster[0]]);
    expect(ls('res_current_block')).toBe(before);
  });

  it.each([
    ['non-JSON text', 'this is not json {'],
    ['empty object', '{}'],
    ['only unknown keys', JSON.stringify({ data: { res_bogus: 1, res_dark_mode: true } })],
    ['all-null data', JSON.stringify({ data: Object.fromEntries(LS_KEYS.map(k => [k, null])) })],
    ['playground backup (demo:true)', JSON.stringify({ app: 'resident-scheduler', demo: true, data: { res_em_roster: [roster[0]] } })],
  ])('rejects %s without touching localStorage or throwing', async (_n, text) => {
    const snap = Object.fromEntries([...LS_KEYS, ...DEVICE_LOCAL].map(k => [k, ls(k)]));
    await importText(text);
    for (const k of Object.keys(snap)) expect(ls(k)).toBe(snap[k]);
    expect(container.textContent).not.toContain('Something went wrong');
  });

  it('JSON null / primitive top-level does not corrupt state (caught by handler)', async () => {
    const snap = Object.fromEntries(LS_KEYS.map(k => [k, ls(k)]));
    for (const text of ['null', '42', '"str"', '[]']) await importText(text);
    for (const k of LS_KEYS) expect(ls(k)).toBe(snap[k]);
  });

  it('skips wrong-typed known keys (local value kept), imports the rest, and says which were skipped', async () => {
    const before = ls('res_em_roster');
    const settings = { jeopardyLog: JLOG, marker: 'imported' };
    await importText(JSON.stringify({ data: { res_em_roster: 'not a list', res_app_settings: settings } }));
    expect(ls('res_em_roster')).toBe(before);
    expect(JSON.parse(ls('res_app_settings'))).toEqual(settings);
    expect(container.textContent).toContain('Skipped 1 item with an unexpected format: EM roster');
  });

  it('rejects the backup when every known key has the wrong type', async () => {
    const snap = Object.fromEntries(LS_KEYS.map(k => [k, ls(k)]));
    await importText(JSON.stringify({ data: { res_em_roster: 'x', res_current_block: [1], res_app_settings: 7 } }));
    for (const k of LS_KEYS) expect(ls(k)).toBe(snap[k]);
    expect(container.textContent).toContain('Backup not imported');
  });
});
