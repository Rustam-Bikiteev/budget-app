const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {PGlite}=require('@electric-sql/pglite');
const read=f=>fs.readFileSync(path.resolve(__dirname,'..',f),'utf8');

test('four daily budget operations are scoped, atomic and idempotent',async t=>{
  const db=new PGlite(); t.after(()=>db.close());
  for(const f of ['tests/fixtures/budget-auth.sql','supabase/migrations/001_households.sql','supabase/migrations/002_category_removal.sql']) await db.exec(read(f));
  await db.exec('CREATE ROLE service_role NOLOGIN BYPASSRLS');
  await db.exec(read('api/family-write/install.sql'));
  await db.exec(read('api/family-actions/install.sql'));

  const a=randomUUID(),b=randomUUID(),buy='a'.repeat(64), add='b'.repeat(64), pay='c'.repeat(64), move='d'.repeat(64), undo='e'.repeat(64);
  await db.query("INSERT INTO public.households(id,name) VALUES($1,'A'),($2,'B')",[a,b]);
  await db.query('INSERT INTO public.months(household_id,year,month,half,income) VALUES($1,2026,12,1,10000),($1,2026,12,2,10000),($2,2026,12,1,10000)',[a,b]);
  await db.query(`INSERT INTO public.entries(household_id,month_id,type,category,planned,actual,name,is_reserve)
    VALUES($1,1,'planned','general',4000,3000,'Бензин',false),
      ($1,1,'planned','general',1500,200,'Кафе',false),($1,1,'mandatory','general',9000,0,'ЖКХ',false),
      ($1,1,'mandatory','general',2000,0,'Резерв',true),($1,2,'planned','general',500,0,'Позже',false),
      ($2,3,'planned','general',900,0,'Другая семья',false)`,[a,b]);
  await db.query('INSERT INTO budget_dot_write.binding(household_id) VALUES($1)',[a]);
  await db.query('INSERT INTO budget_dot_actions.binding(household_id) VALUES($1)',[a]);
  await db.query("INSERT INTO budget_dot_write.keys(digest,scope,expires_at) VALUES($1,'purchase',statement_timestamp()+interval '2 minutes')",[buy]);
  for(const [k,s] of [[add,'new_expense'],[pay,'payment'],[move,'reallocate'],[undo,'undo']])
    await db.query("INSERT INTO budget_dot_actions.keys(digest,scope,expires_at) VALUES($1,$2,statement_timestamp()+interval '2 minutes')",[k,s]);
  await db.exec('SET ROLE service_role');
  const action=async(k,s,p,r=randomUUID())=>(await db.query('SELECT public.budget_dot_daily_action($1,$2,$3,$4) value',[k,s,r,p])).rows[0].value;
  const purchase=async(id,rev,amount,base,r)=>(await db.query('SELECT public.budget_dot_write_entry($1,$2,$3,$4,$5,$6) value',
    [buy,'purchase',id,rev,r,{amount,actual_before:base}])).rows[0].value;

  await t.test('undo uses the exact receipt and refuses later edits or repeated compensation',async()=>{
    const source=randomUUID(), correction=randomUUID();
    assert.equal((await purchase(1,1,1000,3000,source)).row.actual,4000);
    const u=await action(undo,'undo',{of:source},correction);
    assert.deepEqual([u.row.planned,u.row.actual,u.row.revision,u.period.revision],[4000,3000,3,3]);
    assert.deepEqual(await action(undo,'undo',{of:source},correction),u);
    assert.equal((await action(undo,'undo',{of:source})).error,'already_undone');
    const later=randomUUID();
    assert.equal((await purchase(1,3,500,3000,later)).row.actual,3500);
    assert.equal((await purchase(1,4,50,3500,randomUUID())).row.actual,3550);
    assert.equal((await action(undo,'undo',{of:later})).error,'revision_conflict');
  });

  await t.test('new expense preserves distinct planned and unplanned semantics and never draws savings',async()=>{
    const common={year:2026,month:12,half:1,category:'general',name:'Цветы',amount:1500};
    const r=randomUUID(), planned=await action(add,'new_expense',{...common,mode:'planned'},r);
    assert.deepEqual([planned.row.planned,planned.row.actual],[1500,0]);
    assert.deepEqual(await action(add,'new_expense',{...common,mode:'planned'},r),planned);
    assert.equal((await action(add,'new_expense',{...common,mode:'unplanned'},r)).error,'request_mismatch');
    assert.equal((await action(add,'new_expense',{...common,name:' цветы ',mode:'unplanned'})).error,'entry_exists');
    assert.equal((await action(add,'new_expense',{...common,name:'Спонтанное',mode:'unplanned',source:'saved'})).error,'invalid_payload');
    const unplanned=await action(add,'new_expense',{...common,name:'Спонтанное',mode:'unplanned'});
    assert.deepEqual([unplanned.row.planned,unplanned.row.actual],[1500,1500]);
  });

  await t.test('payment supports full or partial fact, whereas reserve and mismatched keys are rejected',async()=>{
    const q=await action(pay,'payment',{id:3},null);
    assert.deepEqual([q.row.planned,q.row.actual],[9000,0]);
    const partial=await action(pay,'payment',{id:3,revision:q.row.revision,actual:4000});
    assert.deepEqual([partial.row.paid,partial.row.remaining],[false,5000]);
    const full=await action(pay,'payment',{id:3,revision:partial.row.revision,paid:true});
    assert.deepEqual([full.row.actual,full.row.paid,full.row.remaining],[9000,true,0]);
    const excess=await action(pay,'payment',{id:3,revision:full.row.revision,actual:9500});
    const stillPaid=await action(pay,'payment',{id:3,revision:excess.row.revision,paid:true});
    assert.equal(stillPaid.row.actual,9500);
    assert.equal((await action(pay,'payment',{id:4,revision:1,actual:5})).error,'not_found');
    assert.equal((await action(move,'payment',{id:3},null)).error,'scope_denied');
    assert.equal((await action(buy,'payment',{id:3},null)).error,'unauthenticated');
  });

  await t.test('transfer keeps actuals and total plan intact, and fails without touching either side',async()=>{
    const from=(await action(move,'reallocate',{id:2},null)).row;
    const to=(await action(move,'reallocate',{id:1},null)).row;
    const p={from_id:from.id,to_id:to.id,from_revision:from.revision,to_revision:to.revision,amount:300};
    assert.equal((await action(move,'reallocate',{...p,to_id:5,to_revision:1})).error,'different_periods');
    assert.equal((await action(move,'reallocate',{...p,to_id:6,to_revision:1})).error,'not_found');
    assert.equal((await action(move,'reallocate',{...p,amount:1301})).error,'amount_unavailable');
    assert.equal((await action(move,'reallocate',{...p,to_revision:1})).error,'revision_conflict');
    assert.equal((await action(move,'reallocate',{id:2},null)).row.planned,1500);
    const r=randomUUID(), done=await action(move,'reallocate',p,r);
    assert.deepEqual([done.row.planned,done.row.actual,done.destination.planned,done.destination.actual],[1200,200,4300,3550]);
    assert.deepEqual(await action(move,'reallocate',p,r),done);
  });
  await db.exec('RESET ROLE; SET ROLE authenticated');
  await assert.rejects(action(pay,'payment',{id:3},null),/permission denied/);
});

test('Edge validates path and scope before dispatch and pins the worker to the two Budget projects',async t=>{
  let handler, seen=[];
  let origin='https://other.invalid';
  global.Deno={env:{get:n=>n==='SUPABASE_URL'?origin:'fake-server-key'},serve:fn=>{handler=fn;}};
  const real=global.fetch;
  global.fetch=async (url,req)=>{seen.push({url,params:JSON.parse(req.body)});return Response.json({row:{planned:1500,actual:0}});};
  t.after(()=>{global.fetch=real;delete global.Deno;});
  await assert.rejects(import('../api/family-actions/index.mjs?prod'),/Budget project required/);
  origin='https://sadnicgqirsyinzaaoea.supabase.co';
  await import('../api/family-actions/index.mjs');
  const base=origin+'/functions/v1/budget-family-actions/v1';
  const headers={Authorization:'Bearer '+'a'.repeat(64),'Idempotency-Key':randomUUID()};
  assert.equal((await handler(new Request(base+'/payments',{headers}))).status,405);
  assert.equal((await handler(new Request(base+'/undo',{method:'POST',headers:{},body:'{}'}))).status,401);
  assert.equal((await handler(new Request(base+'/new-expenses?household=other',{method:'POST',headers,body:'{}'}))).status,404);
  assert.equal((await handler(new Request(base+'/reallocations',{method:'POST',headers:{Authorization:headers.Authorization},body:'{}'}))).status,400);
  assert.deepEqual(seen,[]);
  assert.equal((await handler(new Request(base+'/quotes/payment/11',{headers}))).status,200);
  assert.equal(seen[0].params.p_scope,'payment'); assert.equal(seen[0].params.p_request,null);
  assert.deepEqual(seen[0].params.p_payload,{id:11});
  const body={of:randomUUID()};
  const out=await handler(new Request(base+'/undo',{method:'POST',headers,body:JSON.stringify(body)}));
  assert.equal(out.headers.get('Cache-Control'),'no-store');
  assert.equal(seen[1].params.p_scope,'undo'); assert.deepEqual(seen[1].params.p_payload,body);
  assert.equal(seen[1].url,origin+'/rest/v1/rpc/budget_dot_daily_action');
});
