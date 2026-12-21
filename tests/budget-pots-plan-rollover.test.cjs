const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const read=f=>readFileSync(join(__dirname,'..',f),'utf8');

test('approved future plan moves atomically with the exact legacy opening, and no fact is invented',async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  for(const name of ['tests/fixtures/budget-auth.sql','supabase/migrations/001_households.sql','supabase/migrations/003_savings_adjustment.sql'])
    await db.exec(read(name));
  await db.exec('CREATE ROLE service_role NOLOGIN');
  for(const file of ['install','funding','contributions','plan-rollover']) await db.exec(read('api/pots/'+file+'.sql'));
  const [a,b]=Array.from({length:2},()=>randomUUID());
  const u='00000000-0000-0000-0000-000000000001';
  const date=(await db.query("SELECT to_char((statement_timestamp() AT TIME ZONE 'Europe/Kaliningrad')::date,'YYYY-MM-DD') today")).rows[0].today;
  const [y,m,d]=date.split('-').map(Number);
  const domain=await import('../shared/domain.mjs');
  const current=domain.initialPeriod(new Date(y,m-1,d,12),'cloud');
  const old=domain.shiftPeriod(current,-1), next=domain.shiftPeriod(current,1), later=domain.shiftPeriod(next,1);
  const start=p=>[p.year,String(p.month).padStart(2,'0'),p.half===1?10:25].join('-');
  const cutoff=start(current);
  await db.query("INSERT INTO public.households(id,name) VALUES($1,'A'),($2,'B')",[a,b]);
  await db.query("INSERT INTO public.household_members VALUES($1,$2,'owner')",[a,u]);
  async function add(h,p,saved,correction=null) {
    return Number((await db.query(`INSERT INTO public.months(household_id,year,month,half,saved,savings_opening_balance,income,transferred)
      VALUES($1,$2,$3,$4,$5,$6,210000,45) RETURNING id`,[h,p.year,p.month,p.half,saved,correction])).rows[0].id);
  }
  await add(a,old,83000);
  const cur=await add(a,current,29700,0);
  const future=await add(a,next,52600);
  const foreign=await add(b,next,71000);
  const other=await add(a,later,0,0);
  const result=async(sql,params)=>(await db.query(sql,params)).rows[0].r;
  const init=(x={})=>result('SELECT public.budget_pots_init_with_legacy_plan($1,$2,$3,$4,$5,$6) r',
    [x.house??a,x.cutoff??cutoff,x.opening??29700,x.month??future,x.amount??52600,x.revision??1]);
  const reserve=(house=a,month=future,server=false)=>result('SELECT public.budget_pots_legacy_reserve'+(server?'_server':'')+'($1,$2) r',[house,month]);
  const rows=async()=>(await db.query('SELECT * FROM public.months ORDER BY id')).rows;
  assert.deepEqual(await init(),{error:'other_legacy_savings_after_cutover'}); // zero correction still counts
  await db.query('DELETE FROM public.months WHERE id=$1',[other]);
  const before=await rows();
  const original=before.find(r=>Number(r.id)===future);
  assert.deepEqual(await init({revision:2}),{error:'revision_conflict'});
  assert.deepEqual(await init({amount:52600.01}),{error:'legacy_plan_mismatch'});
  assert.deepEqual(await init({month:foreign}),{error:'not_found'});
  assert.deepEqual(await init({month:cur}),{error:'not_future_sprint'});
  assert.deepEqual(await init({opening:29700.01}),{error:'legacy_opening_mismatch'});
  assert.deepEqual(await rows(),before);
  assert.deepEqual((await db.query('SELECT count(*)::int n FROM budget_pots_private.legacy_reserves')).rows[0],{n:0});
  assert.deepEqual((await db.query('SELECT count(*)::int n FROM budget_pots_private.cutovers')).rows[0],{n:0});

  await db.exec('SET ROLE service_role');
  await assert.rejects(init(),/permission denied/);
  assert.deepEqual(await reserve(a,future,true),{amount:0});
  await db.exec('RESET ROLE');
  const receipt=await init();
  assert.deepEqual(receipt,{cutover:cutoff,goals:[{id:1,title:'Без цели',balance:29700,target:0,due:''}],
    legacy_plan:{month_id:future,amount:52600,month_revision:2}});
  assert.deepEqual(await init(),receipt);
  assert.deepEqual(await init({revision:2}),{error:'cutover_request_mismatch'});
  const after=await rows();
  assert.deepEqual(after,before.map(r=>Number(r.id)===future?{...original,saved:'0',revision:2}:r));
  const setup={income:210000,entries:[{type:'mandatory',planned:33000,actual:0},{type:'planned',planned:124400,actual:0}]};
  const oldCash=domain.cloudSummary({...setup,saved:52600});
  const newCash=domain.cloudSummary({...setup,saved:0,savingsDetail:{funding:0,toSetAside:52600}});
  assert.equal(newCash.free,oldCash.free);
  assert.equal(newCash.remaining-oldCash.remaining,52600);
  await db.exec('SET ROLE anon');
  await assert.rejects(reserve(),/permission denied/);
  await db.exec('RESET ROLE');
  await db.exec('SET ROLE authenticated');
  await db.query("SELECT set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:u})]);
  assert.deepEqual(await reserve(),{amount:52600});
  assert.deepEqual(await reserve(a,cur),{amount:0});
  assert.deepEqual(await reserve(a,foreign),{error:'not_found'});
  assert.deepEqual(await reserve(b,foreign),{error:'not_member'});
  await assert.rejects(init(),/permission denied/);
  await assert.rejects(reserve(a,future,true),/permission denied/);
  await assert.rejects(db.query('SELECT * FROM budget_pots_private.legacy_reserves'),/permission denied/);
  const save=await result("SELECT public.budget_pots_contribution_write($1,$2,1,$3,'record',1,100) r",[a,cur,randomUUID()]);
  assert.equal(save.saved,29800);
  await db.exec('RESET ROLE');
  assert.deepEqual(await init(),receipt); // replay is the original receipt, not a balance read
  await db.exec('SET ROLE service_role');
  assert.deepEqual(await reserve(a,future,true),{amount:52600});
  assert.deepEqual(await reserve(b,foreign,true),{amount:0});
  const pots=await result('SELECT public.budget_pots_list($1) r',[a]);
  assert.equal(pots[0].balance,29800);
});
