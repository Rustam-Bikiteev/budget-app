const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const read = file=>fs.readFileSync(path.resolve(__dirname,'..',file),'utf8');

test('family read SQL gates one household without granting execution to app users',async t=>{
  const db=new PGlite(); t.after(()=>db.close());
  await db.exec(read('tests/fixtures/budget-auth.sql'));
  await db.exec(read('supabase/migrations/001_households.sql'));
  await db.exec('CREATE ROLE service_role NOLOGIN BYPASSRLS');
  await db.exec(read('api/family-read/install.sql'));
  const a='11111111-1111-1111-1111-111111111111', b='22222222-2222-2222-2222-222222222222';
  const key='a'.repeat(64), revoked='b'.repeat(64);
  await db.query("INSERT INTO public.households(id,name) VALUES($1,'A'),($2,'B')",[a,b]);
  await db.query('INSERT INTO public.months(household_id,year,month,half,income) VALUES($1,2026,12,1,1234),($2,2026,12,1,5678)',[a,b]);
  await db.exec("INSERT INTO public.entries(household_id,month_id,type,category,planned,name) SELECT household_id,id,'planned','general',5,household_id::text FROM public.months");
  await db.query('INSERT INTO budget_dot_read.binding(household_id) VALUES($1)',[a]);
  await db.query("INSERT INTO budget_dot_read.keys(digest,expires_at) VALUES($1,statement_timestamp()+interval '1 minute')",[key]);
  await db.query("INSERT INTO budget_dot_read.keys(digest,issued_at,expires_at) VALUES($1,statement_timestamp()-interval '2 minutes',statement_timestamp()-interval '1 minute')",[revoked]);
  await db.exec('SET ROLE budget_dot_snapshot_role');
  assert.deepEqual((await db.query('SELECT id FROM public.households')).rows,[{id:a}]);
  await assert.rejects(db.exec('UPDATE public.months SET income=0'),/permission denied/);
  await db.exec('RESET ROLE; SET ROLE service_role');
  await assert.rejects(db.query('SELECT id FROM public.households'),/permission denied/);
  const get=async (id,month=12)=>(await db.query('SELECT public.budget_dot_snapshot($1,2026,$2,1) payload',[id,month])).rows[0].payload;
  const snapshot=await get(key);
  assert.equal(snapshot.period.income,1234);
  assert.deepEqual(snapshot.entries.map(v=>v.name),[a]);
  assert.equal((await get(key,11)).period,null);
  assert.equal(await get(revoked),null);
  await db.exec('RESET ROLE; SET ROLE authenticated');
  await assert.rejects(get(key),/permission denied/);
  await db.exec('RESET ROLE; DELETE FROM budget_dot_read.binding; SET ROLE service_role');
  assert.equal(await get(key),null);
});

test('read-only HTTP slice uses budget math, filters detail and denies mutations before DB', async t=>{
  const original=global.fetch;
  let serve,calls=[], overrun=false, fundedSnapshot;
  global.Deno={env:{get:n=>n==='SUPABASE_URL'?'https://sadnicgqirsyinzaaoea.supabase.co':'fake-server-key'},
    serve:fn=>{serve=fn;}};
  global.fetch=async (url,req)=>{
    calls.push({url,body:JSON.parse(req.body)});
    if (fundedSnapshot) return Response.json(fundedSnapshot);
    return Response.json({period:{year:2026,month:12,half:2,income:2500,saved:0,transferred:null},
      categories:[{id:'gifts',name:'Подарки'}],entries:[
        {id:1,type:'planned',category:'gifts',name:'Цветы',planned:1700,actual:1500,is_reserve:false}, ...(overrun ? [{id:2,type:'mandatory',category:'general',name:'Платёж',planned:100,actual:130,is_reserve:false}] : [])]});
  };
  t.after(()=>{global.fetch=original; delete global.Deno;});
  await import('../api/family-read/index.mjs');
  const url='https://invalid.invalid/functions/v1/budget-family-read/v1/snapshot?period=2026-12-2';
  const headers={Authorization:'Bearer '+'a'.repeat(64)};
  assert.equal((await serve(new Request(url,{method:'PATCH',headers}))).status,405);
  assert.equal((await serve(new Request(url))).status,401);
  assert.equal((await serve(new Request(url+'&household=other',{headers}))).status,400);
  assert.equal(calls.length,0);
  const response=await serve(new Request(url,{headers}));
  assert.equal(response.status,200); assert.equal(response.headers.get('Cache-Control'),'no-store');
  const snap=await response.json();
  assert.equal(snap.period.end,'2027-01-09'); assert.equal(snap.totals.remaining,1000);
  assert.equal(snap.categories[0].remaining,200); assert.equal('entries' in snap,false);
  assert.equal((await (await serve(new Request(url+'&details=1',{headers}))).json()).entries.length,1);
  assert.equal(calls[0].url,'https://sadnicgqirsyinzaaoea.supabase.co/rest/v1/rpc/budget_dot_snapshot');
  assert.deepEqual(Object.keys(calls[0].body),['p_digest','p_year','p_month','p_half']);
  overrun=true;
  const corrected=await (await serve(new Request(url,{headers}))).json();
  assert.equal(corrected.totals.mand,100);
  assert.equal(corrected.totals.remaining,870);
  assert.equal(corrected.totals.free,670);

  // The UI receives raw sprint links, the HTTP adapter receives the SQL summary.
  const { state, applyPeriodData } = await import('../shared/period-state.mjs');
  const { cloudSummary } = await import('../shared/domain.mjs');
  state.sprintLinks = {
    funding: { pots: [{id:1},{id:2}], funding: 50 },
    contributions: {
      plan: [{id:1,amount:50},{id:2,amount:60}],
      contributions: [{pot_id:1,amount:80},{pot_id:2,amount:20}],
    },
  };
  const period = { year:2026, month:12, half:2, income:1000, saved:100 };
  const entries = [
    { type:'mandatory', planned:100, actual:130 },
    { type:'mandatory', planned:70, actual:20 },
    { type:'mandatory', planned:50, actual:30, is_reserve:true },
    { type:'planned', category:'gifts', planned:200, actual:250 },
  ];
  fundedSnapshot = { period, entries, categories:[], savingsDetail:{funding:50,toSetAside:40} };
  for (const [actual, allocated, free, remaining] of [[250,250,440,550],[150,200,490,650]]) {
    entries[3].actual = actual;
    applyPeriodData({month:period, entries});
    const snapshot = await (await serve(new Request(url,{headers}))).json();
    assert.deepEqual(snapshot.totals, {
      mand:190, mandPaid:100, mandActual:150, available:1050, mandatoryUsed:220,
      reserved:140, life:690, allocated, spent:actual, free, remaining,
    });
    assert.deepEqual(cloudSummary(state), snapshot.totals);
    assert.equal(snapshot.unpaid, 50);
    assert.equal(snapshot.categories[0].remaining, 200 - actual);
  }
});
