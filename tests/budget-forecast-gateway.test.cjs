const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID,randomBytes,createHash}=require('node:crypto');

const prefix='/functions/v1/budget-family-forecast';
const read='/v1/forecast', draft=read+'/draft', apply=read+'/apply';
const origin='https://sadnicgqirsyinzaaoea.supabase.co';
const serverKey='example-service-key-never-returned';
const sha=token=>createHash('sha256').update(token).digest('hex');
const env=(url=origin,key=serverKey)=>new Map([['SUPABASE_URL',url],['SUPABASE_SERVICE_ROLE_KEY',key]]);
const req=(method,path,token,body,extra={})=>new Request(origin+path,{method,headers:{
  ...(token?{Authorization:'Bearer '+token}:{}),'Content-Type':'application/json','Idempotency-Key':randomUUID(),...extra},
  ...(body===undefined?{}:{body:JSON.stringify(body)})});

test('Budget forecast gateway binds to the authorized family and denies out-of-scope writes',async ()=>{
  const {createForecastGateway}=await import('../api/forecast/gateway.mjs');
  const a=randomUUID(), b=randomUUID();
  const issue=()=>randomBytes(32).toString('hex');
  const viewer=issue(), editor=issue(), publisher=issue(), noRead=issue(), other=issue();
  const grants=new Map([
    [sha(viewer),{householdId:a,scopes:['read']}],
    [sha(editor),{householdId:a,scopes:['read','forecast:draft']}],
    [sha(publisher),{householdId:a,scopes:['read','forecast:apply']}],
    [sha(noRead),{householdId:a,scopes:['forecast:apply']}],
    [sha(other),{householdId:b,scopes:['read']}],
  ]);
  const calls=[];
  const fetcher=async (url,options)=>{
    const {pathname}=url;
    const body=JSON.parse(options.body);
    assert.equal(url.origin,origin);
    assert.equal(options.method,'POST');
    assert.equal(options.redirect,'error');
    assert.ok(options.signal instanceof AbortSignal);
    assert.deepEqual(options.headers,{apikey:serverKey,Authorization:'Bearer '+serverKey,'Content-Type':'application/json'});
    assert.ok(!JSON.stringify(body).includes(serverKey));
    const rpc=pathname.split('/').at(-1);
    calls.push([rpc,body]);
    assert.equal(pathname,'/rest/v1/rpc/'+rpc);
    switch(rpc) {
      case 'budget_forecast_authorize':
        assert.match(body.p_digest,/^[a-f0-9]{64}$/);
        assert.ok(![viewer,editor,publisher,other].includes(body.p_digest));
        return Response.json(grants.get(body.p_digest)??null);
      case 'budget_forecast_inputs':
        return Response.json({after:{year:2026,month:12,half:1},baseline:'frozen',
          goals:[{id:1,title:body.p_house===a?'Отпуск':'Чужая цель',balance:22_000,target:120_000,due:null}]});
      case 'budget_forecast_store':
        if (body.p_action==='receipt') return Response.json({});
        if (body.p_action==='read') return Response.json({revision:0,active:null,draft:null});
        return Response.json({revision:1,active:null,draft:body.p_plan});
      default: assert.fail(rpc);
    }
  };
  const handle=createForecastGateway({env:env(),fetcher});
  const call=(method,path,token,body,extra)=>handle(req(method,prefix+path,token,body,extra));
  const outsiders=[
    await call('GET',read),
    await call('POST',apply,'invalid',{revision:0}),
    await call('GET',read+'?household='+b,viewer),
    await handle(req('POST',prefix+'/rest/v1/rpc/budget_forecast_store',viewer,{})),
  ];
  assert.deepEqual(outsiders.map(r=>r.status),[401,401,404,404]);
  assert.deepEqual(calls,[]);
  assert.equal((await call('PUT',draft,viewer,{revision:0,plan:null})).status,403);
  assert.equal((await call('POST',apply,editor,{revision:0})).status,403);
  assert.equal((await call('PUT',draft,publisher,{revision:0,plan:null})).status,403);
  assert.equal((await call('POST',apply,noRead,{revision:0})).status,403);
  assert.equal((await call('POST',apply,publisher,{revision:0,householdId:b})).status,400);
  assert.ok(calls.every(([name])=>name==='budget_forecast_authorize'));
  assert.equal((await call('GET',read,issue())).status,401);
  assert.equal(calls.at(-1)[0],'budget_forecast_authorize');

  const result=await call('GET',read,viewer,undefined,{'X-Household-Id':b});
  assert.equal(result.status,200);
  assert.equal(result.headers.get('cache-control'),'no-store');
  assert.equal(result.headers.get('x-content-type-options'),'nosniff');
  const initial=await result.json();
  assert.equal(initial.goals[0].title,'Отпуск');
  assert.equal(initial.active.length,6);
  assert.equal(calls.at(-2)[1].p_house,a);
  assert.equal(calls.at(-1)[1].p_house,a);

  const plan=structuredClone(initial.active);
  for(const period of plan){
    period.income[0].amount=100_000;
    period.contributions[0].amount=10_000;
  }
  const saved=await call('PUT',draft,editor,{revision:0,plan});
  assert.equal(saved.status,200);
  assert.deepEqual((await saved.json()).draft,plan);
  assert.deepEqual(calls.slice(-4).map(([name,body])=>[name,body.p_action??null,body.p_house??null]),[
    ['budget_forecast_authorize',null,null],['budget_forecast_store','receipt',a],
    ['budget_forecast_inputs',null,a],['budget_forecast_store','draft',a],
  ]);
  const applied=await call('POST',apply,publisher,{revision:1});
  assert.equal(applied.status,200);
  assert.equal(calls.at(-1)[1].p_action,'apply');
  assert.equal(calls.at(-1)[1].p_house,a);

  const second=await call('GET',read,other);
  assert.equal(second.status,200);
  assert.equal((await second.json()).goals[0].title,'Чужая цель');
  assert.equal(calls.at(-1)[1].p_house,b);
  grants.delete(sha(editor));
  assert.equal((await call('PUT',draft,editor,{revision:1,plan:null})).status,401);
  assert.equal(calls.at(-1)[0],'budget_forecast_authorize');
});

test('Budget forecast gateway fails closed on unsafe configuration and upstream data',async ()=>{
  const {createForecastGateway}=await import('../api/forecast/gateway.mjs');
  for(const [url,key] of [
    ['https://evil.invalid',serverKey],[origin+'/path',serverKey],[origin+'?foo=bar',serverKey],
    [origin.replace('https://','https://user@'),serverKey],[origin,''],
  ]) assert.throws(()=>createForecastGateway({env:env(url,key)}),TypeError);

  const householdId=randomUUID(), token=randomBytes(32).toString('hex');
  const fixtures=[
    {'budget_forecast_authorize':Response.json({householdId,scopes:'read'})},
    {'budget_forecast_authorize':Response.json({error:serverKey})},
    {'budget_forecast_authorize':new Response(serverKey,{status:500})},
    {'budget_forecast_inputs':new Response(serverKey)},
    {'budget_forecast_inputs':Response.json({after:{year:2026,month:13,half:1},baseline:'b',goals:[]})},
    {'budget_forecast_store':Response.json({error:serverKey})},
  ];
  for(const overrides of fixtures) {
    const handle=createForecastGateway({env:env(),fetcher:async url=>{
      const rpc=url.pathname.split('/').at(-1);
      const defaults={
        budget_forecast_authorize:()=>Response.json({householdId,scopes:['read']}),
        budget_forecast_inputs:()=>Response.json({after:{year:2026,month:12,half:1},baseline:'b',goals:[]}),
        budget_forecast_store:()=>Response.json({revision:0,active:null,draft:null}),
      };
      return overrides[rpc]??defaults[rpc]();
    }});
    const response=await handle(req('GET',prefix+read,token));
    assert.equal(response.status,502);
    assert.deepEqual(await response.json(),{error:'upstream_failure'});
  }
});
