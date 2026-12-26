const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const migrations=require('../supabase/migration-order.json');
const read=f=>readFileSync(join(__dirname,'..',f),'utf8');

test('canonical migration sequence upgrades a fresh database through the current release',async t=>{
  const db=new PGlite(); t.after(()=>db.close());
  await db.exec(read('tests/fixtures/budget-auth.sql'));
  await db.exec('CREATE ROLE service_role NOLOGIN');
  assert.equal(new Set(migrations).size,migrations.length);
  for(const name of migrations)await db.exec(read(name));
  const result=(await db.query("SELECT has_function_privilege('authenticated','public.budget_member_sprint_links(uuid,date,bigint)','execute') AS member,has_function_privilege('anon','public.budget_member_sprint_links(uuid,date,bigint)','execute') AS anon")).rows[0];
  assert.deepEqual(result,{member:true,anon:false});
  const readers = [
    'public.budget_member_snapshot(uuid,integer,integer,integer)',
    'public.budget_member_forecast_read(uuid)',
    'public.budget_forecast_inputs(uuid)',
    'budget_forecast_private.inputs(uuid)',
    'budget_forecast_private.annual_history(uuid,date)',
    'budget_pots_private.history_facts(uuid,date)',
    'public.budget_is_member(uuid)',
    'auth.uid()',
    'public.budget_member_sprint_links(uuid,date,bigint)',
    'public.budget_forecast_sprint(uuid,date)',
    'budget_pots_private.goals_for(uuid)',
    ...['funding_summary','contribution_summary','legacy_reserve'].flatMap(name => [
      `public.budget_pots_${name}(uuid,bigint)`,
      `budget_pots_private.member_${name}(uuid,bigint)`,
      `budget_pots_private.${name}(uuid,bigint)`,
    ]),
  ];
  for (const reader of readers) {
    const {rows} = await db.query('SELECT provolatile FROM pg_proc WHERE oid=$1::regprocedure',[reader]);
    assert.equal(rows[0].provolatile,'s',reader);
  }
  const history = await db.query(`SELECT prosecdef, rolname, rolbypassrls, rolcanlogin,
    has_function_privilege('budget_forecast_worker',p.oid,'execute') AS worker,
    has_function_privilege('authenticated',p.oid,'execute') AS member,
    has_function_privilege('anon',p.oid,'execute') AS anon,
    has_function_privilege('service_role',p.oid,'execute') AS service,
    has_function_privilege('budget_dot_snapshot_role',p.oid,'execute') AS personal
    FROM pg_proc p JOIN pg_roles r ON r.oid=p.proowner
    WHERE p.oid='budget_pots_private.history_facts(uuid,date)'::regprocedure`);
  assert.deepEqual(history.rows,[{prosecdef:true,rolname:'budget_pots_worker',rolbypassrls:false,
    rolcanlogin:false,worker:true,member:false,anon:false,service:false,personal:false}]);
  const acl = await db.query(`SELECT prosecdef,
    has_function_privilege('authenticated',oid,'execute') AS member,
    has_function_privilege('anon',oid,'execute') AS anon,
    has_function_privilege('service_role',oid,'execute') AS service
    FROM pg_proc WHERE oid=$1::regprocedure`,[readers[0]]);
  assert.deepEqual(acl.rows,[{prosecdef:false,member:true,anon:false,service:false}]);
});
