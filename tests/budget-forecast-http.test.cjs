const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID,randomBytes,createHash}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {createServer}=require('node:http');
const {once}=require('node:events');
const {PGlite}=require('@electric-sql/pglite');
const read=file=>readFileSync(new URL('../'+file,require('node:url').pathToFileURL(__filename)),'utf8');

test('forecast through TCP HTTP and isolated PostgreSQL: scope, draft, publish, and no budget DML', async t=>{
  const {createForecastHttp}=await import('../api/forecast/http.mjs');
  const {createForecastStore}=await import('../api/forecast/postgrest.mjs');
  const db=new PGlite();
  t.after(()=>db.close());
  for(const name of ['tests/fixtures/budget-auth.sql','supabase/migrations/001_households.sql','supabase/migrations/003_savings_adjustment.sql'])
    await db.exec(read(name));
  await db.exec('CREATE ROLE service_role NOLOGIN');
  await db.exec(read('api/forecast/install.sql'));
  const grant=(await db.query(`SELECT pg_has_role('postgres','budget_forecast_worker','SET') AS can_set,
    has_schema_privilege('budget_forecast_worker','public','CREATE') AS can_create,
    rolsuper,rolbypassrls FROM pg_roles WHERE rolname='budget_forecast_worker'`)).rows[0];
  assert.deepEqual(grant,{can_set:true,can_create:false,rolsuper:false,rolbypassrls:false});
  const a=randomUUID(), b=randomUUID();
  await db.query("INSERT INTO public.households(id,name) VALUES($1,'Forecast A'),($2,'Forecast B')",[a,b]);
  const ids=(await db.query("INSERT INTO public.months(household_id,year,month,half,income,saved) VALUES($1,2026,12,1,10000,1500),($2,2026,12,1,4000,500) RETURNING id",[a,b])).rows;
  await db.query("INSERT INTO public.entries(household_id,month_id,type,category,name,planned,actual) VALUES($1,$2,'planned','general','Groceries',4000,1500),($3,$4,'planned','general','Groceries B',2000,1100)",[a,ids[0].id,b,ids[1].id]);
  const legacy=async()=>({months:(await db.query('SELECT * FROM public.months ORDER BY id')).rows,entries:(await db.query('SELECT * FROM public.entries ORDER BY id')).rows});
  const before=await legacy();
  await db.exec('SET ROLE authenticated');
  await assert.rejects(db.query("SELECT public.budget_forecast_store($1,'read')",[a]),/permission denied/);
  await assert.rejects(db.query('SELECT * FROM budget_forecast_private.plans'),/permission denied/);
  await db.exec('RESET ROLE');
  const digest=t=>createHash('sha256').update(t).digest('hex');
  const grants=new Map();
  function issue(householdId,scopes) {
    const token=randomBytes(32).toString('hex');
    grants.set(digest(token),{householdId,scopes});
    return token;
  }
  const viewer=issue(a,['read']), editor=issue(a,['read','forecast:draft']),
    publisher=issue(a,['read','forecast:draft','forecast:apply']), other=issue(b,['read']);
  let queue=Promise.resolve();
  const fakePostgrest = async (url,req)=>{
    assert.equal(url.pathname,'/rest/v1/rpc/budget_forecast_store');
    assert.equal(req.headers.Authorization,'Bearer test-only-role-key');
    const body=JSON.parse(req.body);
    // PGlite runs as one connection: queue the fixture's SET ROLE + call pair.
    const task=queue.then(async()=>{
      await db.exec('SET ROLE service_role');
      try{
        const args=['p_house','p_action','p_key','p_request','p_revision','p_plan','p_horizon','p_baseline'];
        const result=(await db.query('SELECT public.budget_forecast_store($1,$2,$3,$4,$5,$6,$7,$8) payload',
          args.map(k=>body[k]))).rows[0].payload;
        return Response.json(result);
      }finally{await db.exec('RESET ROLE');}
    });
    queue=task.catch(()=>{});
    return task;
  };
  const store=createForecastStore({projectUrl:'https://test-budget.invalid',serverKey:'test-only-role-key',fetcher:fakePostgrest});
  let baseline='period-revision:1', after={year:2026,month:12,half:1};
  const build=()=>createForecastHttp({store,authenticate:r=>{
    const token=r.headers.get('authorization')?.match(/^Bearer ([0-9a-f]{64})$/)?.[1];
    return token?grants.get(digest(token)):null;
  },loadInputs:async householdId=>({
    baseline,after,goals:householdId===a?[{id:1,title:'Отпуск',balance:22000,target:120000,due:''}]:
      [{id:1,title:'Другая семья',balance:100,target:0,due:''}],
  })});
  let handler=build();
  const server=createServer(async (req,res)=>{
    try{
      const data=[];
      for await(const part of req) data.push(part);
      const response=await handler(new Request('http://127.0.0.1'+req.url,{method:req.method,
        headers:req.headers,...(data.length?{body:Buffer.concat(data)}:{})}));
      res.writeHead(response.status,Object.fromEntries(response.headers));
      res.end(await response.text());
    }catch{res.writeHead(500).end();}
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port;
  const call=async (method,path,{body,token=publisher,key=randomUUID()}={})=>{
    const response=await fetch(base+path,{method,headers:{...(token?{Authorization:'Bearer '+token}:{}),
      'Content-Type':'application/json','Idempotency-Key':key},
      ...(body===undefined?{}:{body:JSON.stringify(body)})});
    assert.equal(response.headers.get('Cache-Control'),'no-store');
    return [response.status,await response.json()];
  };
  const root='/v1/forecast', draft=root+'/draft', publish=root+'/apply';
  assert.equal((await call('GET',root,{token:null}))[0],401);
  assert.equal((await call('GET',root+'?household='+b))[0],404);
  const [http,first]=await call('GET',root,{token:viewer});
  assert.equal(http,200); assert.equal(first.revision,0);
  assert.equal(first.active.length,6); assert.equal(first.active[0].start,'2026-12-25');
  assert.equal(first.active.at(-1).end,'2027-03-24');
  assert.equal(first.result.goals[0].endBalance,22000);
  const plan=structuredClone(first.active);
  for(const row of plan){
    row.income[0].amount=50000;
    row.mandatory.amount=34000;
    row.living.amount=6000;
    row.contributions[0].amount=10000;
  }
  assert.equal((await call('PUT',draft,{body:{revision:0,plan},token:viewer}))[0],403);
  const invalid=structuredClone(plan);
  invalid[2].contributions[0].id=999;
  assert.equal((await call('PUT',draft,{body:{revision:0,plan:invalid}}))[0],400);
  invalid[2].contributions[0].id=1;
  invalid[2].income[0].date='2027-01-40';
  assert.equal((await call('PUT',draft,{body:{revision:0,plan:invalid}}))[0],400);
  assert.equal((await call('PUT',draft,{body:{revision:0,plan,big:'x'.repeat(263000)}}))[0],413);
  const save={body:{revision:0,plan},key:randomUUID(),token:editor};
  const [created,saved]=await call('PUT',draft,save);
  assert.equal(created,200); assert.equal(saved.revision,1); assert.equal(saved.active,null); assert.deepEqual(saved.draft,plan);
  handler=build();
  const [,preview]=await call('GET',root,{token:viewer});
  assert.equal(preview.result.rows[0].balances[1],32000);
  assert.equal(preview.result.goals[0].endBalance,82000);
  assert.equal(preview.active[0].contributions[0].amount,0);
  assert.deepEqual(await call('PUT',draft,save),[200,saved]);
  assert.equal((await call('PUT',draft,{...save,body:{revision:0,plan:null}}))[1].error,'request_mismatch');
  assert.equal((await call('POST',publish,{body:{revision:1},token:editor}))[0],403);
  assert.equal((await call('POST',publish,{body:{revision:0}}))[1].error,'revision_conflict');
  baseline='period-revision:2';
  assert.equal((await call('POST',publish,{body:{revision:1}}))[1].error,'horizon_changed');
  assert.equal((await call('GET',root))[1].revision,1);
  // Explicit re-save after reviewing current inputs replaces the stale baseline.
  assert.equal((await call('PUT',draft,{body:{revision:1,plan}}))[0],200);
  const request={body:{revision:2},key:randomUUID()};
  const [applied,published]=await call('POST',publish,request);
  assert.equal(applied,200); assert.deepEqual(published.active,plan); assert.equal(published.draft,null);
  assert.deepEqual(await call('POST',publish,request),[200,published]);
  const [,otherData]=await call('GET',root,{token:other});
  assert.equal(otherData.result.goals[0].endBalance,100);
  assert.equal(otherData.revision,0); assert.equal(otherData.draft,null);
  assert.deepEqual(await legacy(),before);
  after={year:2026,month:12,half:2};
  assert.deepEqual(await call('POST',publish,request),[200,published]);
  const [,moved]=await call('GET',root);
  assert.equal(moved.windowChanged,true); assert.equal(moved.active[0].start,'2027-01-10');
  assert.equal(moved.active[0].contributions[0].amount,10000);
  assert.equal(moved.active.at(-1).contributions[0].amount,0);
  grants.delete(digest(editor));
  assert.equal((await call('GET',root,{token:editor}))[0],401);
});
