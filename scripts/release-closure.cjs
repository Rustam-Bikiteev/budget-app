// Offline guarded upgrade from the verified 006 baseline; no network or data writes.
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const sql=fs.readFileSync(path.join(__dirname,'..','supabase/migrations/007_sprint_closure.sql'),'utf8');
assert.equal(sql.match(/^(BEGIN|COMMIT);/gm)?.join(' '),'BEGIN; COMMIT;');
const guard=expected=>`DO $guard$
BEGIN
 IF (select md5(string_agg(nspname||proname||pg_get_function_identity_arguments(p.oid)||prosrc||prosecdef::text||provolatile::text,chr(10)
 order by nspname collate "C",proname collate "C",pg_get_function_identity_arguments(p.oid) collate "C"))
 from pg_proc p join pg_namespace n on n.oid=pronamespace
 where nspname like 'budget%' or (nspname='public' and proname like 'budget%'))
 IS DISTINCT FROM '${expected}' THEN
 RAISE EXCEPTION 'Unexpected Budget function definitions. Stop and compare schema.';
 END IF;
END $guard$;`;
console.log(['BEGIN;',"SET LOCAL lock_timeout='4s';",'SELECT pg_advisory_xact_lock(847214007);',
 guard('4b34a19050df8a963a99a050577a3244'),sql.replace(/^BEGIN;/m,'').replace(/COMMIT;\s*$/,''),
 guard('d02e663490798713b9684b3ff2abae55'),'COMMIT;'].join('\n'));
