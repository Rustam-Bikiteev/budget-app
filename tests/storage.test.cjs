const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createSupabaseAdapter, cloudErrorMessage } = require('../storage/supabase.mjs');
const { storageContract } = require('./storage-contract.mjs');
const { postgrestFixture } = require('./supabase-fixture.cjs');
const { PGlite } = require('@electric-sql/pglite');

test('Supabase adapter executes unchanged CRUD/copy/move contract through real PostgreSQL RPC', async t => {
  const db = new PGlite(); t.after(() => db.close());
  await db.exec(readFileSync('tests/fixtures/budget-auth.sql','utf8'));
  await db.exec(readFileSync('supabase/migrations/001_households.sql','utf8'));
  await db.exec("SET ROLE authenticated; SET request.jwt.claims = '{\"sub\":\"00000000-0000-0000-0000-000000000001\"}'");
  const family = (await db.query("SELECT budget_create_household('Transport test',$1) AS value",[crypto.randomUUID()])).rows[0].value;
  const client = {
    from(table) {
      assert.ok(['months','entries','backlog'].includes(table));
      let single = false; const filters = [];
      const q = { select() { return q; }, eq(key,value) { assert.ok(['household_id','id','month_id'].includes(key)); filters.push([key,value]); return q; },
        order() { return q; }, single() { single = true; return q; },
        async then(resolve,reject) {
          try {
            const result = await db.query(`SELECT coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) AS rows FROM public.${table} t WHERE ${filters.map(([key],i)=>`${key}=$${i+1}`).join(' AND ')}`,filters.map(x=>x[1]));
            const rows = result.rows[0].rows; return resolve({ data: single ? rows[0] : rows, error: null });
          } catch(error) { return reject(error); }
        } };
      return q;
    },
    async rpc(name,args) {
      assert.equal(name,'budget_mutate');
      try { return { data: (await db.query('SELECT budget_mutate($1,$2,$3,$4::jsonb) AS value',[args.household_id,args.request_id,args.operation,JSON.stringify(args.payload)])).rows[0].value }; }
      catch(error) { return { error }; }
    },
  };
  const api = createSupabaseAdapter({ client, householdId: family.id });
  const { month } = await storageContract(api);
  const reserve = await api.createEntry({ month_id: month.id, type: 'mandatory', category: 'one', name: 'Подушка', planned: 200, actual: 0, is_reserve: true });
  const expense = await api.createEntry({ month_id: month.id, type: 'planned', category: 'one', name: 'Покупка', planned: 50, actual: 100 });
  await api.coverOverrun({ month_id: month.id, id: expense.id, source: 'saved' });
  let loaded = await api.getMonth(month.id);
  assert.equal(loaded.month.saved, 50);
  assert.equal(loaded.entries.find(e => e.id === expense.id).planned, 100);
  await api.quickExpense({ month_id: month.id, source: 'reserve', amount: 20, category: 'one', name: 'Новый расход' });
  loaded = await api.getMonth(month.id);
  assert.equal(loaded.entries.find(e => e.id === reserve.id).actual, 20);
  assert.equal(loaded.entries.find(e => e.name === 'Новый расход').actual, 20);
  const snapshot = loaded.entries.find(e => e.id === expense.id);
  const updated = await api.updateEntry(expense.id, { actual: 110 });
  // Snapshot-based increments must not borrow a newer revision from the SDK cache.
  await assert.rejects(api.updateEntry(expense.id, { actual: 105 }, snapshot.revision), /Данные изменились/);
  const afterPurchase = await api.updateEntry(expense.id, { actual: 115 }, updated.revision);
  assert.equal(afterPurchase.actual, 115);
  assert.equal(afterPurchase.planned, snapshot.planned);
  loaded = await api.getMonth(month.id);
  const before = structuredClone(loaded);
  await assert.rejects(api.quickExpense({ month_id: month.id, source: 'saved', amount: 1000, category: 'one', name: 'Отказ' }), /не хватает денег/);
  assert.deepEqual(await api.getMonth(month.id), before);
  await api.deleteMonth(month.id);
  assert.ok(!(await api.listMonths()).some(row => row.id === month.id));
});

test('household-scoped reads and mutations fail closed, preserve explicit reserve and revisions', async () => {
  const fixture = postgrestFixture(), calls = fixture.calls;
  fixture.tables.months.push({ id: 1, household_id: 'a', revision: 7 }, { id: 2, household_id: 'b', revision: 3 });
  fixture.tables.entries.push({ id: 4, month_id: 1, household_id: 'a', revision: 2, type: 'mandatory', name: 'Непредвиденные', is_reserve: false });
  fixture.tables.backlog.push({ id: 8, household_id: 'a', revision: 5 });
  const api = createSupabaseAdapter({ client: fixture.client });
  await assert.rejects(api.listMonths(), /Семья не выбрана/); assert.equal(calls.length,0);
  api.setContext({ householdId: 'a' });
  assert.equal((await api.listMonths()).length,1);
  assert.equal((await api.getMonth(1)).entries[0].is_reserve,false);
  await api.listBacklog();
  const reads = calls.filter(c=>c.table);
  assert.ok(reads.every(c=>c.operation==='select' && c.filters.some(([k,v])=>k==='household_id' && v==='a')));
  fixture.client.rpc = async (name,args) => { calls.push({rpc:name,args}); return { data: { row: { id:4,revision:3 }, month: {id:1,revision:8} } }; };
  await api.updateEntry(4,{is_reserve:true});
  await api.updateMonth(1,{income:100});
  await api.backlogToEntry(8,1);
  const mutations = calls.filter(c=>c.rpc);
  assert.ok(mutations.every(c=>c.rpc==='budget_mutate' && c.args.household_id==='a' && /^[a-f0-9-]{36}$/.test(c.args.request_id)));
  assert.deepEqual(mutations[0].args.payload,{id:4,expected_revision:2,is_reserve:true});
  assert.equal(mutations[1].args.payload.expected_revision,8);
  assert.equal(mutations[2].args.payload.expected_revision,5);
  assert.equal(mutations[2].args.payload.expected_month_revision,8);
  api.setContext(null); await assert.rejects(api.listBacklog(),/Семья не выбрана/);
});

test('uncertain retry retains UUID and original revision across reload/refetch; successful intent gets a new UUID', async () => {
  const fixture=postgrestFixture(), calls=[], values=new Map();
  const requestStore={getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)};
  fixture.client.rpc=async(name,args)=> { calls.push(args); return calls.length===1 ? {error:new Error('Network timeout')} : {data:{row:{id:1,revision:9},month:{id:1,revision:9}}}; };
  let api=createSupabaseAdapter({client:fixture.client,requestStore,householdId:'a'});
  api.observe('months',{id:1,revision:7});
  await assert.rejects(api.updateMonth(1,{income:200}),/Проверьте соединение/);
  api=createSupabaseAdapter({client:fixture.client,requestStore,householdId:'a'});
  api.observe('months',{id:1,revision:8});
  await api.updateMonth(1,{income:200});
  assert.equal(calls[0].request_id,calls[1].request_id); assert.equal(calls[1].payload.expected_revision,7);
  await api.updateMonth(1,{income:200}); assert.notEqual(calls[1].request_id,calls[2].request_id);
});

test('stale conflicts preserve cached revision and context switch rejects late reads and writes', async () => {
  const fixture=postgrestFixture(), errors=[];
  const api=createSupabaseAdapter({client:fixture.client,householdId:'a',onError:e=>errors.push(e.message)});
  api.observe('months',{id:1,revision:7});
  fixture.client.rpc=async()=>({error:{code:'40001',message:'revision_conflict'}});
  await assert.rejects(api.updateMonth(1,{income:200}),/Ввод сохранён/);
  assert.match(errors[0],/Обновить данные/);
  let resolve;
  fixture.client.rpc=()=>new Promise(done=>{resolve=done;});
  const pending=api.updateMonth(1,{income:200}); api.setContext({householdId:'b'});
  resolve({data:{row:{id:1,revision:9},month:{id:1,revision:9}}}); await assert.rejects(pending,/Контекст изменился/);
  const read=api.listMonths(); api.setContext({householdId:'c'}); await assert.rejects(read,/Контекст изменился/);
});

test('PT409 is definitive: no retry, preserved revision, fresh UUID after explicit reload',async()=>{
  const fixture=postgrestFixture(),calls=[],values=new Map();
  const requestStore={getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)};
  fixture.client.rpc=async(name,args)=>{
    calls.push(args);
    return calls.length===1?{error:{code:'PT409',message:'revision_conflict'}}:{data:{row:{id:1,revision:9},month:{id:1,revision:9}}};
  };
  const api=createSupabaseAdapter({client:fixture.client,requestStore,householdId:'a'});
  api.observe('months',{id:1,revision:7});
  await assert.rejects(api.updateMonth(1,{income:200}),/Ввод сохранён/);
  assert.equal(calls.length,1);assert.equal(calls[0].payload.expected_revision,7);assert.equal(values.size,0);
  api.observe('months',{id:1,revision:8});
  await api.updateMonth(1,{income:200});
  assert.equal(calls.length,2);assert.equal(calls[1].payload.expected_revision,8);
  assert.notEqual(calls[0].request_id,calls[1].request_id);
});

test('late response from an old generation cannot clear the new generation retry journal', async () => {
  const values = new Map(), requests = [], completions = [];
  const requestStore = { getItem: k => values.get(k), setItem: (k,v) => values.set(k,v), removeItem: k => values.delete(k) };
  const client = { rpc: (_name,args) => { requests.push(args); return new Promise(resolve => completions.push(resolve)); } };
  const api = createSupabaseAdapter({ client, requestStore });
  const context = { householdId: 'a', userId: 'person' };
  api.setContext(context); api.observe('months', { id: 1, revision: 1 });
  const old = api.updateMonth(1, { income: 300 });
  api.setContext(null); api.setContext(context); api.observe('months', { id: 1, revision: 1 });
  const current = api.updateMonth(1, { income: 300 });
  completions[0]({ data: { row: { id: 1, revision: 2 }, month: { id: 1, revision: 2 } } });
  await assert.rejects(old, /Контекст изменился/);
  assert.equal(values.size, 1);
  completions[1]({ error: new Error('Network timeout') });
  await assert.rejects(current, /Проверьте соединение/);
  const retry = api.updateMonth(1, { income: 300 });
  assert.equal(requests[2].request_id, requests[1].request_id);
  completions[2]({ data: { row: { id: 1, revision: 2 }, month: { id: 1, revision: 2 } } });
  await retry; assert.equal(values.size, 0);
});

test('expected SQL/transport errors have safe Russian messages without endpoints or identifiers', () => {
  for (const error of [
    { message: 'insufficient_funds' }, { message: 'revision_conflict' }, { message: 'not_found' }, { message: 'request_mismatch' },
    { code: 'PGRST202', message: 'Could not find function public.budget_mutate in schema cache' },
    { message: 'https://private.example.invalid endpoint 00000000-0000-0000-0000-000000000001' },
  ]) {
    const result = cloudErrorMessage(error);
    assert.match(result, /[А-Яа-я]/); assert.doesNotMatch(result, /budget_|public\.|https:|00000000/);
  }
});

test('forecast GET uses one authorized RPC, fails closed and leaves writes on Edge',async()=>{
  const {emptyForecast,annualHorizon}=await import('../shared/forecast.mjs');
  const after={year:2026,month:12,half:1},goals=[{id:2,title:'Отпуск',balance:22000,target:200000,due:''}];
  const active=emptyForecast(after,goals,[],annualHorizon(after));
  active[0].income[0].amount=10000;active[0].contributions[0].amount=10000;
  const raw={inputs:{after,goals,horizonCount:25,history:[]},record:{revision:10,active,draft:null,rolling:{revision:4,halves:{}}}};
  const calls=[];let denied=false;
  const client={rpc:async(name,args)=>{
    calls.push({name,args});
    assert.equal(name,'budget_member_forecast_read');assert.equal(args.p_house,'a');
    return denied?{error:{code:'42501',message:'not_member'}}:{data:structuredClone(raw)};
  },functions:{invoke:async(path,options)=>{calls.push({path,options});return {data:{revision:11,active,draft:null}};}}};
  const api=createSupabaseAdapter({client,householdId:'a'});
  const request=()=>new Request('https://budget-demo.invalid/v1/forecast');
  const response=await api.forecastRequest(request());assert.equal(response.status,200);
  const snap=await response.json();assert.equal(snap.active.length,25);assert.equal(snap.result.goals[0].endBalance,32000);
  assert.equal(calls.length,1); // exactly one authorized read
  await api.forecastRequest(request());assert.equal(calls.length,2);
  denied=true;const deniedResponse=await api.forecastRequest(request());assert.equal(deniedResponse.status,403);
  assert.equal(calls.filter(c=>c.path).length,0);
  denied=false;
  await api.forecastRequest(new Request('https://budget-demo.invalid/v1/forecast/draft',{method:'PUT',body:JSON.stringify({revision:10,plan:active})}));
  assert.equal(calls.at(-1).path,'budget-member-forecast/v1/forecast/draft');
});

test('missing direct read RPC alone falls back to existing authorized edge and context switch rejects pending read',async()=>{
  let edge=0;const api=createSupabaseAdapter({householdId:'a',client:{
    rpc:async()=>({error:{code:'PGRST202'}}),functions:{invoke:async()=>{edge++;return {data:{revision:0,active:[],draft:null}};}}
  }});
  const get=()=>new Request('https://budget-demo.invalid/v1/forecast');
  assert.equal((await api.forecastRequest(get())).status,200);assert.equal(edge,1);
  let resolve;const second=createSupabaseAdapter({householdId:'a',client:{rpc:()=>new Promise(done=>{resolve=done;})}});
  const opening=second.forecastRequest(get());second.setContext({householdId:'b'});
  resolve({data:{}});await assert.rejects(opening,/Контекст изменился/);
});

test('forecast read made stale by a concurrent change is retried once',async()=>{
  const {emptyForecast,annualHorizon}=await import('../shared/forecast.mjs');
  const after={year:2026,month:12,half:1},goals=[{id:2,title:'Тест',balance:1000,target:5000,due:''}];
  const count=annualHorizon(after), active=emptyForecast(after,goals,[],count);
  const raw=revision=>({inputs:{after,goals,horizonCount:count,history:[]},record:{revision,active,draft:null}});
  let resolve,calls=0;
  const api=createSupabaseAdapter({householdId:'a',client:{rpc:async()=>{
    calls++;
    return calls===1?new Promise(done=>{resolve=done;}):{data:raw(2)};
  }}});
  const read=api.forecastRequest(new Request('https://fixture.invalid/v1/forecast'));
  api.observe('months',{id:1,revision:2});
  resolve({data:raw(1)});
  const response=await read;
  assert.equal(response.status,200);
  assert.equal((await response.json()).revision,2);
  assert.equal(calls,2);
});

test('sprint links use one guarded read with fallback only for missing RPC',async()=>{
  let mode='ok';const calls=[];
  const data={projection:{plannedIncome:100},funding:{total:20},contributions:{total:30},reserve:{amount:4}};
  const api=createSupabaseAdapter({householdId:'a',client:{rpc:async(name,args)=>{
    calls.push(name);
    if(name==='budget_member_sprint_links')return mode==='ok'?{data}:mode==='missing'?{error:{code:'PGRST202'}}:{error:{code:'42501'}};
    return {data:({budget_forecast_sprint:data.projection,budget_pots_funding_summary:data.funding,budget_pots_contribution_summary:data.contributions,budget_pots_legacy_reserve:data.reserve})[name]};
  }}});
  const get=()=>api.getSprintLinks({year:2026,month:12,half:2},1);
  assert.deepEqual(await get(),{...data,unavailable:false});assert.equal(calls.length,1);
  mode='denied';assert.equal((await get()).unavailable,true);assert.equal(calls.length,2);
  mode='missing';assert.deepEqual(await get(),{...data,unavailable:false});assert.equal(calls.length,7);
  assert.deepEqual(await get(),{...data,unavailable:false});assert.equal(calls.length,11);
});

test('late list responses cannot roll back the revision sent by the next write', async () => {
  const calls = [], pending = [];
  const client = {
    from() {
      const q = { select: () => q, eq: () => q, order: () => q,
        then(resolve) { pending.push(revision => resolve({data:[{id:1,revision}]})); } };
      return q;
    },
    rpc(name,args) { calls.push(args.payload); return { data: {} }; },
  };
  const api = createSupabaseAdapter({client, householdId:'a'});
  const first = api.listMonths(), second = api.listMonths();
  await Promise.resolve();
  pending[1](2); await second;
  pending[0](1); await first;
  await api.updateMonth(1,{income:42});
  assert.equal(calls[0].expected_revision,2);
});

test('snapshot stages revisions until accepted and fails closed on ACL errors', async () => {
  const calls = [];
  let denied = false;
  const api = createSupabaseAdapter({householdId:'a',client:{rpc(name,args) {
    calls.push({name,args});
    if (name==='budget_mutate') return {data:{}};
    if (denied) return {error:{code:'42501',message:'not_member'}};
    return {data:{months:[{id:1,revision:4}],entries:[],backlog:[],links:{projection:{income:1}}}};
  }}});
  const period = {year:2027,month:1,half:2};
  api.observe('months',{id:1,revision:2});
  const snapshot = await api.getSnapshot(period);
  assert.deepEqual(calls,[{name:'budget_member_snapshot',args:{p_house:'a',p_year:2027,p_month:1,p_half:2}}]);
  assert.equal(snapshot.links.projection.income,1);
  await api.updateMonth(1,{income:1});
  assert.equal(calls.at(-1).args.payload.expected_revision,2);
  snapshot.publish();
  await api.updateMonth(1,{income:2});
  assert.equal(calls.at(-1).args.payload.expected_revision,4);
  denied = true;
  await assert.rejects(api.getSnapshot(period),/Нет доступа/);
  api.setContext({householdId:'b'});
  assert.throws(snapshot.publish,/Контекст/);
});

test('older mutation receipt cannot confirm an obsolete fact after a concurrent update', async () => {
  let finish;
  const api = createSupabaseAdapter({householdId:'a',client:{rpc:()=>new Promise(resolve=>{finish=resolve;})}});
  api.observe('entries',{id:2,revision:1,actual:10});
  const write = api.updateEntry(2,{actual:20});
  api.observe('entries',{id:2,revision:3,actual:30});
  finish({data:{row:{id:2,revision:2,actual:20}}});
  await assert.rejects(write,/Данные изменились/);
});

test('late read and staged screen cannot resurrect a deleted month or its entries', async () => {
  const fixture = postgrestFixture();
  const month = {id:1,revision:1,year:2027,month:1,half:1,household_id:'a'};
  const entry = {id:2,month_id:1,revision:1,household_id:'a'};
  const api = createSupabaseAdapter({client:fixture.client,householdId:'a'});
  fixture.tables.months.push(month);
  fixture.client.rpc = name => ({data:name==='budget_member_snapshot'
    ? {months:[month],entries:[entry],backlog:[],links:{}} : {row:month}});
  const screen = await api.getSnapshot(month);
  screen.publish();
  const delayed = await api.getSnapshot(month);
  let release;
  const from = fixture.client.from;
  fixture.client.from = table => {
    const q = from(table);
    q.then = resolve => { release = () => resolve({data:[month],count:1}); };
    return q;
  };
  const old = api.listMonths();
  await api.deleteMonth(1);
  release();
  assert.deepEqual(await old,[]);
  assert.throws(delayed.publish,/Данные изменились/);
  assert.throws(()=>api.updateMonth(1,{income:1}),/Перечитайте/);
  assert.throws(()=>api.updateEntry(2,{actual:1}),/Перечитайте/);
});

test('missing snapshot RPC is retried in the same session after deployment', async t => {
  t.mock.timers.enable({apis:['Date'],now:1000});
  const fixture = postgrestFixture();
  let snapshots = 0;
  fixture.client.rpc = name => {
    if (name!=='budget_member_snapshot') return {data:{}};
    if (++snapshots===1) return {error:{code:'PGRST202'}};
    return {data:{months:[],entries:[],backlog:[],links:{projection:{income:999}}}};
  };
  const api = createSupabaseAdapter({client:fixture.client,householdId:'a'});
  const period = {year:2027,month:1,half:1};
  await api.getSnapshot(period);
  await api.getSnapshot(period);
  assert.equal(snapshots,1);
  t.mock.timers.tick(60_001);
  assert.equal((await api.getSnapshot(period)).links.projection.income,999);
  assert.equal(snapshots,2);
});

test('late entry update cannot return a deleted row to the caller', async () => {
  let finish;
  const entry = {id:2,month_id:1,revision:1,actual:10};
  const api = createSupabaseAdapter({householdId:'a',client:{rpc(name,args) {
    if (args.operation==='delete_entry') return {data:{row:entry}};
    return new Promise(resolve=>{finish=resolve;});
  }}});
  api.observe('entries',entry);
  const write = api.updateEntry(2,{actual:20});
  api.observe('entries',{...entry,revision:2,actual:20});
  await api.deleteEntry(2);
  finish({data:{row:{...entry,revision:2,actual:20}}});
  await assert.rejects(write,/Данные изменились/);
  assert.throws(()=>api.updateEntry(2,{actual:30}),/Перечитайте/);
});

test('fallback reads an old sprint, savings and backlog beyond a PostgREST cap',async()=>{
  for(const cap of [1000,137]){
    const {client,tables}=postgrestFixture(cap);
    client.rpc=async name=>name==='budget_member_snapshot'?{error:{code:'PGRST202'}}:{data:{}};
    for(const household_id of ['b','a']){
      for(let i=0;i<1005;i++){
        const row={household_id,id:i+1,revision:1};
        tables.months.push({...row,year:2068-Math.floor(i/24),month:12-Math.floor(i%24/2),half:2-i%2,saved:1});
        tables.entries.push({...row,month_id:1005,actual:household_id==='a'?1:10});
        tables.backlog.push({...row,planned:1});
      }
    }
    const api=createSupabaseAdapter({client,householdId:'a'});
    const snapshot=await api.getSnapshot(tables.months.at(-1));
    snapshot.publish();
    assert.equal(snapshot.months.reduce((sum,m)=>sum+m.saved,0),1005);
    const {savingsThroughPeriod}=await import("../shared/domain.mjs");
    snapshot.months.at(-2).savings_opening_balance=42;
    assert.equal(savingsThroughPeriod(snapshot.months,snapshot.months[0]),1046);
    assert.equal(snapshot.backlog.length,1005);
    assert.equal(snapshot.entries.reduce((sum,e)=>sum+e.actual,0),1005);
    assert.equal((await api.getMonth(1005)).entries.length,1005);
  }
});

test('fallback refuses duplicate pages and changing counts',async()=>{
  for(const count of [2,3]){
    let offset;
    const client={from(){
      return {select(){return this;},eq(){return this;},order(){return this;},
        range(start){offset=start;return {data:[{id:1}],count:start?count:2};}};
    }};
    const api=createSupabaseAdapter({client,householdId:'a'});
    await assert.rejects(api.listMonths(),/Данные изменились/);
    assert.equal(offset,1);
  }
});
