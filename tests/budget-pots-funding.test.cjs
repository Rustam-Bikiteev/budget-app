const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const read=f=>readFileSync(join(__dirname,'..',f),'utf8');

test('existing expense pot funding is scoped, protects legacy writes, atomically reverses, and replays exactly',async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  for(const name of ['tests/fixtures/budget-auth.sql','supabase/migrations/001_households.sql','supabase/migrations/003_savings_adjustment.sql'])
    await db.exec(read(name));
  await db.exec('CREATE ROLE service_role NOLOGIN');
  await db.exec(read('api/pots/install.sql'));
  const mutateDef=async()=>(await db.query("SELECT pg_get_functiondef('public.budget_mutate(uuid,uuid,text,jsonb)'::regprocedure) AS s")).rows;
  const before=await mutateDef();
  await db.exec(read('api/pots/funding.sql'));
  assert.deepEqual(await mutateDef(),before);
  const a=randomUUID(),b=randomUUID(),c=randomUUID(),u='00000000-0000-0000-0000-000000000001';
  await db.query("INSERT INTO public.households(id,name) VALUES($1,'A'),($2,'B'),($3,'C')",[a,b,c]);
  await db.query("INSERT INTO public.household_members VALUES($1,$2,'owner'),($3,$2,'owner')",[a,u,c]);
  await db.query(`INSERT INTO public.months(household_id,year,month,half,income,saved) VALUES
    ($1,2020,1,1,1000,90.13),($1,2019,12,2,1000,20),($2,2020,1,1,9000,600),($3,2020,1,1,1000,300)`,[a,b,c]);
  const [m,old,mb,mc]=(await db.query('SELECT id FROM public.months ORDER BY id')).rows.map(r=>Number(r.id));
  await db.query(`INSERT INTO public.entries(household_id,month_id,type,category,name,planned,actual) VALUES
    ($1,$2,'planned','general','Доктор',100,100),($1,$2,'mandatory','general','Счёт',100,100),
    ($1,$2,'planned','general','Другая строка',200,200),($1,$3,'planned','general','Раньше',100,100),
    ($4,$5,'planned','general','Иное',200,200),($6,$7,'planned','general','Не включено',200,200)`,[a,m,old,b,mb,c,mc]);
  const [e,bill,e2,older,foreign,notInit]=(await db.query('SELECT id FROM public.entries ORDER BY id')).rows.map(r=>Number(r.id));
  const result=async(sql,params)=>(await db.query(sql,params)).rows[0].r;
  const summary=(house=a,month=m,server=false)=>result('SELECT public.budget_pots_funding_summary'+(server?'_server':'')+'($1,$2) r',[house,month]);
  const change=(x={},server=false)=>result('SELECT public.budget_pots_funding_write'+(server?'_server':'')+'($1,$2,$3,$4,$5,$6,$7,$8,$9) r',
    [x.house??a,x.month??m,x.entry??e,x.revision??1,x.key??randomUUID(),x.op??'fund',x.pot===undefined?1:x.pot,x.amount===undefined?30.19:x.amount,x.funding??null]);
  const legacy=(op,body)=>result('SELECT public.budget_mutate($1,$2,$3,$4) r',[a,randomUUID(),op,body]);
  const claim=async()=>db.query("SELECT set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:u})]);
  await db.exec('SET ROLE service_role');
  await result("SELECT public.budget_pots_init($1,'2020-01-10') r",[a]);
  await result("SELECT public.budget_pots_init($1,'2020-01-10') r",[b]);
  assert.equal((await summary(a,m,true)).funding,0);
  await assert.rejects(summary(a,m),/permission denied/);
  await db.exec('RESET ROLE');
  await db.exec('SET ROLE anon');
  await assert.rejects(change(),/permission denied/);
  await db.exec('RESET ROLE');
  await db.exec('SET ROLE authenticated');
  await claim();
  await assert.rejects(summary(a,m,true),/permission denied/);
  await assert.rejects(db.query('SELECT * FROM budget_pots_private.fundings'),/permission denied/);
  assert.deepEqual(await summary(b,mb),{error:'not_member'});
  assert.deepEqual(await summary(a,mb),{error:'not_found'});
  assert.deepEqual(await change({house:b,month:mb,entry:foreign}),{error:'not_member'});
  assert.deepEqual(await change({house:c,month:mc,entry:notInit}),{error:'pots_not_initialized'});
  assert.deepEqual(await change({month:old,entry:older}),{error:'before_pots_cutover'});
  assert.deepEqual(await change({entry:bill}),{error:'not_expense'});
  assert.deepEqual(await change({amount:100.01}),{error:'exceeds_unfunded_actual'});
  assert.deepEqual(await change({amount:0.001}),{error:'invalid_payload'});
  assert.deepEqual(await change({pot:25}),{error:'not_found'});

  const key=randomUUID();
  const receipt=await change({key});
  assert.deepEqual(receipt,{funding_id:key,entry_id:e,pot_id:1,amount:30.19,reversed:false,entry_revision:2,month_revision:2});
  assert.deepEqual(await change({key}),receipt);
  assert.deepEqual(await change({key,amount:30.20}),{error:'request_mismatch'});
  assert.deepEqual(await change(),{error:'revision_conflict'});
  assert.deepEqual(await change({entry:e2,amount:80}),{error:'insufficient_pot_balance'});
  const mid=await summary();
  assert.equal(mid.funding,30.19);
  assert.equal(mid.pots[0].balance,79.94);
  assert.deepEqual(mid.fundings,[{id:key,entry_id:e,pot_id:1,amount:30.19}]);
  await assert.rejects(legacy('update_entry',{id:e,expected_revision:2,actual:30.18}),err=>err.code==='PT409');
  await assert.rejects(legacy('update_entry',{id:e,expected_revision:2,type:'mandatory'}),err=>err.code==='PT409');
  await assert.rejects(legacy('delete_entry',{id:e,expected_revision:2}),err=>err.code==='PT409');
  await assert.rejects(legacy('entry_to_backlog',{id:e,expected_revision:2}),err=>err.code==='PT409');
  await assert.rejects(legacy('delete_month',{month_id:m,expected_revision:2}),err=>['PT409','23503'].includes(err.code));
  assert.deepEqual(await summary(),mid);
  assert.equal((await db.query('SELECT count(*)::int n FROM public.backlog WHERE household_id=$1',[a])).rows[0].n,0);
  const unchanged=(await db.query('SELECT actual,planned FROM public.entries WHERE id=$1',[e])).rows[0];
  assert.deepEqual(unchanged,{actual:'100',planned:'100'});
  assert.deepEqual((await db.query('SELECT income,saved FROM public.months WHERE id=$1',[m])).rows[0],{income:'1000',saved:'90.13'});

  const key2=randomUUID(), args={key:key2,revision:2,op:'reverse',pot:null,amount:null,funding:key};
  const reversal=await change(args);
  assert.deepEqual(reversal,{...receipt,reversed:true,entry_revision:3,month_revision:3});
  assert.deepEqual(await change(args),reversal);
  assert.deepEqual(await change({key}),receipt);
  assert.deepEqual(await change({...args,key:randomUUID(),revision:3}),{error:'not_found'});
  const after=await summary();
  assert.equal(after.funding,0);
  assert.equal(after.pots[0].balance,110.13);
  assert.deepEqual(after.fundings,[]);
  await legacy('delete_entry',{id:e,expected_revision:3});
  assert.equal((await db.query('SELECT count(*)::int n FROM public.entries WHERE id=$1',[e])).rows[0].n,0);
  await db.exec('RESET ROLE');
  await db.query('DELETE FROM public.household_members WHERE household_id=$1 AND user_id=$2',[a,u]);
  await db.exec('SET ROLE authenticated');
  await claim();
  assert.deepEqual(await change({key}),{error:'not_member'});
  await db.exec('RESET ROLE');
  await db.exec('SET ROLE service_role');
  assert.equal((await summary(b,mb,true)).pots[0].balance,600);
  assert.deepEqual(await change({key},true),receipt);
  await db.exec('RESET ROLE');
});
