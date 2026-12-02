// src/lib/areaCoverageMap.js
// Pure model for the "Area coverage map": per area (POD/PED/FLEX/MT/TRAUMA) per date per time band
// (Day/Eve/Night), how many residents are placed vs the configured {min,max}. Counting matches
// ResidentScheduler's computeCoverageByDate exactly: shiftCoverageForDate (SHIFT_DOW skip + once-per-
// date 12h resolution + getCoverageFor) over the whole SHIFTS catalog, counts read from the schedule.
//
// Area comes from the SHIFTS catalog (`area` field), never from splitting ids on '-'.
//
// Band mapping (documented, see bandForShift): the midpoint of the shift's SHIFT_TIMING window
// (startH + durationH/2, hours since midnight of the start date) picks the band:
//   Day   midpoint < 15   (POD-D 11.5, FLEX-D 10.5, TRAUMA-D 12, every *-D12 12-13)
//   Eve   15 <= mid < 22  (POD-E 19.5, FLEX-E 18.5, PED-S 15.5: swing 11:00-20:00 lands in Eve)
//   Night mid >= 22       (POD/MT-N 27.5, FLEX-N 26.5, PED-N 23.5, PED-N-FM 27.5, TRAUMA-N 24, *-N12 25)
// 12h ids therefore land in Day or Night, never Eve. A shift without timing falls back to its `type`.

import { SHIFTS, SHIFT_AREAS, SHIFT_DOW, SHIFT_TIMING } from './shifts.js';
import { shiftCoverageForDate } from './coverage.js';
import { parseDate } from './dates.js';

export const BANDS = ['Day', 'Eve', 'Night'];
export const AREAS = SHIFT_AREAS;

const SHIFT_BY_ID = Object.fromEntries(SHIFTS.map(s => [s.id, s]));

export function bandForShift(shiftId) {
  const t = SHIFT_TIMING[shiftId];
  if (t) {
    const mid = t.startH + t.durationH / 2;
    return mid < 15 ? 'Day' : mid < 22 ? 'Eve' : 'Night';
  }
  const type = SHIFT_BY_ID[shiftId]?.type;
  return type === 'day' ? 'Day' : type === 'night' ? 'Night' : 'Eve';
}

// Severity for "worst status wins" aggregation.
const RANK = { none: 0, full: 1, ok: 2, over: 3, below: 4 };
export function worstStatus(a, b) { return RANK[b] > RANK[a] ? b : a; }

function statusOf({ filled, min, max, below, over }) {
  if (below > 0) return 'below';
  if (over > 0) return 'over';
  if (min === 0 && max === 0 && filled === 0) return 'none';
  if (filled >= max) return 'full';
  return 'ok';
}

function emptyCell() { return { filled: 0, min: 0, max: 0, below: 0, over: 0, shifts: [] }; }

// -> {
//   areas, bands, dates,
//   cells[area][ds][band] = { filled, min, max, below, over, status, shifts:[{id,count,min,max}] }
//   days[area][ds]        = { filled, min, max, below, over, status }   (worst band wins)
//   totals[area]          = { belowSlots, belowCells, overCells }       (block totals)
//   belowSlots            = sum of totals[*].belowSlots
// }
// `below` = sum over shifts of (min - count) where count < min; `over` likewise above max.
// `residents` (optional): only these residents' cells count (as computeCoverageByDate's allResidents);
// omitted = every key of `schedule`.
export function buildAreaCoverageMap({ dates, schedule, coverage, ayConf, residents } = {}) {
  const sched = schedule || {};
  const ids = residents ? residents.map(r => r.id) : Object.keys(sched);
  const cells = {}, days = {}, totals = {};
  for (const a of AREAS) {
    cells[a] = {}; days[a] = {};
    totals[a] = { belowSlots: 0, belowCells: 0, overCells: 0 };
  }
  for (const ds of dates || []) {
    const dow = parseDate(ds).getDay();
    const counts = new Map();
    for (const id of ids) {
      const sid = sched[id]?.[ds];
      if (sid) counts.set(sid, (counts.get(sid) || 0) + 1);
    }
    const perArea = {};
    for (const a of AREAS) perArea[a] = { Day: emptyCell(), Eve: emptyCell(), Night: emptyCell() };
    for (const cov of shiftCoverageForDate(ds, dow, coverage || {}, ayConf || {}, SHIFTS, SHIFT_DOW)) {
      const shift = SHIFT_BY_ID[cov.id];
      const cell = perArea[shift.area]?.[bandForShift(cov.id)];
      if (!cell) continue;
      const count = counts.get(cov.id) || 0;
      cell.filled += count; cell.min += cov.min; cell.max += cov.max;
      if (count < cov.min) cell.below += cov.min - count;
      if (count > cov.max) cell.over += count - cov.max;
      cell.shifts.push({ id: cov.id, count, min: cov.min, max: cov.max });
    }
    for (const a of AREAS) {
      const day = { filled: 0, min: 0, max: 0, below: 0, over: 0, status: 'none' };
      for (const b of BANDS) {
        const c = perArea[a][b];
        c.status = statusOf(c);
        day.filled += c.filled; day.min += c.min; day.max += c.max; day.below += c.below; day.over += c.over;
        day.status = worstStatus(day.status, c.status);
        if (c.below > 0) { totals[a].belowSlots += c.below; totals[a].belowCells += 1; }
        if (c.over > 0) totals[a].overCells += 1;
      }
      cells[a][ds] = perArea[a];
      days[a][ds] = day;
    }
  }
  const belowSlots = AREAS.reduce((n, a) => n + totals[a].belowSlots, 0);
  return { areas: AREAS, bands: BANDS, dates: dates || [], cells, days, totals, belowSlots };
}

// "Below minimum: POD 3 slots, FLEX 1 slot" / "Every area meets its minimum".
export function summarizeAreaCoverage(map) {
  const parts = map.areas.filter(a => map.totals[a].belowSlots > 0)
    .map(a => `${a} ${map.totals[a].belowSlots} slot${map.totals[a].belowSlots === 1 ? '' : 's'}`);
  return parts.length ? `Below minimum: ${parts.join(', ')}` : 'Every area meets its minimum';
}
