const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { PGlite } = require('@electric-sql/pglite');
const read = file => fs.readFileSync(require('node:path').resolve(__dirname, '..', file),'utf8');

test('Budget API v1: HTTP facade over real, isolated PostgreSQL migrations', async t => {
  const {createBudgetApi} = await import('../api/budget-v1.mjs');
  const {createAssistantAccess} = await import('../api/assistant-access.mjs');
  const db = new PGlite(); t.after(()=>db.close());
  for (const file of ['tests/fixtures/budget-auth.sql','supabase/migrations/001_households.sql',
    'supabase/migrations/002_category_removal.sql','supabase/migrations/003_savings_adjustment.sql']) await db.exec(read(file));
  const owner='00000000-0000-0000-0000-000000000001', other='00000000-0000-0000-0000-000000000002';
  const sql = async (user, statement, params) => {
    await db.exec('SET ROLE authenticated');
    try {
      await db.query("SELECT set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:user,role:'authenticated'})]);
      return (await db.query(statement,params)).rows;
    } finally { await db.exec('RESET ROLE'); }
  };
  const names={
    budget_mutate:['household_id','request_id','operation','payload'],
    budget_create_household:['name','request_id'],budget_list_households:[],budget_household_details:['household_id'],
    budget_create_invite:['household_id','request_id','ttl_seconds'],budget_join_household:['token'],
  };
  const store = user => ({
    async rpc(fn,args) {
      assert.ok(Object.hasOwn(names,fn));
      const params=names[fn].map(k=>args[k]);
      return (await sql(user,`SELECT public.${fn}(${params.map((_,i)=>'$'+(i+1)).join(',')}) AS value`,params))[0].value;
    },
    read(table, filters) {
      assert.ok(['months','entries','backlog'].includes(table));
      assert.ok(Object.keys(filters).every(k=>['household_id','id','month_id','year','month','half'].includes(k)));
      return sql(user,`SELECT * FROM ${table} WHERE `+Object.keys(filters).map((k,i)=>`${k}=$${i+1}`).join(' AND '),Object.values(filters));
    },
  });
  const a=await store(owner).rpc('budget_create_household',{name:'Demo A',request_id:randomUUID()});
  const b=await store(other).rpc('budget_create_household',{name:'Demo B',request_id:randomUUID()});
  let clock=0;
  const access=createAssistantAccess({now:()=>clock});
  const reader=access.issue({householdId:a.id,db:store(owner)});
  const writer=access.issue({householdId:a.id,db:store(owner),purchase:true});
  const editor=access.issue({householdId:a.id,db:store(owner),amounts:true});
  // Separate server-side fixture credentials to seed the staging families.
  const provisioner=randomUUID(), outsider=randomUUID();
  const api=createBudgetApi({timeZone:'Europe/Kaliningrad',now:()=>new Date('2027-01-09T22:30:00Z'),authenticate:req=>{
    const token=req.headers.get('Authorization')?.slice(7);
    if (token===provisioner) return {scopes:['read','purchase','edit','delete','manage'],db:store(owner)};
    if (token===outsider) return {scopes:['read'],db:store(other)};
    return access.authenticate(req);
  }});
  const http=createServer(async (req,res)=>{
    try {
      const chunks=[];
      let size=0;
      for await (const chunk of req) {
        size+=chunk.length;
        if (size>65536) { res.writeHead(413).end(); return; }
        chunks.push(chunk);
      }
      const result=await api(new Request('http://127.0.0.1'+req.url,{method:req.method,
        headers:req.headers,...(size ? {body:Buffer.concat(chunks)} : {})}));
      res.writeHead(result.status,Object.fromEntries(result.headers));
      res.end(await result.text());
    } catch { res.writeHead(500).end(); }
  });
  http.listen(0,'127.0.0.1');
  await once(http,'listening');
  t.after(()=>new Promise(resolve=>http.close(resolve)));
  const base='http://127.0.0.1:'+http.address().port;
  const root='/v1/households/'+a.id;
  const call = async (method,path,{body,rev,token=provisioner,key=randomUUID()}={}) => {
    const headers={'Content-Type':'application/json'};
    if (token) headers.Authorization='Bearer '+token;
    if (key) headers['Idempotency-Key']=key;
    if (rev!==undefined) headers['If-Match']='"'+rev+'"';
    const response=await fetch(base+path,{method,headers,
      ...(body===undefined?{}:{body:JSON.stringify(body)})});
    assert.equal(response.headers.get('Cache-Control'),'no-store');
    return [response.status,await response.json()];
  };
  const get=path=>call('GET',root+path);
  let period, gifts, groceries, utilities;
  await t.test('access, correct current sprint and category-specific summary',async()=>{
    assert.equal((await call('GET',root+'/periods',{token:null}))[0],401);
    assert.equal((await call('GET','/v1/households/'+b.id+'/periods',{token:reader.token}))[0],403);
    assert.equal((await call('GET',root,{token:outsider}))[0],403);
    const [createStatus, created] = await call('POST',root+'/periods',{body:{year:2027,month:1,half:1}});
    assert.equal(createStatus,201);
    period=created.row;
    assert.equal((await call('PATCH',root+'/periods/'+period.id,{body:{income:5500,saved:500},rev:period.revision}))[0],200);
    assert.equal((await call('PUT',root+'/categories',{rev:a.revision,body:{categories:[
      {id:'general',name:'Общие',color:'#223344',default:true},{id:'gifts',name:'Подарки',color:'#663311'}]}}))[0],200);
    let snap=(await get('/periods/current'))[1];
    assert.equal(snap.start,'2027-01-10'); assert.equal(snap.end,'2027-01-24');
    let [,out]=await call('POST',root+`/periods/${period.id}/entries`,{rev:snap.revision,body:{type:'planned',category:'gifts',name:'Цветы',planned:1700}});
    gifts=out.row; snap=out.month;
    [,out]=await call('POST',root+`/periods/${period.id}/entries`,{rev:snap.revision,body:{type:'planned',category:'general',name:'Продукты',planned:1200}});
    groceries=out.row; snap=out.month;
    [,out]=await call('POST',root+`/periods/${period.id}/entries`,{rev:snap.revision,body:{type:'mandatory',category:'general',name:'Коммуналка',planned:1000,actual:250}});
    assert.equal(out.row.actual,250);
    utilities=out.row;
    const [,sum]=await get('/periods/current/summary');
    assert.deepEqual(sum.categories.find(x=>x.category==='gifts'),{category:'gifts',planned:1700,actual:0,remaining:1700});
    assert.equal(sum.totals.free,1100); assert.equal(sum.totals.remaining,4750); assert.equal(sum.unpaid,750);
    const [,filtered]=await get('/periods/current/entries?category=gifts');
    assert.deepEqual(filtered.map(e=>e.id),[gifts.id]);
    assert.deepEqual((await get('/periods/current/affordability?amount=1500&entryId='+gifts.id))[1],
      {amount:1500,entryId:gifts.id,freeAfter:1100,shortfall:0,fits:true,entryRemainingAfter:200});
    assert.equal((await get('/periods/current/affordability?amount=1500'))[1].fits,false);
    assert.deepEqual((await get('/periods/current/funding-sources'))[1],{free:1100,saved:500,reserve:0});
  });
  await t.test('purchase only adds fact; save and retry preserve plan and revisions',async()=>{
    const row=root+'/entries/'+gifts.id, req={rev:gifts.revision,token:writer.token,key:randomUUID(),body:{amount:1500,actual_before:0}};
    assert.equal((await call('POST',row+'/purchases',{...req,token:reader.token}))[0],403);
    assert.equal((await call('POST',row+'/purchases',{...req,body:{...req.body,actual_before:1}}))[0],409);
    const [status,out]=await call('POST',row+'/purchases',req);
    assert.equal(status,200); assert.equal(out.row.planned,1700); assert.equal(out.row.actual,1500);
    assert.deepEqual(await call('POST',row+'/purchases',req),[status,out]);
    assert.equal((await call('POST',row+'/purchases',{...req,body:{...req.body,amount:1400}}))[0],409);
    assert.equal((await call('POST',row+'/purchases',{...req,key:randomUUID()}))[0],409);
    assert.equal((await call('PATCH',row,{token:writer.token,rev:out.row.revision,body:{planned:2000}}))[0],403);
    gifts=out.row;
  });
  await t.test('explicit plan/fact can be edited in any category without redistributing totals',async()=>{
    const row=root+'/entries/'+gifts.id;
    assert.equal((await call('PATCH',row,{body:{planned:2000}}))[0],428);
    assert.equal((await call('PATCH',row,{rev:gifts.revision,body:{actual:12.345}}))[0],400);
    const [status,out]=await call('PATCH',row,{rev:gifts.revision,body:{planned:2000.25,actual:1250}});
    assert.equal(status,200);
    assert.equal(out.row.planned,2000.25); assert.equal(out.row.actual,1250);
    assert.equal((await call('PATCH',row,{rev:gifts.revision,body:{planned:1}}))[0],409);
    const [,ordinary]=await call('PATCH',root+'/entries/'+groceries.id,{rev:groceries.revision,body:{planned:1400,actual:300}});
    assert.equal(ordinary.row.category,'general');
    const [,sum]=await get('/periods/current/summary');
    assert.deepEqual(sum.categories.find(x=>x.category==='gifts'),{category:'gifts',planned:2000.25,actual:1250,remaining:750.25});
    gifts=out.row;
    groceries=ordinary.row;
  });
  await t.test('amounts-only grants can set exact values but cannot buy, delete or move money from reserves',async()=>{
    const row=root+'/entries/'+gifts.id;
    const c={token:editor.token,rev:gifts.revision,body:{planned:2200},key:randomUUID()};
    assert.equal((await call('PATCH',row+'/amounts',{...c,token:reader.token}))[0],403);
    assert.equal((await call('PATCH',row+'/amounts',{...c,token:writer.token}))[0],403);
    assert.equal((await call('PATCH',row+'/amounts',{...c,body:{category:'general'}}))[0],400);
    assert.equal((await call('PATCH',root+'/entries/'+utilities.id+'/amounts',{...c,rev:utilities.revision}))[0],404);
    assert.equal((await call('POST',row+'/purchases',{...c,body:{amount:50,actual_before:gifts.actual}}))[0],403);
    assert.equal((await call('PATCH',row,c))[0],403);
    assert.equal((await call('DELETE',row,{token:editor.token,rev:gifts.revision}))[0],403);
    assert.equal((await call('POST',row+'/cover',{token:editor.token,rev:gifts.revision,body:{source:'saved',month_id:period.id}}))[0],403);
    const [status,out]=await call('PATCH',row+'/amounts',c);
    assert.equal(status,200); assert.equal(out.row.planned,2200); assert.equal(out.row.actual,1250);
    assert.deepEqual(await call('PATCH',row+'/amounts',c),[status,out]);
    const [factStatus,fact]=await call('PATCH',row+'/amounts',{...c,rev:out.row.revision,key:randomUUID(),body:{actual:1300}});
    assert.equal(factStatus,200); assert.equal(fact.row.actual,1300); assert.equal(fact.row.planned,2200);
    gifts=fact.row;
  });
  await t.test('out-of-plan, cover, backlog round-trip, copy, savings and invites',async()=>{
    let p=(await get('/periods/current'))[1];
    const [quickStatus,quick]=await call('POST',root+`/periods/${p.id}/unplanned-expenses`,{rev:p.revision,
      body:{source:'saved',amount:100,category:'general',name:'Разовое'}});
    assert.equal(quickStatus,200); assert.equal(quick.month.saved,400);
    let [,state]=await call('PATCH',root+'/entries/'+groceries.id,{rev:groceries.revision,body:{actual:1500}});
    let [,covered]=await call('POST',root+'/entries/'+groceries.id+'/cover',{rev:state.month.revision,body:{month_id:p.id,source:'saved'}});
    assert.equal(covered.row.planned,1500); assert.equal(covered.month.saved,300);
    let [backStatus,moved]=await call('POST',root+'/entries/'+covered.row.id+'/move-to-backlog',{rev:covered.row.revision});
    assert.equal(backStatus,200); assert.equal((await get('/backlog'))[1].length,1);
    let [returnStatus,returned]=await call('POST',root+'/backlog/'+moved.row.id+'/move-to-period',{
      rev:moved.row.revision,body:{month_id:p.id,expected_month_revision:moved.month.revision}});
    assert.equal(returnStatus,200); assert.equal(returned.row.actual,0);
    let [copyStatus,copied]=await call('POST',root+'/periods',{rev:returned.month.revision,
      body:{year:2027,month:1,half:2,copy_from_id:p.id}});
    assert.equal(copyStatus,201); assert.equal(copied.row.income,0);
    const [,copyEntries]=await get('/periods/'+copied.row.id+'/entries');
    assert.ok(copyEntries.length && copyEntries.every(row=>row.actual===0));
    const [balanceStatus]=await call('PATCH',root+'/savings/balance',{rev:copied.row.revision,
      body:{month_id:copied.row.id,savings_opening_balance:800}});
    assert.equal(balanceStatus,200); assert.equal((await get('/savings'))[1].balance,800);
    const [inviteStatus,invite]=await call('POST',root+'/invites',{body:{}});
    assert.equal(inviteStatus,201); assert.ok(invite.token); assert.equal((await get('/members'))[1].length,1);
  });
  await t.test('assistant keys expire and can be revoked while HTTP stays up',async()=>{
    assert.equal((await call('GET',root+'/periods/current/summary',{token:reader.token}))[0],200);
    writer.revoke();
    assert.equal((await call('GET',root+'/periods/current/summary',{token:writer.token}))[0],401);
    assert.equal((await call('POST',root+'/entries/'+gifts.id+'/purchases',{token:writer.token,
      body:{amount:1500,actual_before:gifts.actual},rev:gifts.revision}))[0],401);
    const short=access.issue({householdId:a.id,db:store(owner),ttlMs:100});
    clock=100;
    assert.equal((await call('GET',root+'/periods/current/summary',{token:short.token}))[0],401);
    assert.equal((await call('GET',root+'/periods/current/summary',{token:reader.token}))[0],200);
    const [,sum]=await call('GET',root+'/periods/current/summary',{token:reader.token});
    assert.equal(sum.categories.find(x=>x.category==='gifts').actual,1300);
  });
});

test('PostgREST bridge uses a scoped query, user credentials and no direct writes', async()=>{
  const {createPostgrestStore}=await import('../api/postgrest.mjs');
  const calls=[];
  const store=createPostgrestStore({url:'https://demo.invalid/',publishableKey:'test-publishable',userAccessToken:'test-user',
    fetcher:async(url, opts)=>{
      calls.push({url,opts});
      return Response.json(url.pathname.includes('/rpc/') ? {row:{id:1}} :
        url.searchParams.get('offset')==='0'? [{id:1}]:[]);
    }});
  assert.deepEqual(await store.read('months',{household_id:'demo',id:1}),[{id:1}]);
  assert.throws(()=>store.rpc('delete_everything',{}),/not allowed/);
  await assert.rejects(store.read('entries',{id:1}),/household-scoped/);
  assert.deepEqual(await store.rpc('budget_mutate',{operation:'update_entry'}),{row:{id:1}});
  assert.equal(calls[0].url.searchParams.get('household_id'),'eq.demo');
  assert.equal(calls[0].opts.headers.Authorization,'Bearer test-user');
  assert.equal(calls[2].opts.method,'POST');
  assert.equal(calls[2].opts.redirect,'error');
});

test('OpenAPI contains unique path shapes and correct path parameters',()=>{
  const spec=JSON.parse(read('docs/budget-api-v1.openapi.json'));
  const unique=new Set();
  for (const [path,methods] of Object.entries(spec.paths)) {
    const shape=path.replace(/\{\w+\}/g,'{}');
    assert.ok(!unique.has(shape),path); unique.add(shape);
    const vars=[...path.matchAll(/\{(\w+)\}/g)].map(m=>m[1]).sort();
    for (const op of Object.values(methods))
      assert.deepEqual(op.parameters.filter(p=>p.in==='path').map(p=>p.name).sort(),vars,path);
  }
  assert.ok(unique.size>=20);
});
