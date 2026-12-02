import { describe, it, expect } from 'vitest';
import { BACKUP_KEY_SHAPES, BACKUP_KEY_LABELS, validateBackupValue } from './backupShape.js';

const KEYS = ['res_em_roster','res_current_block','res_blocks_history','res_eligibility_overrides','res_ay_data','res_app_settings','res_day_rules','res_coverage','res_tab_order','res_import_log'];

describe('validateBackupValue', () => {
  it('covers exactly the LS_BACKUP_KEYS, each with a label', () => {
    expect(Object.keys(BACKUP_KEY_SHAPES).sort()).toEqual([...KEYS].sort());
    expect(Object.keys(BACKUP_KEY_LABELS).sort()).toEqual([...KEYS].sort());
  });
  for (const k of KEYS) {
    const arr = BACKUP_KEY_SHAPES[k] === 'array';
    it(`${k}: accepts ${arr ? 'array' : 'object'}, rejects wrong types`, () => {
      const good = arr ? [] : {};
      const bad = arr ? [{}, 'x', 5, true, null, undefined] : [[], 'x', 5, true, null, undefined];
      expect(validateBackupValue(k, good).ok).toBe(true);
      for (const b of bad) {
        const r = validateBackupValue(k, b);
        expect(r.ok).toBe(false);
        expect(r.reason).toBeTruthy();
      }
    });
  }
  it('unknown key fails', () => expect(validateBackupValue('res_bogus', {}).ok).toBe(false));
});
