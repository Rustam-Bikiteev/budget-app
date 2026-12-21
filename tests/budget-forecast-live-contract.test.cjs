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
    'api/pots/install.sql','api/forecast/install.sql','api/forecast/access.sql']) await db.exec(read(name));
  const owner='00000000-0000-0000-0000-000000000001', other='00000000-0000-0000-0000-000000000002', a=randomUUID(), b=randomUUID();
  await db.query("INSERT INTO public.households(id,name) VALUES($1,'A'),($2,'B')",[a,b]);
  await db.query("INSERT INTO public.household_members VALUES($1,$2,'owner'),($3,$4,'owner')",[a,owner,b,other]);
  await db.query("INSERT INTO public.months(household_id,year,month,half,saved,savings_opening_balance) VALUES($1,2020,1,1,2000,null),($1,2020,2,1,2000,20000),($1,2020,2,2,7000,null),($2,2020,1,1,400,null)",[a,b]);
  await db.exec('SET ROLE service_role');
  const [cutover]=(await db.query("SELECT public.budget_pots_init($1,'2020-02-10') payload",[a])).rows;
  assert.equal(cutover.payload.goals[0].balance,22000);
  await db.exec('RESET ROLE');
  const digest=t=>createHash('sha256').update(t).digest('hex');
  async function issue(house,user,draft,apply,expired=false){
    const token=randomBytes(32).toString('hex');
    await db.query(`INSERT INTO budget_forecast_private.keys(digest,household_id,user_id,can_draft,can_apply,issued_at,expires_at)
      VALUES($1,$2,$3,$4,$5,statement_timestamp()-interval '2 minutes',
      statement_timestamp()+CASE WHEN $6 THEN interval '-1 minute' ELSE interval '10 minutes' END)`,
      [digest(token),house,user,draft,apply,expired]);
    return token;
  }
  const viewer=await issue(a,owner,false,false), writer=await issue(a,owner,true,true),
    expired=await issue(a,owner,true,true,true), second=await issue(b,other,true,true);
  await assert.rejects(issue(a,other,true,true),/foreign key/);
  const routes={
    budget_forecast_authorize:['p_digest'],
    budget_forecast_inputs:['p_house'],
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
  const base='http://127.0.0.1:'+server.address().port+'/functions/v1/budget-family-forecast/v1/forecast';
  const ask=async (token,method='GET',suffix='',body)=>{
    const response=await fetch(base+suffix,{method,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','Idempotency-Key':randomUUID()},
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
  await db.query('DELETE FROM public.household_members WHERE household_id=$1 AND user_id=$2',[a,owner]);
  assert.deepEqual(await ask(writer),[401,{error:'unauthenticated'}]);
});
