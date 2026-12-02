// Top-level shape check for JSON backup values (Settings -> Import Backup). Pure. Only the outer type is
// checked (array vs plain object); deeper shapes are already guarded by the readers of each key.
// Expected types mirror each key's useLocalStorage default in ResidentScheduler.jsx.
// Keep in step with LS_BACKUP_KEYS there.
export const BACKUP_KEY_SHAPES = {
  res_em_roster: 'array',
  res_current_block: 'object',
  res_blocks_history: 'array',
  res_eligibility_overrides: 'object',
  res_ay_data: 'object',
  res_app_settings: 'object',
  res_day_rules: 'object',
  res_coverage: 'object',
  res_tab_order: 'array',
  res_import_log: 'array',
};

export const BACKUP_KEY_LABELS = {
  res_em_roster: 'EM roster',
  res_current_block: 'current block',
  res_blocks_history: 'saved blocks',
  res_eligibility_overrides: 'eligibility overrides',
  res_ay_data: 'academic year data',
  res_app_settings: 'app settings',
  res_day_rules: 'day rules',
  res_coverage: 'coverage',
  res_tab_order: 'tab order',
  res_import_log: 'import history',
};

export function validateBackupValue(key, value) {
  const want = BACKUP_KEY_SHAPES[key];
  if (!want) return { ok: false, reason: 'unknown key' };
  if (want === 'array') {
    return Array.isArray(value) ? { ok: true, reason: '' } : { ok: false, reason: 'expected a list' };
  }
  const isObj = value !== null && typeof value === 'object' && !Array.isArray(value);
  return isObj ? { ok: true, reason: '' } : { ok: false, reason: 'expected an object' };
}
