const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {tables,query,seal,unseal,verify}=require('../scripts/family-backup.cjs');
const {PGlite}=require('@electric-sql/pglite');
const migrations=require('../supabase/migration-order.json');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const read=f=>readFileSync(join(__dirname,'..',f),'utf8');

test('private backup round-trips an isolated family and rejects tampering',async t=>{
  const db=new PGlite(); t.after(()=>db.close());
  await db.exec(read('tests/fixtures/budget-auth.sql'));
  await db.exec('CREATE ROLE service_role NOLOGIN');
  for(const name of migrations)await db.exec(read(name));
  const family=randomUUID(),other=randomUUID(),user='00000000-0000-0000-0000-000000000001';
  await db.query("INSERT INTO public.households(id,name) VALUES($1,'A'),($2,'B')",[family,other]);
  await db.query("INSERT INTO public.household_members VALUES($1,$2,'owner')",[family,user]);
  await db.query("INSERT INTO public.months(household_id,year,month,half,income) VALUES($1,2027,1,1,500),($2,2027,1,1,999)",[family,other]);
  await db.query("INSERT INTO public.entries(household_id,month_id,type,category,name,planned,actual) SELECT household_id,id,'planned','general','Test',100,20 FROM public.months");
  await db.query("INSERT INTO budget_cashback_private.cards(household_id,id,owner,owner_name,bank,label,months) VALUES($1,$2,'general','Общие','Bank','','{}'),($3,$4,'general','Общие','Other','','{}')",[family,randomUUID(),other,randomUUID()]);
  await db.query('INSERT INTO budget_dot_read.binding(household_id) VALUES($1)',[family]);
  await db.query("INSERT INTO budget_pots_private.cutovers(household_id,cutoff) VALUES($1,'2026-12-10')",[family]);
  await db.query("INSERT INTO budget_pots_private.goals(household_id,id,title,balance,target,goal_mode) VALUES($1,1,'Pot',44,200,'balance'),($1,2,'Pay',55,200,'payments')",[family]);
  const oldDigest=randomBytes(32).toString('hex');
  const issue=(target,digest,id)=>target.query(`INSERT INTO budget_forecast_private.keys
    (digest,household_id,user_id,expires_at) VALUES($1,$2,$3,now()+interval '10 minutes')`,[digest,family,id]);
  await issue(db,oldDigest,user);
  const legacy=randomUUID(),compact=randomUUID(),plan=[{start:'2027-01-10'}];
  const request={operation:'draft',body:{revision:0,plan}};
  const saved={revision:1,active:null,draft:plan};
  await db.query('INSERT INTO budget_forecast_private.plans(household_id) VALUES($1)',[family]);
  for(const [key,result] of [[legacy,saved],[compact,{revision:1,active:null,draftRef:'request-v1'}]])
    await db.query('INSERT INTO budget_forecast_private.receipts VALUES($1,$2,$3,$4)',
      [family,key,JSON.stringify(request),JSON.stringify(result)]);
  await db.exec('SET ROLE authenticated');
  await db.query("SELECT set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:user})]);
  const invite=(await db.query('SELECT budget_create_invite($1,$2) v',[family,randomUUID()])).rows[0].v;
  const retry=randomUUID();
  const prior=(await db.query("SELECT budget_mutate($1,$2,'create_backlog',$3) v",
    [family,retry,{category:'general'}])).rows[0].v;
  await db.exec('RESET ROLE');
  const snapshot=(await db.query(query())).rows[0].backup;
  assert.equal(snapshot.tables['public.months'].length,1);
  assert.equal(snapshot.tables['budget_cashback_private.cards'].length,1);
  assert.equal(snapshot.tables['budget_pots_private.goals'][0].balance,44);
  assert.equal(snapshot.tables['budget_pots_private.goals'][0].goal_mode,'balance');
  assert.equal(snapshot.tables['budget_pots_private.goals'][1].goal_mode,'payments');
  assert.ok(tables.every(t=>!/keys|auth\.|invites/.test(t)));
  assert.ok(invite.token && !JSON.stringify(snapshot).includes(invite.token));
  const old=structuredClone(snapshot);
  old.tables['budget_private.requests'].push({operation:'invite',household_id:family,result:invite});
  const key=randomBytes(32),bytes=seal(old,key);
  assert.deepEqual(unseal(bytes,key),snapshot);
  const tampered=Buffer.from(bytes);tampered[tampered.length-1]^=1;
  assert.throws(()=>unseal(tampered,key));
  assert.ok(!JSON.stringify(snapshot).includes(oldDigest));
  const beforeClosure=unseal(bytes,key);
  for(const row of beforeClosure.tables['public.months'])for(const field of ['carry_in','carry_out','closed_at','closed_revision'])delete row[field];
  delete beforeClosure.tables['budget_pots_private.goals'][0].goal_mode;
  const counts=await verify(beforeClosure,async (restored,member)=>{
    assert.notEqual(member,user);
    const value=async(sql,...args)=>(await restored.query(sql,args)).rows[0].v;
    assert.equal(await value('SELECT household_id v FROM budget_dot_read.binding'),family);
    assert.equal(await value('SELECT goal_mode v FROM budget_pots_private.goals WHERE id=1'),'balance');
    assert.equal(await value('SELECT goal_mode v FROM budget_pots_private.goals WHERE id=2'),'payments');
    assert.equal(await value("SELECT nextval('entries_id_seq')::int v"),2);
    assert.equal(await value("SELECT nextval('backlog_id_seq')::int v"),2);
    const digest=randomBytes(32).toString('hex');
    await issue(restored,digest,member);
    await restored.exec('SET ROLE service_role');
    const auth=d=>value('SELECT budget_forecast_authorize($1) v',d);
    assert.equal(await auth(oldDigest),null);
    assert.deepEqual(await auth(digest),{householdId:family,scopes:['read']});
    for(const id of [legacy,compact]){
      assert.deepEqual(await value("SELECT budget_forecast_store($1,'receipt',$2,$3) v",
        family,id,JSON.stringify(request)),{record:saved});
    }
    await restored.exec('RESET ROLE; SET ROLE authenticated');
    await restored.query("SELECT set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:member})]);
    assert.deepEqual(await value("SELECT budget_mutate($1,$2,'create_backlog',$3) v",
      family,retry,{category:'general'}),prior);
    await restored.exec('RESET ROLE');
  });
  assert.equal(counts['public.entries'],1);
  assert.equal(counts['budget_cashback_private.cards'],1);
});
