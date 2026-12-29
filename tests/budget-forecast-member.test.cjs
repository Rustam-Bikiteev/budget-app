const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');

const origin='https://rustam-bikiteev.github.io';
const project='https://sadnicgqirsyinzaaoea.supabase.co';
const publicKey='fixture-publishable';
const serverKey='fixture-service-never-in-browser';
const userToken='test.alice.signature';
const otherToken='test.bob.signature';
const read='/v1/forecast', draft=read+'/draft', apply=read+'/apply';
const prefix='/functions/v1/budget-member-forecast';

async function setup() {
  const {createMemberForecastGateway}=await import('../api/forecast/member-gateway.mjs');
  const house=randomUUID(), other=randomUUID();
  const people=new Map([[userToken,{id:randomUUID(),house}],[otherToken,{id:randomUUID(),house:other}]]);
  const calls=[], plans=new Map(), receipts=new Map();
  const env=new Map([['SUPABASE_URL',project],['SUPABASE_SERVICE_ROLE_KEY',serverKey],['BUDGET_PUBLISHABLE_KEY',publicKey]]);
  const fixture={revokeAtInputs:false, baseline:'current-baseline', annual:false};
  const fetcher=async (url,options)=>{
    assert.equal(url.origin,project);
    assert.equal(options.redirect,'error');
    assert.ok(options.signal instanceof AbortSignal);
    const body=options.body?JSON.parse(options.body):null;
    const authorization=options.headers.Authorization;
    const token=authorization.slice('Bearer '.length);
    calls.push({path:url.pathname,body,apikey:options.headers.apikey});
    if (url.pathname==='/auth/v1/user') {
      assert.equal(options.method,'GET');
      assert.equal(options.headers.apikey,publicKey);
      return people.has(token)?Response.json({id:people.get(token).id}):Response.json({message:serverKey},{status:401});
    }
    assert.equal(options.method,'POST');
    if (url.pathname==='/rest/v1/rpc/budget_is_member') {
      assert.equal(options.headers.apikey,publicKey);
      assert.notEqual(authorization,'Bearer '+serverKey);
      return Response.json(people.get(token)?.house===body.household_id);
    }
    assert.equal(options.headers.apikey,serverKey);
    assert.equal(authorization,'Bearer '+serverKey);
    if (url.pathname==='/rest/v1/rpc/budget_forecast_inputs') {
      if (fixture.revokeAtInputs) people.get(userToken).house=null;
      return Response.json({after:{year:2026,month:12,half:1},baseline:fixture.baseline,
        ...(fixture.annual?{horizonCount:25,history:[]}:{}),
        ...(fixture.paymentActuals?{paymentActuals:body.p_house===house?[{id:1,amount:1234.56}]:[]}:{}),
        goals:[{id:1,title:body.p_house===house?'Отпуск':'Чужая цель',balance:22_000,target:120_000,due:null}]});
    }
    assert.equal(url.pathname,'/rest/v1/rpc/budget_forecast_store');
    const current=plans.get(body.p_house)??{revision:0,active:null,draft:null};
    const receipt=[body.p_house,body.p_key].join(':');
    if (body.p_action==='read') return Response.json(current);
    if (body.p_action==='receipt') {
      const replay=receipts.get(receipt);
      if (!replay) return Response.json({});
      if (JSON.stringify(body.p_request)!==JSON.stringify(replay.request)) return Response.json({error:'request_mismatch'});
      return Response.json({record:replay.record});
    }
    if (body.p_revision!==current.revision) return Response.json({error:'revision_conflict'});
    const next={revision:current.revision+1,active:current.active,draft:body.p_plan};
    if (body.p_action==='apply') {
      if (fixture.baseline!=='current-baseline') return Response.json({error:'horizon_changed'});
      next.active=current.draft;
    } else assert.equal(body.p_action,'draft');
    plans.set(body.p_house,next);
    receipts.set(receipt,{request:body.p_request,record:next});
    return Response.json(next);
  };
  const handle=createMemberForecastGateway({env,fetcher});
  const call=(method,path,{token=userToken,household=house,from=origin,body,key=randomUUID(),headers={}}={})=>
    handle(new Request(project+prefix+path,{method,headers:{
      ...(from?{Origin:from}:{}),...(token?{Authorization:'Bearer '+token}:{}),
      ...(household?{'X-Budget-Household':household}:{}),
      'Content-Type':'application/json','Idempotency-Key':key,...headers},
    ...(body===undefined?{}:{body:JSON.stringify(body)})}));
  return {call,house,other,people,calls,plans,fixture,createMemberForecastGateway,env,fetcher};
}

test('preflight permits only the known origin, forecast methods and exact SDK headers',async ()=>{
  const {call,calls}=await setup();
  const preflight={'Access-Control-Request-Method':'PUT',
    'Access-Control-Request-Headers':'authorization, apikey, x-client-info, idempotency-key, x-budget-household, content-type'};
  const response=await call('OPTIONS',draft,{token:null,household:null,headers:preflight});
  assert.equal(response.status,204);
  assert.equal(response.headers.get('access-control-allow-origin'),origin);
  assert.equal(response.headers.get('access-control-allow-methods'),'PUT');
  assert.equal(response.headers.get('access-control-allow-headers').toLowerCase(),
    'authorization, content-type, x-budget-household, idempotency-key, apikey, x-client-info');
  assert.equal(response.headers.get('access-control-allow-credentials'),null);
  assert.match(response.headers.get('vary'),/Access-Control-Request-Headers/);
  for (const extra of [
    {from:'https://different.invalid',headers:preflight},
    {from:null,headers:preflight},
    {headers:{...preflight,'Access-Control-Request-Method':'POST'}},
    {headers:{...preflight,'Access-Control-Request-Headers':'authorization, x-unexpected'}},
  ]) assert.equal((await call('OPTIONS',draft,extra)).status,403);
  assert.deepEqual(calls,[]);
});

test('invalid Auth, unrelated family and nonforecast paths never reach private RPCs',async ()=>{
  const {call,other,calls}=await setup();
  for (const [result,status] of [
    [await call('GET',read,{token:null}),401],
    [await call('GET',read,{token:'a'.repeat(64)}),401],
    [await call('GET',read,{token:'test.alice.forged'}),401],
    [await call('GET',read,{household:'not-a-uuid'}),400],
    [await call('GET',read,{household:other}),403],
    [await call('PUT',draft,{household:other,body:{revision:0,plan:null}}),403],
    [await call('POST',apply,{household:other,body:{revision:0}}),403],
    [await call('GET','/v1/pots/goals'),404],
    [await call('GET',read+'?household='+other),404],
    [await call('GET',read,{from:'null'}),403],
  ]) {
    assert.equal(result.status,status);
    assert.ok(!(await result.text()).includes(serverKey));
  }
  assert.ok(calls.every(call=>call.apikey===publicKey &&
    ['/auth/v1/user','/rest/v1/rpc/budget_is_member'].includes(call.path)));
});

test('members read, draft, publish and safely retry only within the selected family',async ()=>{
  const {call,calls,house,other,plans,people,fixture}=await setup();
  const first=await call('GET',read);
  assert.equal(first.status,200);
  assert.equal(first.headers.get('cache-control'),'no-store');
  const snapshot=await first.json();
  assert.equal(snapshot.goals[0].title,'Отпуск');
  assert.equal(snapshot.active.length,6);
  const plan=structuredClone(snapshot.active);
  for (const row of plan) {
    row.income[0].amount=100_000;
    row.contributions[0].amount=10_000;
  }
  assert.equal((await call('PUT',draft,{body:{revision:0,plan,householdId:other}})).status,400);
  const draftRequest={body:{revision:0,plan},key:randomUUID()};
  const saved=await call('PUT',draft,draftRequest);
  assert.equal(saved.status,200);
  const record=await saved.json();
  assert.deepEqual(Object.keys(record).sort(),['active','draft','revision']);
  assert.deepEqual(record,{revision:1,active:null,draft:plan});
  assert.deepEqual(await (await call('PUT',draft,draftRequest)).json(),record);
  assert.equal(calls.filter(c=>c.body?.p_action==='draft').length,1);
  assert.equal((await call('PUT',draft,{body:{revision:0,plan:null}})).status,409);
  const applyRequest={body:{revision:1},key:randomUUID()};
  fixture.baseline='changed';
  const conflict=await call('POST',apply,applyRequest);
  assert.equal(conflict.status,409);
  assert.deepEqual(await conflict.json(),{error:'horizon_changed'});
  assert.deepEqual(plans.get(house),record);
  fixture.baseline='current-baseline';
  const applied=await call('POST',apply,applyRequest);
  assert.equal(applied.status,200);
  const published=await applied.json();
  assert.deepEqual(published,{revision:2,active:plan,draft:null});
  assert.deepEqual(await (await call('POST',apply,applyRequest)).json(),published);
  const reread=await (await call('GET',read)).json();
  assert.equal(reread.result.goals[0].endBalance,82_000);
  const bob=await call('GET',read,{token:otherToken,household:other});
  assert.equal((await bob.json()).goals[0].title,'Чужая цель');
  people.get(userToken).house=null;
  assert.equal((await call('POST',apply,applyRequest)).status,403);
  assert.ok(calls.filter(c=>c.apikey===serverKey).every(c=>[house,other].includes(c.body.p_house)));
});

test('member gateway fails closed on revoked access before mutation and unbound configuration',async ()=>{
  const {call,calls,env,fetcher,fixture,createMemberForecastGateway}=await setup();
  fixture.revokeAtInputs=true;
  const response=await call('PUT',draft,{body:{revision:0,plan:null}});
  assert.equal(response.status,403);
  assert.deepEqual(await response.json(),{error:'scope_denied'});
  assert.ok(!calls.some(c=>c.body?.p_action==='draft'));
  const another=await setup();
  another.fixture.revokeAtInputs=true;
  const template=await another.call('PUT',read+'/template',{body:{revision:0,half:2,template:null}});
  assert.equal(template.status,403);
  assert.ok(!another.calls.some(c=>c.body?.p_action==='template'));
  for (const [name,value] of [
    ['SUPABASE_URL','https://unbound.invalid'],
    ['BUDGET_PUBLISHABLE_KEY',serverKey],
    ['SUPABASE_SERVICE_ROLE_KEY',''],
  ]) assert.throws(()=>createMemberForecastGateway({env:new Map([...env,[name,value]]),fetcher}),TypeError);
});


test('signed-in member opens the published 25-row calendar, saves and replays annual draft/apply',async()=>{
  const {call,house,fixture,plans}=await setup();
  fixture.annual=true;
  const initial=await (await call('GET',read)).json();
  assert.equal(initial.active.length,25);
  const plan=structuredClone(initial.active);
  for(const s of plan){s.income[0].amount=100000;s.contributions[0].amount=10000;}
  // Reproduce the production failure: a stored 25-row active plan is read by
  // the member gateway, not merely expanded from a null record in the UI.
  plans.set(house,{revision:10,active:plan,draft:null});
  const response=await call('GET',read);
  assert.equal(response.status,200);
  const snapshot=await response.json();
  assert.equal(snapshot.active.length,25);
  assert.equal(snapshot.active.at(-1).start,'2027-12-25');
  assert.equal(snapshot.result.goals[0].endBalance,272000);
  assert.deepEqual(snapshot.calendar.after,{year:2026,month:12,half:1});
  const draftRequest={body:{revision:10,plan},key:randomUUID()};
  const saved=await call('PUT',draft,draftRequest);
  assert.equal(saved.status,200);
  assert.equal((await saved.json()).draft.length,25);
  assert.equal((await call('PUT',draft,draftRequest)).status,200);
  const applyRequest={body:{revision:11},key:randomUUID()};
  const applied=await call('POST',apply,applyRequest);
  assert.equal(applied.status,200);
  assert.equal((await applied.json()).active.length,25);
  assert.equal((await call('POST',apply,applyRequest)).status,200);
  plans.set(house,{revision:12,active:[...plan,plan[0]],draft:null});
  assert.equal((await call('GET',read)).status,502);
});

test('Edge read forwards linked-payment total without inventing a missing actual',async()=>{
  const {call,fixture,other}=await setup();
  assert.equal((await (await call('GET',read)).json()).paymentActuals,undefined);
  fixture.paymentActuals=true;
  assert.deepEqual((await (await call('GET',read)).json()).paymentActuals,[{id:1,amount:1234.56}]);
  assert.deepEqual((await (await call('GET',read,{token:otherToken,household:other})).json()).paymentActuals,[]);
});
