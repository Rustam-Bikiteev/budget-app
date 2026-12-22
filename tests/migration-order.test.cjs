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
});
