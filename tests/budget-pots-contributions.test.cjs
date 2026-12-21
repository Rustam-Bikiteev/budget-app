const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const read=f=>readFileSync(join(__dirname,'..',f),'utf8');

test('contributions reconcile exact actual once and guard old savings only for an initialized family',async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  for(const name of ['tests/fixtures/budget-auth.sql','supabase/migrations/001_households.sql','supabase/migrations/003_savings_adjustment.sql'])
    await db.exec(read(name));
  await db.exec('CREATE ROLE service_role NOLOGIN');
  await db.exec(read('api/pots/install.sql'));
  await db.exec(read('api/pots/funding.sql'));
  const mutateDef=async()=>(await db.query("SELECT pg_get_functiondef('public.budget_mutate(uuid,uuid,text,jsonb)'::regprocedure) AS s")).rows;
  const before=await mutateDef();
  await db.exec(read('api/pots/contributions.sql'));
  assert.deepEqual(await mutateDef(),before);
  const a=randomUUID(),b=randomUUID(),c=randomUUID(),foreign=randomUUID();
  const u='00000000-0000-0000-0000-000000000001';
  await db.query("INSERT INTO public.households(id,name) VALUES($1,'A'),($2,'B'),($3,'C'),($4,'Foreign')",[a,b,c,foreign]);
  await db.query("INSERT INTO public.household_members VALUES($1,$2,'owner'),($3,$2,'owner'),($4,$2,'owner')",[a,u,b,c]);
  await db.query(`INSERT INTO public.months(household_id,year,month,half,income,saved,savings_opening_balance) VALUES
     ($1,2019,12,2,1000,90,10),($1,2020,1,1,1000,20,NULL),($1,2020,1,2,1000,0,NULL),($1,2099,12,2,0,0,NULL),
     ($2,2020,1,1,1000,10,NULL),($3,2020,1,1,1000,0,NULL),($4,2020,1,1,9999,100,NULL)`,[a,b,c,foreign]);
  const [old,first,m,future,mb,mc,noAccess]=(await db.query('SELECT id FROM public.months ORDER BY id')).rows.map(r=>Number(r.id));
  const result=async(sql,params)=>(await db.query(sql,params)).rows[0].r;
  const [expense]=(await db.query(`INSERT INTO public.entries(household_id,month_id,type,category,name,planned,actual) VALUES
    ($1,$2,'planned','general','Доктор',100,100) RETURNING id`,[c,mc])).rows.map(r=>Number(r.id));
  const query=(house=a,month=m,server=false)=>result('SELECT public.budget_pots_contribution_summary'+(server?'_server':'')+'($1,$2) r',[house,month]);
  const change=(x={},server=false)=>result('SELECT public.budget_pots_contribution_write'+(server?'_server':'')+'($1,$2,$3,$4,$5,$6,$7,$8) r',
    [x.house??a,x.month??m,x.revision??1,x.key??randomUUID(),x.op??'record',x.pot===undefined?1:x.pot,x.amount===undefined?55.07:x.amount,x.contribution??null]);
  const legacy=(op,body,house=a)=>result('SELECT public.budget_mutate($1,$2,$3,$4) r',[house,randomUUID(),op,body]);
  const claim=async()=>db.query("SELECT set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:u})]);
  const monthCash=async(id)=>(await db.query('SELECT income,saved,savings_opening_balance FROM public.months WHERE id=$1',[id])).rows[0];
  await db.exec('SET ROLE service_role');
  assert.equal((await result("SELECT public.budget_pots_init($1,'2020-01-10') r",[a])).goals[0].balance,120);
  assert.equal((await result("SELECT public.budget_pots_init($1,'2020-01-10') r",[c])).goals[0].balance,0);
  assert.deepEqual(await query(a,m,true),{actual:0,contributions:[]});
  await assert.rejects(query(),/permission denied/);
  await db.exec('RESET ROLE');
  await db.exec('SET ROLE anon');
  await assert.rejects(change(),/permission denied/);
  await db.exec('RESET ROLE');
  await db.exec('SET ROLE authenticated');
  await claim();
  await assert.rejects(query(a,m,true),/permission denied/);
  await assert.rejects(db.query('SELECT * FROM budget_pots_private.contribution_totals'),/permission denied/);
  const legacyReject=err=>err.code==='PT409';
  assert.deepEqual(await query(foreign,noAccess),{error:'not_member'});
  assert.deepEqual(await change({house:foreign,month:noAccess}),{error:'not_member'});
  assert.deepEqual(await change({month:mb}),{error:'not_found'});
  assert.deepEqual(await change({house:b,month:mb}),{error:'pots_not_initialized'});
  assert.deepEqual(await change({month:old}),{error:'before_pots_cutover'});
  assert.deepEqual(await change({month:future}),{error:'future_sprint'});
  assert.deepEqual(await change({amount:0.001}),{error:'invalid_payload'});
  assert.deepEqual(await change({pot:23}),{error:'not_found'});
  await assert.rejects(legacy('update_month',{month_id:old,expected_revision:1,saved:91}),legacyReject);
  await assert.rejects(legacy('update_month',{month_id:old,expected_revision:1,savings_opening_balance:0}),legacyReject);
  await assert.rejects(legacy('delete_month',{month_id:first,expected_revision:1}),legacyReject);
  assert.deepEqual(await monthCash(old),{income:'1000',saved:'90',savings_opening_balance:'10'});
  // Savings still work through the old RPC for an uninitialized family.
  assert.equal((await legacy('update_month',{month_id:mb,expected_revision:1,saved:28},b)).row.saved,28);

  const key=randomUUID();
  const receipt=await change({key});
  assert.deepEqual(receipt,{contribution_id:key,pot_id:1,amount:55.07,reversed:false,month_revision:2,saved:55.07,pot_balance:175.07});
  assert.deepEqual(await change({key}),receipt);
  assert.deepEqual(await change({key,amount:55.08}),{error:'request_mismatch'});
  assert.deepEqual(await change(),{error:'revision_conflict'});
  await assert.rejects(legacy('update_month',{month_id:m,expected_revision:2,saved:66}),legacyReject);
  await assert.rejects(legacy('delete_month',{month_id:m,expected_revision:2}),legacyReject);
  // Unrelated legacy operation or no-op savings carry-through remain legal.
  assert.equal((await legacy('update_month',{month_id:m,expected_revision:2,income:1050,saved:55.07})).row.income,1050);
  assert.deepEqual(await query(),{actual:55.07,contributions:[{id:key,pot_id:1,amount:55.07}]});
  const args={key:randomUUID(),revision:3,op:'reverse',pot:null,amount:null,contribution:key};
  const reversal=await change(args);
  assert.deepEqual(reversal,{...receipt,reversed:true,month_revision:4,saved:0,pot_balance:120});
  assert.deepEqual(await change(args),reversal);
  assert.deepEqual(await change({key}),receipt);
  assert.deepEqual(await change({...args,key:randomUUID(),revision:4}),{error:'not_found'});
  assert.deepEqual(await query(),{actual:0,contributions:[]});
  assert.deepEqual(await monthCash(m),{income:'1050',saved:'0.00',savings_opening_balance:null});
  await legacy('delete_month',{month_id:m,expected_revision:4});
  assert.deepEqual(await query(),{error:'not_found'});
  // A deposit on the cutover sprint is additive to the already represented legacy fact.
  const addon=await change({month:first,amount:0.13});
  assert.equal(addon.saved,20.13);
  assert.equal(addon.pot_balance,120.13);
  assert.equal((await query(a,first)).actual,0.13);
  const cDeposit=await change({house:c,month:mc,amount:55});
  const fund=await result("SELECT public.budget_pots_funding_write($1,$2,$3,1,$4,'fund',1,20) r",[c,mc,expense,randomUUID()]);
  assert.equal(fund.amount,20);
  assert.deepEqual(await change({house:c,month:mc,revision:3,op:'reverse',pot:null,amount:null,contribution:cDeposit.contribution_id}),
    {error:'insufficient_pot_balance'});
  assert.equal((await query(c,mc)).actual,55);
  assert.equal((await monthCash(mc)).saved,'55');
  assert.deepEqual(await legacy('create_month',{year:2020,month:2,half:2}).then(x=>x.row.saved),0);
  await db.exec('RESET ROLE');
});
