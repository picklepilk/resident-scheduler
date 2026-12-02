// Compact resident type + PGY badge for calendar chips. Pure; reuses CATEGORIES from parse.js.
// text: "EM2" (EM Home PGY-2), "BAMC1", "PEDS3", "FM1", "IM2", "NEU1", "ANES1", "PSY1", "POD1".
// kind: 'emHome' | 'bamc' | 'offService'.
import { CAT_MAP } from './parse.js';

const SHORT = { EM_HOME: 'EM', EM_BAMC: 'BAMC', NEURO: 'NEU', PSYCH: 'PSY' };

export function residentBadge(resident) {
  const cat = resident?.category;
  const pgy = resident?.pgy;
  if (!cat) return { text: '', kind: 'offService' };
  const base = SHORT[cat] || CAT_MAP[cat]?.shortLabel || String(cat);
  const kind = cat === 'EM_HOME' ? 'emHome' : cat === 'EM_BAMC' ? 'bamc' : 'offService';
  return { text: `${base}${pgy ?? ''}`, kind };
}

export const BADGE_LEGEND = 'EM2 = EM Home PGY-2 · BAMC1 = BAMC PGY-1 · off-service rotators (PEDS3, FM1, IM2, NEU1, ANES1, PSY1, POD1) have a dashed border and italic text';
