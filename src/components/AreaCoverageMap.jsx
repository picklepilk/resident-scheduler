// Area coverage map: heat-map of POD/PED/FLEX/MT/TRAUMA coverage per day (and Day/Eve/Night band)
// for the current block, so a chief sees which physical areas fall below their minimum. Pure model
// lives in lib/areaCoverageMap.js; this only renders. Recomputes live from the props.
import React, { useMemo, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { buildAreaCoverageMap, summarizeAreaCoverage, BANDS } from '../lib/areaCoverageMap.js';
import { parseDate } from '../lib/dates.js';

const STATUS_LABEL = {
  below: 'Below minimum',
  ok: 'At minimum or between',
  full: 'At max',
  over: 'Over max',
  none: 'Not staffed by residents',
};
const LEGEND_ORDER = ['below', 'ok', 'full', 'over', 'none'];
const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function dayLabel(ds) {
  const d = parseDate(ds);
  return { wd: WEEKDAY[d.getDay()], num: d.getDate() };
}
function cellText(c) {
  return `${c.filled} of min ${c.min}${c.max !== c.min ? `, max ${c.max}` : ''}`;
}

export default function AreaCoverageMap({ dates, schedule, coverage, ayConf, residents, defaultOpen = false }) {
  const [open, setOpen] = useState(defaultOpen);
  const [mode, setMode] = useState('block');
  const [bandsOn, setBandsOn] = useState(false);
  const [pickedDay, setPickedDay] = useState(null);

  const map = useMemo(
    () => buildAreaCoverageMap({ dates, schedule, coverage, ayConf, residents }),
    [dates, schedule, coverage, ayConf, residents]
  );
  const summary = summarizeAreaCoverage(map);
  const anyBelow = map.belowSlots > 0;
  const day = pickedDay && dates.includes(pickedDay) ? pickedDay : dates[0];

  return (
    <div className="acm no-print" data-testid="area-coverage-map">
      <button type="button" className="acm-head" onClick={() => setOpen(o => !o)} aria-expanded={open}>
        <ChevronDown size={14} className={`transition-transform ${open ? '' : '-rotate-90'}`} />
        <span className="font-display uppercase text-[11px] tracking-wide">Area coverage map</span>
        <span className={`acm-summary ${anyBelow ? 'acm-summary-bad' : 'acm-summary-ok'}`}>{summary}</span>
      </button>
      {open && (
        <div className="acm-body">
          <div className="acm-toolbar">
            <div role="group" aria-label="Map scope" className="acm-seg">
              <button type="button" aria-pressed={mode === 'block'} onClick={() => setMode('block')}>Whole block</button>
              <button type="button" aria-pressed={mode === 'day'} onClick={() => setMode('day')}>Single day</button>
            </div>
            {mode === 'block' && (
              <label className="acm-check">
                <input type="checkbox" checked={bandsOn} onChange={e => setBandsOn(e.target.checked)} /> Day / Eve / Night rows
              </label>
            )}
            {mode === 'day' && (
              <select aria-label="Day" value={day} onChange={e => setPickedDay(e.target.value)} className="acm-select">
                {dates.map(ds => { const l = dayLabel(ds); return <option key={ds} value={ds}>{l.wd} {l.num} ({ds})</option>; })}
              </select>
            )}
            <ul className="acm-legend" aria-label="Legend">
              {LEGEND_ORDER.map(s => (
                <li key={s}><span className={`acm-swatch acm-${s}`} />{STATUS_LABEL[s]}</li>
              ))}
            </ul>
          </div>

          {mode === 'block' ? (
            <div className="acm-scroll">
              <table className="acm-table">
                <thead>
                  <tr>
                    <th className="acm-area acm-corner">Area</th>
                    {dates.map(ds => { const l = dayLabel(ds); return (
                      <th key={ds} className="acm-date" title={ds}><span>{l.wd}</span><b>{l.num}</b></th>
                    ); })}
                  </tr>
                </thead>
                <tbody>
                  {map.areas.map(a => (
                    <React.Fragment key={a}>
                      <tr>
                        <th className="acm-area" scope="row">
                          {a}
                          {map.totals[a].belowSlots > 0 && <span className="acm-badge" title="Slots below minimum in this block">{map.totals[a].belowSlots}</span>}
                        </th>
                        {dates.map(ds => {
                          const c = map.days[a][ds]; const l = dayLabel(ds);
                          const label = `${a}, ${l.wd} ${l.num}: ${cellText(c)}`;
                          return (
                            <td key={ds} data-acm-cell data-status={c.status} className={`acm-cell acm-${c.status}`}
                              title={`${label} (${STATUS_LABEL[c.status]})`} aria-label={`${label} (${STATUS_LABEL[c.status]})`}>
                              {c.status === 'none' ? '' : c.below > 0 ? `-${c.below}` : c.over > 0 ? `+${c.over}` : c.filled}
                            </td>
                          );
                        })}
                      </tr>
                      {bandsOn && BANDS.map(b => (
                        <tr key={b} className="acm-sub">
                          <th className="acm-area acm-subname" scope="row">{b}</th>
                          {dates.map(ds => {
                            const c = map.cells[a][ds][b]; const l = dayLabel(ds);
                            const label = `${a}, ${l.wd} ${l.num}, ${b}: ${cellText(c)}`;
                            return (
                              <td key={ds} data-acm-cell data-status={c.status} className={`acm-cell acm-${c.status}`}
                                title={`${label} (${STATUS_LABEL[c.status]})`} aria-label={`${label} (${STATUS_LABEL[c.status]})`}>
                                {c.status === 'none' ? '' : `${c.filled}/${c.min}`}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </React.Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <ul className="acm-daylist" data-acm-day-list>
              {map.areas.map(a => (
                <li key={a} className="acm-dayrow">
                  <span className="acm-dayarea">{a}</span>
                  {BANDS.map(b => {
                    const c = map.cells[a][day][b]; const l = dayLabel(day);
                    const label = `${a}, ${l.wd} ${l.num}, ${b}: ${cellText(c)}`;
                    return (
                      <span key={b} data-acm-cell data-status={c.status} className={`acm-pill acm-${c.status}`}
                        title={`${label} (${STATUS_LABEL[c.status]})`} aria-label={`${label} (${STATUS_LABEL[c.status]})`}>
                        {b[0]} {c.status === 'none' ? '-' : `${c.filled}/${c.min}`}
                      </span>
                    );
                  })}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
