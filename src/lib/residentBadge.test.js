import { describe, it, expect } from 'vitest';
import { residentBadge } from './residentBadge.js';
import { CATEGORIES } from './parse.js';

const EXPECT = { EM_HOME: ['EM', 'emHome'], EM_BAMC: ['BAMC', 'bamc'], PEDS: ['PEDS', 'offService'], FM: ['FM', 'offService'],
  IM: ['IM', 'offService'], NEURO: ['NEU', 'offService'], ANES: ['ANES', 'offService'], PSYCH: ['PSY', 'offService'], POD: ['POD', 'offService'] };

describe('residentBadge', () => {
  it('covers every category and PGY option', () => {
    for (const c of CATEGORIES) {
      expect(EXPECT[c.id], c.id).toBeTruthy();
      for (const pgy of c.pgyOptions) {
        expect(residentBadge({ category: c.id, pgy })).toEqual({ text: `${EXPECT[c.id][0]}${pgy}`, kind: EXPECT[c.id][1] });
      }
    }
  });
  it('examples and edge cases', () => {
    expect(residentBadge({ category: 'EM_HOME', pgy: 2 }).text).toBe('EM2');
    expect(residentBadge({ category: 'EM_BAMC', pgy: 1 }).text).toBe('BAMC1');
    expect(residentBadge({ category: 'WEIRD', pgy: 2 })).toEqual({ text: 'WEIRD2', kind: 'offService' });
    expect(residentBadge({}).text).toBe('');
    expect(residentBadge(null).text).toBe('');
  });
});
