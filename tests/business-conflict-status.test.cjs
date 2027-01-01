const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {PGlite}=require('@electric-sql/pglite');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const order=require('../supabase/migration-order.json');
const read=f=>readFileSync(join(__dirname,'..',f),'utf8');

test('010 accepts verified clean and production predecessors, preserves data/ACL and returns business conflicts as PT409',async t=>{
  const db=new PGlite(); t.after(()=>db.close());
  await db.exec(read('tests/fixtures/budget-auth.sql'));
  await db.exec('CREATE ROLE service_role NOLOGIN');
  const migration='supabase/migrations/010_business_conflict_status.sql';
  const index=order.indexOf(migration);
  assert.ok(index>=0);
  for(const name of order.slice(0,index))await db.exec(read(name));
  const A='00000000-0000-0000-0000-000000000010',B='00000000-0000-0000-0000-000000000020';
  const user='00000000-0000-0000-0000-000000000001',foreign='00000000-0000-0000-0000-000000000002';
  await db.query("INSERT INTO households(id,name) VALUES($1,'A'),($2,'B')",[A,B]);
  await db.query("INSERT INTO household_members VALUES($1,$2,'owner'),($3,$4,'owner')",[A,user,B,foreign]);
  await db.query("INSERT INTO months(household_id,year,month,half,income) VALUES($1,2027,1,1,100),($2,2027,1,1,200)",[A,B]);
  await db.query("INSERT INTO budget_pots_private.cutovers(household_id,cutoff) VALUES($1,'2026-12-10')",[A]);
  await db.query("INSERT INTO budget_pots_private.goals(household_id,id,title,balance,target) VALUES($1,1,'Goal',44,200)",[A]);
  const as=async u=>{await db.exec('RESET ROLE; SET ROLE authenticated');await db.query("SELECT set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:u})]);};
  const mutate=(house,operation,payload,request=randomUUID())=>db.query('SELECT public.budget_mutate($1,$2,$3,$4) v',[house,request,operation,payload]);
  await as(user);
  const successful=randomUUID();
  await mutate(A,'update_month',{month_id:1,expected_revision:1,income:120},successful);
  await assert.rejects(mutate(A,'update_month',{month_id:1,expected_revision:1,income:999}),{code:'40001',message:'revision_conflict'});
  await assert.rejects(mutate(A,'create_backlog',{category:'removed'}),{code:'40001',message:'revision_conflict'});
  await db.exec('RESET ROLE');
  const fn=['public.budget_mutate(uuid,uuid,text,jsonb)','budget_private.require_current_category()','public.budget_close_sprint(uuid,uuid,jsonb)'];
  const capture=async()=>Promise.all(fn.map(async signature=>(await db.query("SELECT md5(prosrc) hash,pg_get_functiondef(oid) definition,to_jsonb(p)-'prosrc' meta FROM pg_proc p WHERE oid=$1::regprocedure",[signature])).rows[0]));
  const snapshot=async()=>{
    const result={};
    const tables=(await db.query("SELECT schemaname,tablename FROM pg_tables WHERE schemaname='public' OR schemaname LIKE 'budget_%' ORDER BY schemaname,tablename")).rows;
    for(const {schemaname,tablename} of tables){
      assert.match(schemaname,/^[a-z_]+$/);assert.match(tablename,/^[a-z_]+$/);
      result[schemaname+'.'+tablename]=(await db.query('SELECT to_jsonb(t) row FROM '+schemaname+'.'+tablename+' t ORDER BY to_jsonb(t)::text')).rows;
    }
    return result;
  };
  const clean=await capture(),data=await snapshot();
  // A drift in the last function must roll back earlier replacements as well.
  await db.exec(clean[2].definition.replace("ERRCODE='40001'","ERRCODE='P0001'"));
  await assert.rejects(db.exec(read(migration)),/Unexpected Budget conflict function/);
  await db.exec('ROLLBACK');
  const rejected=await capture();
  assert.deepEqual(rejected.slice(0,2),clean.slice(0,2));
  await db.exec(clean[2].definition);
  assert.deepEqual(await capture(),clean);
  // Fresh install path: all three change, every other function attribute and data stays put.
  await db.exec(read(migration));
  const fixed=await capture();
  assert.deepEqual(fixed.map(f=>f.hash),['7fe0660ec8f89010b9f8d84845bfcdb3','d1d6dc286a11bdb69f53e8722ab933bc','e4e7ddeb46b2d2ace82a483825b0f96a']);
  assert.deepEqual(fixed.map(f=>f.meta),clean.map(f=>f.meta));
  assert.deepEqual(await snapshot(),data);
  // Current production already has the first two corrected; only closure needs a patch.
  await db.exec(fixed[0].definition.replace('transferred END,\n','transferred END,\r\n'));
  await db.exec(fixed[1].definition.replaceAll('\n','\r\n'));
  await db.exec(clean[2].definition);
  const productionLike=await capture();
  assert.deepEqual(productionLike.slice(0,2).map(f=>f.hash),['7abea55c8f32bd2e0a4296cf9be80804','b066ed5dede1b200169f0bdc857c52c0']);
  await db.exec(read(migration));
  const converged=await capture();
  assert.deepEqual(converged,[...productionLike.slice(0,2),fixed[2]]);
  await db.exec(read(migration)); // exact already-fixed predecessor is harmless
  assert.deepEqual(await capture(),converged);
  await as(user);
  await assert.rejects(mutate(A,'update_month',{month_id:1,expected_revision:1,income:999}),{code:'PT409',message:'revision_conflict'});
  await assert.rejects(mutate(A,'create_backlog',{category:'removed'}),{code:'PT409',message:'revision_conflict'});
  await assert.rejects(mutate(B,'update_month',{month_id:2,expected_revision:1,income:999}),{code:'42501',message:'not_member'});
  await mutate(A,'update_month',{month_id:1,expected_revision:1,income:120},successful);
  await db.exec('RESET ROLE; SET ROLE anon');
  await assert.rejects(mutate(A,'update_month',{month_id:1,expected_revision:2,income:500}),{code:'42501'});
  await db.exec('RESET ROLE');
  assert.deepEqual(await snapshot(),data);
});
