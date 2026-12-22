const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const read=f=>readFileSync(join(__dirname,'..',f),'utf8');

test('forecast apply atomically publishes six plan-only sprints with member-scoped reads',async t=>{
  const {emptyForecast}=await import('../shared/forecast.mjs');
  const db=new PGlite();
  t.after(()=>db.close());
  for(const name of ['tests/fixtures/budget-auth.sql','supabase/migrations/001_households.sql','supabase/migrations/003_savings_adjustment.sql'])
    await db.exec(read(name));
  await db.exec('CREATE ROLE service_role NOLOGIN');
  for(const file of ['pots/install','forecast/install','forecast/access','forecast/sprints']) {
    // Replace only the wall clock in this fixture so the rolling horizon is testable.
    const sql=read('api/'+file+'.sql').replaceAll(
      "(statement_timestamp() AT TIME ZONE 'Europe/Kaliningrad')::date",
      "current_setting('test.forecast_day')::date");
    await db.exec(sql);
  }
  await db.exec("SET test.forecast_day='2026-12-21'");
  const house=randomUUID(), other=randomUUID();
  const user='00000000-0000-0000-0000-000000000001', otherUser='00000000-0000-0000-0000-000000000002';
  const sql=(q,args)=>db.query(q,args);
  const scalar=async(q,args)=>(await sql(q,args)).rows[0].value;
  await sql("INSERT INTO public.households(id,name) VALUES($1,'A'),($2,'B')",[house,other]);
  await sql("INSERT INTO public.household_members(household_id,user_id,role) VALUES($1,$2,'owner'),($3,$4,'owner')",[house,user,other,otherUser]);
  const month=await scalar("INSERT INTO public.months(household_id,year,month,half,income,saved) VALUES($1,2026,12,2,90000,5000) RETURNING id AS value",[house]);
  await sql("INSERT INTO public.entries(household_id,month_id,type,category,name,planned,actual) VALUES($1,$2,'planned','general','Existing fact',200,123)",[house,month]);
  const asRole=async (role,fn)=>{
    await db.exec('SET ROLE '+role);
    try {return await fn();} finally {await db.exec('RESET ROLE');}
  };
  const pickUser=id=>sql("SELECT set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:id})]);
  for(const id of [house,other]) {
    const initialized=await asRole('service_role',()=>scalar('SELECT public.budget_pots_init($1,$2) AS value',[id,'2020-01-10']));
    assert.ok(!initialized.error);
  }

  const snapshot=()=>scalar(`SELECT jsonb_build_object(
    'months',(SELECT jsonb_agg(to_jsonb(m) ORDER BY id) FROM public.months m),
    'entries',(SELECT jsonb_agg(to_jsonb(e) ORDER BY id) FROM public.entries e),
    'pots',(SELECT jsonb_agg(to_jsonb(g) ORDER BY id) FROM budget_pots_private.goals g)) AS value`);
  let legacy=await snapshot();
  const inp=()=>asRole('service_role',()=>scalar('SELECT public.budget_forecast_inputs($1) AS value',[house]));
  const make=({after,goals},amount)=>{
    const plan=emptyForecast(after,goals);
    for(const period of plan){
      period.income[0].amount=100000;
      period.income[1].amount=1500.25;
      period.mandatory.amount=1201.15;
      period.living.amount=25000;
      period.contributions[0].amount=amount;
    }
    const last=plan.at(-1);
    last.payment={id:goals[0].id,amount:42,date:last.end};
    return plan;
  };
  const token=(action,body,key=randomUUID())=>({action,body,key});
  const write=(request,inputs,horizon)=>asRole('service_role',()=>scalar(
    'SELECT public.budget_forecast_store($1,$2,$3,$4,$5,$6,$7,$8) AS value',
    [house,request.action,request.key,{operation:request.action,body:request.body},request.body.revision,
      request.body.plan??null,horizon,inputs.baseline]));
  const browser=(id,start)=>asRole('authenticated',()=>scalar('SELECT public.budget_forecast_sprint($1,$2) AS value',[id,start]));

  await pickUser(user);
  const inputs=await inp(), initial=make(inputs,10000), start=initial[0].start;
  assert.equal(start,'2026-12-25');
  assert.equal(await browser(house,start),null);
  await assert.rejects(browser(other,start),{code:'42501'});
  await assert.rejects(asRole('anon',()=>scalar('SELECT public.budget_forecast_sprint($1,$2) AS value',[house,start])),{code:'42501'});
  await assert.rejects(asRole('authenticated',()=>sql('SELECT * FROM budget_forecast_private.sprints')),{code:'42501'});

  // Matching first date is insufficient: duplicate a later period. Replay has no receipt
  // on failure, as both the sidecar and the active forecast update roll back together.
  const malformed=structuredClone(initial);
  malformed[4]=malformed[3];
  assert.equal((await write(token('draft',{revision:0,plan:malformed}),inputs,start)).revision,1);
  const badApply=token('apply',{revision:1});
  await assert.rejects(write(badApply,inputs,start),{code:'22023'});
  assert.equal(await browser(house,start),null);
  assert.equal((await sql('SELECT count(*)::int AS num FROM budget_forecast_private.sprints')).rows[0].num,0);
  assert.deepEqual(await snapshot(),legacy);

  assert.equal((await write(token('draft',{revision:1,plan:initial}),inputs,start)).revision,2);
  assert.equal(await browser(house,start),null);
  assert.equal((await write(token('apply',{revision:1}),inputs,start)).error,'revision_conflict');
  const publish=token('apply',{revision:2});
  const published=await write(publish,inputs,start);
  assert.equal(published.revision,3);
  assert.deepEqual(await write(publish,inputs,start),{replay:published});
  assert.deepEqual(await browser(house,start),{revision:3,periodStart:start,periodEnd:'2027-01-09',
    plannedIncome:101500.25,mandatoryPlan:1201.15,livingPlan:25000,potTargets:[{id:inputs.goals[0].id,amount:10000}],paymentForecast:null});
  const last=initial.at(-1);
  assert.deepEqual((await browser(house,last.start)).paymentForecast,{id:inputs.goals[0].id,amount:42,date:last.end});
  assert.equal((await sql('SELECT count(*)::int AS num FROM budget_forecast_private.sprints')).rows[0].num,6);
  assert.deepEqual(await snapshot(),legacy);

  await db.exec(read('api/forecast/multiple-payments.sql'));
  assert.deepEqual((await browser(house,last.start)).paymentForecast,{id:inputs.goals[0].id,amount:42,date:last.end});
  assert.deepEqual(await snapshot(),legacy);
  await db.exec("SET test.forecast_day='2026-12-26'");
  const next=await inp(), rolling=make(next,20000), newStart=rolling[0].start;
  rolling[0].payments=[{id:inputs.goals[0].id,amount:100,date:rolling[0].start},
    {id:inputs.goals[0].id,amount:200,date:rolling[0].end}];
  assert.equal(newStart,'2027-01-10');
  assert.equal((await write(token('draft',{revision:3,plan:rolling}),next,newStart)).revision,4);
  // An existing legacy period changes between drafting and apply: baseline rejection.
  await sql('UPDATE public.months SET revision=revision+1 WHERE id=$1',[month]);
  legacy=await snapshot();
  assert.equal((await write(token('apply',{revision:4}),next,newStart)).error,'horizon_changed');
  assert.equal((await browser(house,newStart)).revision,3);
  const revised=await inp();
  assert.equal((await write(token('draft',{revision:4,plan:rolling}),revised,newStart)).revision,5);
  assert.equal((await write(token('apply',{revision:5}),revised,newStart)).revision,6);
  assert.equal((await browser(house,start)).revision,3);
  assert.equal((await browser(house,newStart)).potTargets[0].amount,20000);
  assert.deepEqual((await browser(house,newStart)).paymentForecast,rolling[0].payments);
  assert.equal((await browser(house,rolling.at(-1).start)).revision,6);
  assert.equal((await sql('SELECT count(*)::int AS num FROM budget_forecast_private.sprints')).rows[0].num,7);
  assert.deepEqual(await snapshot(),legacy);

  await pickUser(otherUser);
  assert.equal(await browser(other,newStart),null);
  await assert.rejects(browser(house,newStart),{code:'42501'});
});
