// Generate offline. Apply only to the baseline ending at member-sprint-links.
const fs = require('node:fs');
const path = require('node:path');
const order = require('../supabase/migration-order.json');
const assert = require('node:assert/strict');
const start = order.indexOf('api/forecast/member-sprint-links.sql');
assert.ok(start >= 0);
const upgrade = order.slice(start + 1, order.indexOf('supabase/migrations/006_forecast_scale.sql') + 1);
assert.deepEqual(upgrade.map(file => path.basename(file)), [
  '004_member_snapshot.sql', '005_household_history.sql', '006_forecast_scale.sql'
]);

// Fingerprints of Budget function sources and signatures on clean PostgreSQL 17.
// Fail closed on a different predecessor, partial upgrade or repeated execution.
function guard(expected) {
  return `DO $guard$
BEGIN
  IF (select md5(string_agg(nspname||proname||pg_get_function_identity_arguments(p.oid)||prosrc||prosecdef::text||provolatile::text,chr(10)
    order by nspname collate "C",proname collate "C",pg_get_function_identity_arguments(p.oid) collate "C"))
    from pg_proc p join pg_namespace n on n.oid=pronamespace
    where nspname like 'budget%' or (nspname='public' and proname like 'budget%'))
    IS DISTINCT FROM '${expected}' THEN
    RAISE EXCEPTION 'Unexpected Budget function definitions. Stop and compare schema.';
  END IF;
END $guard$;`;
}
const body = upgrade.map(file => {
  const sql = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  assert.equal(sql.match(/^(BEGIN|COMMIT);/gm)?.join(' '), 'BEGIN; COMMIT;');
  return '-- ' + file + '\n' + sql.replace(/^BEGIN;/m, '').replace(/COMMIT;\s*$/, '');
});
console.log(['BEGIN;', "SET LOCAL lock_timeout='4s';",
  'SELECT pg_advisory_xact_lock(847214006);',
  guard('9fa75c3cbda689a64b8e2172a3c31edf'), ...body,
  guard('4b34a19050df8a963a99a050577a3244'), 'COMMIT;'].join('\n'));
