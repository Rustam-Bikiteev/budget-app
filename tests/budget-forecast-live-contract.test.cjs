const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID,randomBytes,createHash}=require('node:crypto');
const {createServer}=require('node:http');
const {once}=require('node:events');
const {readFileSync}=require('node:fs');
const {PGlite}=require('@electric-sql/pglite');
const read=name=>readFileSync(require('node:path').resolve(__dirname,'..',name),'utf8');

test('forecast gateway + SQL grants + preserved legacy opening, over local HTTP',async t=>{
  const {createForecastGateway}=await import('../api/forecast/gateway.mjs');
  const db=new PGlite(); t.after(()=>db.close());
  await db.exec(read('tests/fixtures/budget-auth.sql'));
  await db.exec('CREATE ROLE service_role NOLOGIN');
  for(const name of ['supabase/migrations/001_households.sql','supabase/migrations/003_savings_adjustment.sql',
    'api/pots/install.sql','api/pots/funding.sql','api/pots/contributions.sql','api/pots/goals.sql','api/pots/goals-allow-opening-edit.sql','api/pots/goal-balance.sql','api/pots/reset-opening.sql','api/forecast/install.sql','api/forecast/access.sql','api/forecast/sprints.sql','api/forecast/multiple-payments.sql','api/family-read/install.sql','api/pots/family-snapshot.sql','api/pots/plan-rollover.sql','api/pots/family-snapshot-rollover.sql','api/pots/contribution-batch.sql','api/forecast/templates.sql','api/forecast/pot-balance-access.sql']) await db.exec(read(name));
  const owner='00000000-0000-0000-0000-000000000001', other='00000000-0000-0000-0000-000000000002', a=randomUUID(), b=randomUUID();
  await db.query("INSERT INTO public.households(id,name) VALUES($1,'A'),($2,'B')",[a,b]);
  await db.query("INSERT INTO public.household_members VALUES($1,$2,'owner'),($3,$4,'owner')",[a,owner,b,other]);
  await db.query("INSERT INTO public.months(household_id,year,month,half,saved,savings_opening_balance) VALUES($1,2020,1,1,2000,null),($1,2020,2,1,2000,20000),($1,2020,2,2,7000,null),($2,2020,1,1,400,null)",[a,b]);
  await db.exec('SET ROLE service_role');
  const [cutover]=(await db.query("SELECT public.budget_pots_init($1,'2020-02-10') payload",[a])).rows;
  assert.equal(cutover.payload.goals[0].balance,22000);
  await db.exec('RESET ROLE');
  const digest=t=>createHash('sha256').update(t).digest('hex');
  async function issue(house,user,draft,apply,expired=false,fund=false){
    const token=randomBytes(32).toString('hex');
    await db.query(`INSERT INTO budget_forecast_private.keys(digest,household_id,user_id,can_draft,can_apply,can_fund,can_contribute,issued_at,expires_at)
      VALUES($1,$2,$3,$4,$5,$7,$7,statement_timestamp()-interval '2 minutes',
      statement_timestamp()+CASE WHEN $6 THEN interval '-1 minute' ELSE interval '10 minutes' END)`,
      [digest(token),house,user,draft,apply,expired,fund]);
    return token;
  }
  const viewer=await issue(a,owner,false,false), writer=await issue(a,owner,true,true,false,true),
    expired=await issue(a,owner,true,true,true), second=await issue(b,other,true,true);
  await assert.rejects(issue(a,other,true,true),/foreign key/);
  const routes={
    budget_forecast_authorize:['p_digest'],
    budget_forecast_inputs:['p_house'],
    budget_pots_goal_write_server:['p_house','p_request','p_action','p_data'],
    budget_pots_funding_summary_server:['p_house','p_month'],
    budget_pots_contribution_summary_server:['p_house','p_month'],
    budget_pots_contribution_write_server:['p_house','p_month','p_month_revision','p_request','p_action','p_pot','p_amount','p_contribution'],
    budget_pots_funding_write_server:['p_house','p_month','p_entry','p_entry_revision','p_request','p_action','p_pot','p_amount','p_funding'],
    budget_forecast_store:['p_house','p_action','p_key','p_request','p_revision','p_plan','p_horizon','p_baseline']
  };
  await db.exec('SET ROLE authenticated');
  await assert.rejects(db.query('SELECT public.budget_forecast_authorize($1)',[digest(writer)]),/permission denied/);
  await assert.rejects(db.query('SELECT public.budget_forecast_inputs($1)',[a]),/permission denied/);
  await db.exec('RESET ROLE; SET ROLE service_role');
  await assert.rejects(db.query('SELECT * FROM budget_forecast_private.keys'),/permission denied/);
  await db.exec('RESET ROLE');
  let injectPeriod;
  const gateway=createForecastGateway({env:{get:k=>k==='SUPABASE_URL'?'https://sadnicgqirsyinzaaoea.supabase.co':'fixture-only'},fetcher:async(url,request)=>{
    assert.equal(request.headers.Authorization,'Bearer fixture-only');
    const routine=url.pathname.split('/').at(-1);
    const params=JSON.parse(request.body);
    const names=routes[routine];
    assert.ok(names);
    if(injectPeriod&&routine==='budget_forecast_store'&&params.p_action==='draft'){
      const {year,month,half}=injectPeriod; injectPeriod=null;
      await db.query('INSERT INTO public.months(household_id,year,month,half) VALUES($1,$2,$3,$4)',[a,year,month,half]);
    }
    await db.exec('SET ROLE service_role');
    try{
      const data=await db.query(`SELECT public.${routine}(${names.map((_,i)=>'$'+(i+1)).join(',')}) payload`,names.map(k=>params[k]));
      return Response.json(data.rows[0].payload);
    }finally{ await db.exec('RESET ROLE'); }
  }});
  const server=createServer(async (req,res)=>{
    try{
      const chunks=[];
      for await(const chunk of req) chunks.push(chunk);
      const input=new Request('http://127.0.0.1'+req.url,{method:req.method,headers:req.headers,
        ...(chunks.length?{body:Buffer.concat(chunks)}:{})});
      const result=await gateway(input);
      res.writeHead(result.status,Object.fromEntries(result.headers));
      res.end(await result.text());
    }catch{res.writeHead(500).end();}
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port+'/functions/v1/budget-family-forecast/v1';
  const ask=async (token,method='GET',suffix='',body,path='/forecast',key=randomUUID())=>{
    const response=await fetch(base+path+suffix,{method,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','Idempotency-Key':key},
      ...(body===undefined?{}:{body:JSON.stringify(body)})});
    return [response.status,await response.json()];
  };
  assert.deepEqual(await ask(expired),[401,{error:'unauthenticated'}]);
  assert.deepEqual(await ask(second),[409,{error:'pots_not_initialized'}]);
  const [status,initial]=await ask(viewer);
  assert.equal(status,200);
  assert.deepEqual(initial.goals,[{id:1,title:'Без цели',balance:22000,target:0,due:''}]);
  const plan=initial.active.map(p=>({...p,income:[{...p.income[0],amount:10000},p.income[1]],
    contributions:[{id:1,amount:10000}]}));
  assert.equal((await ask(viewer,'PUT','/draft',{revision:0,plan}))[0],403);
  injectPeriod=plan[1];
  assert.deepEqual(await ask(writer,'PUT','/draft',{revision:0,plan}),[409,{error:'horizon_changed'}]);
  assert.equal((await ask(viewer))[1].revision,0);
  const [saved,draft]=await ask(writer,'PUT','/draft',{revision:0,plan});
  assert.equal(saved,200);
  assert.equal(draft.draft.length,6);
  assert.equal((await ask(viewer))[1].result.goals[0].endBalance,82000);
  const period=plan[0];
  await db.query('INSERT INTO public.months(household_id,year,month,half) VALUES($1,$2,$3,$4)',[a,period.year,period.month,period.half]);
  assert.deepEqual(await ask(writer,'POST','/apply',{revision:1}),[409,{error:'horizon_changed'}]);
  assert.equal((await ask(writer,'PUT','/draft',{revision:1,plan}))[0],200);
  assert.equal((await ask(writer,'POST','/apply',{revision:2}))[0],200);
  assert.equal((await ask(viewer))[1].draft,null);
  assert.equal((await ask(viewer))[1].goals[0].balance,22000);
  assert.equal((await ask(viewer))[1].result.goals[0].endBalance,82000);
  const template={income:[165000,45000],mandatory:34000,living:100000,contributions:[{id:1,amount:15000}]};
  const templateRequest={revision:0,half:2,template}, templateKey=randomUUID();
  assert.equal((await ask(viewer,'PUT','/template',templateRequest))[0],403);
  const [templateStatus,templateSaved]=await ask(writer,'PUT','/template',templateRequest,'/forecast',templateKey);
  assert.equal(templateStatus,200);
  assert.equal(templateSaved.revision,3); // template revision is independent of the active plan
  assert.deepEqual(templateSaved.rolling,{revision:1,halves:{2:template}});
  assert.deepEqual(await ask(writer,'PUT','/template',templateRequest,'/forecast',templateKey),[200,templateSaved]);
  assert.deepEqual(await ask(writer,'PUT','/template',{...templateRequest,template:null}),[409,{error:'revision_conflict'}]);
  const afterTemplate=(await ask(viewer))[1];
  assert.deepEqual(afterTemplate.rolling,templateSaved.rolling);
  assert.deepEqual(afterTemplate.active,templateSaved.active);
  assert.equal(afterTemplate.draft,null);
  assert.deepEqual(afterTemplate.autoStarts,[]);
  await db.query("SELECT set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:owner,role:'authenticated'})]);
  await db.exec('SET ROLE authenticated');
  const published=(await db.query('SELECT public.budget_forecast_sprint($1,$2) payload',[a,plan[0].start])).rows[0].payload;
  assert.equal(published.plannedIncome,10000);
  assert.deepEqual(published.potTargets,[{id:1,amount:10000}]);
  await db.exec('RESET ROLE');
  const month=(await db.query("SELECT id FROM public.months WHERE household_id=$1 AND year=2020 AND month=2 AND half=1",[a])).rows[0].id;
  const entry=(await db.query("INSERT INTO public.entries(household_id,month_id,type,category,name,planned,actual) VALUES($1,$2,'planned','general','Fixture expense',700,700) RETURNING id",[a,month])).rows[0].id;
  const path='/pots/funding', change={month_id:month,entry_id:entry,entry_revision:1,pot_id:1,amount:500}, key=randomUUID();
  assert.equal((await ask(viewer,'POST','',change,path))[0],403);
  assert.equal((await ask(second,'GET','?month_id='+month,undefined,path))[0],404);
  assert.equal((await ask(writer,'POST','',{...change,household_id:b},path))[0],400);
  const [funded,receipt]=await ask(writer,'POST','',change,path,key);
  assert.equal(funded,200);
  assert.equal(receipt.amount,500);
  assert.deepEqual(await ask(writer,'POST','',change,path,key),[200,receipt]);
  const [,potView]=await ask(viewer,'GET','?month_id='+month,undefined,path);
  assert.equal(potView.funding,500);assert.equal(potView.pots[0].balance,21500);
  assert.equal((await ask(writer,'POST','/reverse',{month_id:month,entry_id:entry,entry_revision:receipt.entry_revision,funding_id:receipt.funding_id},path))[0],200);
  assert.equal((await ask(viewer,'GET','?month_id='+month,undefined,path))[1].funding,0);
  const snapKey='a'.repeat(64);
  await db.query("INSERT INTO budget_dot_read.binding(household_id) VALUES($1)",[a]);
  await db.query("INSERT INTO budget_dot_read.keys(digest,expires_at) VALUES($1,statement_timestamp()+interval '2 minutes')",[snapKey]);
  const mrev=(await db.query('SELECT revision FROM public.months WHERE id=$1',[month])).rows[0].revision;
  const [depositStatus,deposit]=await ask(writer,'POST','',{month_id:month,month_revision:mrev,pot_id:1,amount:300},'/pots/contributions');
  assert.equal(depositStatus,200);
  assert.equal(deposit.pot_balance,22300);
  assert.equal((await ask(viewer,'GET','?month_id='+month,undefined,'/pots/contributions'))[1].actual,300);
  await db.exec('SET ROLE service_role');
  const snapshot=(await db.query('SELECT public.budget_dot_snapshot($1,2020,2,1) payload',[snapKey])).rows[0].payload;
  assert.equal(snapshot.period.saved,2300);
  assert.deepEqual(snapshot.savingsDetail,{funding:0,toSetAside:0});
  assert.equal((await db.query('SELECT public.budget_dot_snapshot($1,2020,2,1) payload',['b'.repeat(64)])).rows[0].payload,null);
  await db.exec('RESET ROLE');
  await db.exec('SET ROLE authenticated');
  const batch=(await db.query('SELECT public.budget_pots_contribution_batch($1,$2,$3,$4,$5,true) r',
    [a,month,deposit.month_revision,randomUUID(),JSON.stringify([{id:1,plan:500,actual:300}])])).rows[0].r;
  assert.equal(batch.saved,2300);
  await db.exec('RESET ROLE; SET ROLE service_role');
  const withPlan=(await db.query('SELECT public.budget_dot_snapshot($1,2020,2,1) payload',[snapKey])).rows[0].payload;
  assert.equal(withPlan.period.saved,2300);
  assert.deepEqual(withPlan.savingsDetail,{funding:0,toSetAside:200});
  await db.exec('RESET ROLE');
  assert.deepEqual((await db.query("SELECT planned,actual FROM public.entries WHERE id=$1",[entry])).rows,[{planned:'700',actual:'700'}]);
  const rest=await issue(a,owner,false,false), manager=await issue(a,owner,false,false);
  await db.query('UPDATE budget_forecast_private.keys SET can_adjust_balance=true WHERE digest=$1',[digest(rest)]);
  await db.query('UPDATE budget_forecast_private.keys SET can_manage_pots=true WHERE digest=$1',[digest(manager)]);
  const actualBefore=(await ask(viewer))[1].goals[0].balance;
  const newBalance={action:'adjust_balance',data:{id:1,expected_balance:actualBefore,balance:58000}};
  const adjustmentKey=randomUUID();
  const prior=(await db.query('SELECT id,saved,revision FROM public.months WHERE household_id=$1 ORDER BY id',[a])).rows;
  assert.equal((await ask(manager,'POST','',newBalance,'/pots/goals'))[0],403);
  assert.equal((await ask(rest,'POST','',{action:'edit',data:{id:1,title:'No'}},'/pots/goals'))[0],403);
  const corrected=await ask(rest,'POST','',newBalance,'/pots/goals',adjustmentKey);
  assert.equal(corrected[0],200);
  assert.equal(corrected[1].goal.balance,58000);
  assert.deepEqual(await ask(rest,'POST','',newBalance,'/pots/goals',adjustmentKey),corrected);
  assert.deepEqual((await db.query('SELECT id,saved,revision FROM public.months WHERE household_id=$1 ORDER BY id',[a])).rows,prior);
  assert.equal((await ask(viewer))[1].goals[0].balance,58000);
  const start={action:'set_opening',data:{id:1,expected_opening_balance:0,opening_balance:5000}};
  assert.equal((await ask(manager,'POST','',start,'/pots/goals'))[0],403);
  const opened=await ask(rest,'POST','',start,'/pots/goals');
  assert.equal(opened[0],200);
  assert.equal(opened[1].goal.balance,63000);
  assert.equal(opened[1].goal.opening_balance,5000);
  assert.deepEqual((await db.query('SELECT id,saved,revision FROM public.months WHERE household_id=$1 ORDER BY id',[a])).rows,prior);
  assert.equal((await ask(viewer))[1].goals[0].balance,63000);
  const reset={action:'reset_opening',data:{id:1,expected_opening_balance:5000,opening_balance:0}};
  const resetKey=randomUUID();
  assert.equal((await ask(manager,'POST','',reset,'/pots/goals'))[0],403);
  const resetResult=await ask(rest,'POST','',reset,'/pots/goals',resetKey);
  assert.equal(resetResult[0],200);
  assert.equal(resetResult[1].goal.balance,63000);
  assert.equal(resetResult[1].goal.opening_balance,0);
  assert.deepEqual(await ask(rest,'POST','',reset,'/pots/goals',resetKey),resetResult);
  assert.deepEqual((await db.query('SELECT id,saved,revision FROM public.months WHERE household_id=$1 ORDER BY id',[a])).rows,prior);

  const initialGoal={action:'create',data:{title:'Новая',opening_balance:1000}};
  assert.equal((await ask(manager,'POST','',initialGoal,'/pots/goals'))[0],403);
  await db.query('UPDATE budget_forecast_private.keys SET can_manage_pots=true WHERE digest=$1',[digest(rest)]);
  const newGoal=await ask(rest,'POST','',initialGoal,'/pots/goals');
  assert.equal(newGoal[0],200);
  assert.equal(newGoal[1].goal.balance,1000);
  assert.equal(newGoal[1].goal.opening_balance,1000);
  const live=(await ask(viewer))[1], multi=structuredClone(live.active), periodMulti=multi[0];
  periodMulti.payment=null;
  periodMulti.payments=[{id:1,amount:100,date:periodMulti.start},{id:newGoal[1].goal.id,amount:500,date:periodMulti.end}];
  const savedMulti=await ask(writer,'PUT','/draft',{revision:live.revision,plan:multi});
  assert.equal(savedMulti[0],200);
  assert.equal((await ask(writer,'POST','/apply',{revision:savedMulti[1].revision}))[0],200);
  const newResult=(await ask(viewer))[1];
  assert.deepEqual(newResult.active[0].payments,periodMulti.payments);
  assert.deepEqual(newResult.result.rows[0].paymentResults.map(p=>p.paid),[100,500]);
  assert.deepEqual((await db.query('SELECT id,saved,revision FROM public.months WHERE household_id=$1 ORDER BY id',[a])).rows,prior);
  await db.query('DELETE FROM public.household_members WHERE household_id=$1 AND user_id=$2',[a,owner]);
  assert.deepEqual(await ask(writer),[401,{error:'unauthenticated'}]);

});
