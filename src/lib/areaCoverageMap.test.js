import { describe, it, expect } from 'vitest';
import { buildAreaCoverageMap, bandForShift, summarizeAreaCoverage, AREAS } from './areaCoverageMap.js';
import { SHIFTS } from './shifts.js';

const TUE = '2026-08-18', WED = '2026-08-19';
const sched = (...pairs) => {
  const s = {};
  pairs.forEach(([id, ds, sid]) => { (s[id] ||= {})[ds] = sid; });
  return s;
};
const place = (ds, sid, n) => Array.from({ length: n }, (_, i) => [`R${sid}${i}`, ds, sid]);
const build = (dates, pairs, extra = {}) =>
  buildAreaCoverageMap({ dates, schedule: sched(...pairs), coverage: {}, ayConf: {}, ...extra });

describe('bandForShift', () => {
  it('maps every catalog shift into a band, 12h ids to Day/Night, PED-S to Eve', () => {
    for (const s of SHIFTS) expect(['Day', 'Eve', 'Night']).toContain(bandForShift(s.id));
    expect(bandForShift('POD-D12')).toBe('Day');
    expect(bandForShift('POD-N12')).toBe('Night');
    expect(bandForShift('FLEX-D12')).toBe('Day');
    expect(bandForShift('PED-S')).toBe('Eve');
    expect(bandForShift('PED-N')).toBe('Night');
    expect(bandForShift('TRAUMA-N')).toBe('Night');
    expect(bandForShift('FLEX-E')).toBe('Eve');
  });
});

describe('buildAreaCoverageMap statuses', () => {
  it('below / ok / full / over for POD Day (min 2, max 3)', () => {
    const st = (n) => build([TUE], place(TUE, 'POD-D', n)).cells.POD[TUE].Day;
    expect(st(1)).toMatchObject({ filled: 1, min: 2, max: 3, status: 'below', below: 1 });
    expect(st(2).status).toBe('ok');
    expect(st(3).status).toBe('full');
    expect(st(4)).toMatchObject({ status: 'over', over: 1 });
  });

  it('an empty schedule leaves POD Day below by 2 and counts it in block totals', () => {
    const m = build([TUE], []);
    expect(m.cells.POD[TUE].Day.status).toBe('below');
    expect(m.totals.POD.belowSlots).toBe(6);
    expect(m.days.POD[TUE].status).toBe('below');
    expect(m.belowSlots).toBeGreaterThan(6);
  });

  it('Wednesday override: POD Day min is 1', () => {
    const m = build([WED], place(WED, 'POD-D', 1));
    expect(m.cells.POD[WED].Day).toMatchObject({ min: 1, max: 3, status: 'ok' });
  });

  it('TRAUMA is weekday-only: Tue has Day only, Wed has neither (status none)', () => {
    const m = build([TUE, WED], []);
    expect(m.cells.TRAUMA[TUE].Day.status).toBe('below');
    expect(m.cells.TRAUMA[TUE].Night.status).toBe('none');
    expect(m.cells.TRAUMA[WED].Day.status).toBe('none');
    expect(m.cells.TRAUMA[WED].Night.status).toBe('none');
    expect(m.days.TRAUMA[WED].status).toBe('none');
  });

  it('best-effort shift with min 0 is ok when empty (PED Night)', () => {
    const m = build([TUE], []);
    expect(m.cells.PED[TUE].Night).toMatchObject({ min: 0, status: 'ok' });
  });

  it('12h window replaces POD normal shifts: D12 lands in Day, N12 in Night', () => {
    const ayConf = { twelveHourWindows: [{ start: WED, end: WED, areas: ['POD'] }] };
    const pairs = [...place(WED, 'POD-D12', 2), ...place(WED, 'POD-N12', 1)];
    const m = build([WED], pairs, { ayConf });
    const c = m.cells.POD[WED];
    expect(c.Day).toMatchObject({ filled: 2, status: 'ok' });
    expect(c.Day.shifts.find(s => s.id === 'POD-D')).toMatchObject({ min: 0, max: 0 });
    expect(c.Day.shifts.find(s => s.id === 'POD-D12')).toMatchObject({ count: 2, min: 2 });
    expect(c.Eve.status).toBe('none');
    expect(c.Night).toMatchObject({ filled: 1, min: 2, status: 'below' });
  });

  it('day aggregate takes the worst band; summary text lists areas below minimum', () => {
    const m = build([TUE], [...place(TUE, 'POD-D', 3), ...place(TUE, 'POD-E', 3)]);
    expect(m.days.POD[TUE].status).toBe('below');
    expect(summarizeAreaCoverage(m)).toMatch(/^Below minimum: .*POD 2 slots/);
    const ok = buildAreaCoverageMap({ dates: [], schedule: {}, coverage: {}, ayConf: {} });
    expect(summarizeAreaCoverage(ok)).toBe('Every area meets its minimum');
    expect(ok.areas).toEqual(AREAS);
  });

  it('residents option restricts counting to the listed residents', () => {
    const pairs = place(TUE, 'POD-D', 3);
    const m = build([TUE], pairs, { residents: [{ id: pairs[0][0] }] });
    expect(m.cells.POD[TUE].Day.filled).toBe(1);
  });
});
