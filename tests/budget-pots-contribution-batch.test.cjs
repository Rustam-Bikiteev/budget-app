const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {PGlite}=require('@electric-sql/pglite');

test('absolute batch keeps plan and actual separate, retries safely, and never saves only part',async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  const sql=(q,args)=>db.query(q,args);
  const one=async(q,args)=>(await sql(q,args)).rows[0].r;
  const install=f=>db.exec(readFileSync(join(__dirname,'..',f),'utf8'));
  for(const f of ['tests/fixtures/budget-auth.sql','supabase/migrations/001_households.sql','supabase/migrations/003_savings_adjustment.sql'])
    await install(f);
  await db.exec('CREATE ROLE service_role NOLOGIN');
  for(const f of ['install','funding','contributions','goals','contribution-batch'])
    await install('api/pots/'+f+'.sql');
  const a=randomUUID(),b=randomUUID(), user='00000000-0000-0000-0000-000000000001';
  await sql("INSERT INTO public.households (id,name) VALUES($1,'A'),($2,'B')",[a,b]);
  await sql("INSERT INTO public.household_members VALUES($1,$2,'owner')",[a,user]);
  const m=await one("INSERT INTO public.months(household_id,year,month,half,saved) VALUES($1,2020,1,1,10) RETURNING id AS r",[a]);
  const future=await one("INSERT INTO public.months(household_id,year,month,half,saved) VALUES($1,2090,1,1,0) RETURNING id AS r",[a]);
  await db.exec('SET ROLE service_role');
  await one("SELECT public.budget_pots_init($1,'2020-01-10') r",[a]);
  await db.exec('RESET ROLE; SET ROLE authenticated');
  await sql("SELECT set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:user})]);
  const goals=()=>one('SELECT public.budget_pots_goals($1) r',[a]);
  const summary=()=>one('SELECT public.budget_pots_contribution_summary($1,$2) r',[a,m]);
  await one("SELECT public.budget_pots_goal_write($1,$2,'create',$3) r",[a,randomUUID(),{title:'Подарки'}]);
  const batch=(rows,rev,{key=randomUUID(),plan=true,house=a,month=m}={})=>one(
    "SELECT public.budget_pots_contribution_batch($1,$2,$3,$4,$5,$6) r",[house,month,rev,key,rows,plan]);
  const data=(p1,a1,p2,a2)=>[{id:1,plan:p1,actual:a1},{id:2,plan:p2,actual:a2}];
  const check=async (amounts,actual,plan)=>{
    assert.deepEqual((await goals()).map(x=>x.balance),amounts);
    const s=await summary();assert.equal(s.actual,actual);assert.deepEqual(s.plan,plan);
  };
  assert.deepEqual(await batch(data(20,0,50,0),1,{house:b}),{error:'not_member'});
  assert.deepEqual(await batch(data(20,0,50,0),1,{month:future}),{error:'future_sprint'});
  assert.deepEqual(await batch([{id:1,plan:20,actual:7},{id:999,plan:50,actual:1}],1),{error:'not_found'});
  await check([10,0],0,null);
  const key=randomUUID();
  const plan=await batch(data(25,0,50,0),1,{key});
  assert.deepEqual(plan,{month_revision:2,saved:10,changes:[]});
  assert.deepEqual(await batch(data(25,0,50,0),1,{key}),plan);
  assert.deepEqual(await batch(data(30,0,50,0),1,{key}),{error:'request_mismatch'});
  const targets=[{id:1,amount:25},{id:2,amount:50}];
  await check([10,0],0,targets);
  const paid=await batch(data(25,11.02,50,40),2,{plan:false});
  assert.equal(paid.saved,61.02);
  await check([21.02,40],51.02,targets);
  const original=(await summary()).contributions.find(x=>x.pot_id===2);
  assert.deepEqual(await batch(data(25,0,50,100),2),{error:'revision_conflict'});
  const fixed=await batch(data(0,20,50,30),3);
  assert.equal(fixed.month_revision,4);
  assert.equal(fixed.saved,60);
  await check([30,30],50,[{id:2,amount:50}]);
  assert.ok(!(await summary()).contributions.some(x=>x.id===original.id));
  const undo=()=>one("SELECT public.budget_pots_contribution_write($1,$2,4,$3,'reverse',NULL,NULL,$4) r",[a,m,randomUUID(),original.id]);
  assert.deepEqual(await undo(),{error:'not_found'});
  await one("SELECT public.budget_pots_goal_write($1,$2,'transfer',$3) r",[a,randomUUID(),{from:2,to:1,amount:30}]);
  assert.deepEqual(await batch(data(200,24,10,0),4),{error:'insufficient_pot_balance'});
  await check([60,0],50,[{id:2,amount:50}]);
  await assert.rejects(sql('SELECT * FROM budget_pots_private.sprint_plans'),/permission denied/);
  await db.exec('RESET ROLE; SET ROLE anon');
  await assert.rejects(batch(data(0,0,0,0),4),/permission denied/);
});
