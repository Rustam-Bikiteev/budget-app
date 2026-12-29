const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const read=f=>readFileSync(join(__dirname,'..',f),'utf8');

test('goal metadata and exact, idempotent family-scoped pot transfers leave actuals and history unchanged',async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  for(const name of ['tests/fixtures/budget-auth.sql','supabase/migrations/001_households.sql','supabase/migrations/003_savings_adjustment.sql'])
    await db.exec(read(name));
  await db.exec('CREATE ROLE service_role NOLOGIN');
  await db.exec(read('api/pots/install.sql'));
  const a=randomUUID(), b=randomUUID(), untouched=randomUUID();
  const alice='00000000-0000-0000-0000-000000000001', bob='00000000-0000-0000-0000-000000000002';
  const sql=(q,args)=>db.query(q,args);
  const scalar=async(q,args)=>(await sql(q,args)).rows[0].value;
  const asRole=async (role,fn)=>{
    await db.exec('SET ROLE '+role);
    try {return await fn();} finally {await db.exec('RESET ROLE');}
  };
  const pickUser=id=>sql("SELECT set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:id})]);
  await sql("INSERT INTO public.households(id,name) VALUES($1,'A'),($2,'B'),($3,'C')",[a,b,untouched]);
  await sql("INSERT INTO public.household_members(household_id,user_id,role) VALUES($1,$2,'owner'),($3,$4,'owner'),($5,$2,'owner')",[a,alice,b,bob,untouched]);
  const aMonth=await scalar("INSERT INTO public.months(household_id,year,month,half,saved,income) VALUES($1,2020,1,1,7000.13,100000) RETURNING id AS value",[a]);
  await sql("INSERT INTO public.months(household_id,year,month,half,saved,income) VALUES($1,2020,1,1,5100,95000)",[b]);
  await sql("INSERT INTO public.entries(household_id,month_id,type,category,name,planned,actual) VALUES($1,$2,'planned','general','Existing expense',500,225.38)",[a,aMonth]);
  for(const id of [a,b]) await asRole('service_role',()=>scalar(
    "SELECT public.budget_pots_init($1,'2020-01-10') AS value",[id]));
  for(const name of ['api/pots/funding.sql','api/pots/contributions.sql','api/pots/goals.sql','api/pots/goals-allow-opening-edit.sql','api/pots/goal-balance.sql','api/pots/reset-opening.sql','supabase/migrations/008_pot_goal_mode.sql'])
    await db.exec(read(name));
  const history=()=>scalar(`SELECT jsonb_build_object(
    'months',(SELECT jsonb_agg(to_jsonb(m) ORDER BY id) FROM public.months m),
    'entries',(SELECT jsonb_agg(to_jsonb(e) ORDER BY id) FROM public.entries e),
    'contributions',(SELECT jsonb_agg(to_jsonb(c) ORDER BY id) FROM budget_pots_private.contributions c),
    'fundings',(SELECT jsonb_agg(to_jsonb(f) ORDER BY id) FROM budget_pots_private.fundings f)
  ) AS value`);
  const legacy=await history();
  const list=id=>asRole('authenticated',()=>scalar('SELECT public.budget_pots_goals($1) AS value',[id]));
  const raw=(name,id,request,action,data)=>scalar('SELECT public.'+name+'($1,$2,$3,$4) AS value',[id,request,action,data]);
  const member=(id,action,data,request=randomUUID())=>asRole('authenticated',()=>raw('budget_pots_goal_write',id,request,action,data));
  const server=(id,action,data,request=randomUUID())=>asRole('service_role',()=>raw('budget_pots_goal_write_server',id,request,action,data));
  const opening={id:1,title:'Без цели',balance:7000.13,target:0,due:''};
  await pickUser(alice);
  assert.deepEqual(await list(a),[opening]);
  assert.deepEqual(await list(b),{error:'not_member'});
  assert.deepEqual(await list(untouched),[]);
  assert.deepEqual(await member(untouched,'create',{title:'Нет перехода'}),{error:'pots_not_initialized'});
  assert.deepEqual(await member(b,'create',{title:'Не моя семья'}),{error:'not_member'});
  await assert.rejects(asRole('anon',()=>raw('budget_pots_goal_write',a,randomUUID(),'create',{title:'No'})),{code:'42501'});
  await assert.rejects(asRole('authenticated',()=>raw('budget_pots_goal_write_server',a,randomUUID(),'create',{title:'No'})),{code:'42501'});
  await assert.rejects(asRole('authenticated',()=>sql('SELECT * FROM budget_pots_private.goal_requests')),{code:'42501'});

  for(const invalid of [{title:' '},{title:'A\nB'},{title:'a'.repeat(61)},{title:'A',target:0.013},
    {title:'A',target:-1},{title:'A',target:'100'},{title:'A',due:'2027-02-29'},
    {title:'A',due:'2027-2-1'},{title:'A',balance:1},{title:'A',household:b}])
    assert.deepEqual(await member(a,'create',invalid),{error:'invalid_payload'});

  const createKey=randomUUID(), data={title:'  Отпуск  ',target:125000.25,due:'2028-02-29'};
  const created=await member(a,'create',data,createKey);
  assert.deepEqual(created,{goal:{id:2,title:'Отпуск',balance:0,target:125000.25,due:'2028-02-29'}});
  assert.deepEqual(await member(a,'create',data,createKey),created);
  assert.deepEqual(await member(a,'create',{title:'Другое'},createKey),{error:'request_mismatch'});
  const renamed={...opening,title:'Стоматология',target:150000,due:'2027-03-25'};
  assert.deepEqual(await member(a,'edit',{id:1,title:renamed.title,target:renamed.target,due:renamed.due}),{goal:renamed});
  assert.deepEqual(await member(a,'edit',{id:1,balance:0}),{error:'invalid_payload'});
  assert.deepEqual(await member(a,'delete',{id:1}),{error:'invalid_payload'});
  assert.deepEqual(await member(a,'edit',{id:2,balance:5500}),{error:'invalid_payload'});
  assert.deepEqual(await member(a,'edit',{id:2,title:'Море'}),{goal:{...created.goal,title:'Море'}});
  assert.deepEqual(await member(a,'edit',{id:2,target:null,due:null}),{goal:{...created.goal,title:'Море',target:0,due:''}});
  assert.equal((await server(a,'create',{title:'Подушка'})).goal.id,3);
  assert.deepEqual(await list(b),{error:'not_member'});

  for(const invalid of [{from:1,to:1,amount:1},{from:1,to:2,amount:0},{from:1,to:2,amount:1.101},
    {from:1,to:2147483648,amount:1},{from:1,to:2,amount:'1'},{from:1.5,to:2,amount:1},
    {from:1,to:2,amount:1,month:aMonth}])
    assert.deepEqual(await member(a,'transfer',invalid),{error:'invalid_payload'});
  assert.deepEqual(await member(a,'transfer',{from:1,to:999,amount:2}),{error:'not_found'});
  assert.deepEqual(await member(a,'transfer',{from:1,to:2,amount:7000.14}),{error:'insufficient_pot_balance'});
  const request=randomUUID(), move={from:1,to:2,amount:6000.13};
  const moved=await member(a,'transfer',move,request);
  assert.deepEqual(moved,{transfer_id:request,...move,from_balance:1000,to_balance:6000.13});
  assert.deepEqual(await server(a,'transfer',move,request),moved);
  assert.deepEqual(await member(a,'transfer',{...move,amount:100},request),{error:'request_mismatch'});
  assert.deepEqual(await member(a,'transfer',{from:2,to:1,amount:6000.14}),{error:'insufficient_pot_balance'});
  assert.equal((await member(a,'transfer',{from:2,to:1,amount:0.13})).to_balance,1000.13);
  assert.deepEqual(await list(a),[
    {...renamed,balance:1000.13},{id:2,title:'Море',balance:6000,target:0,due:''},
    {id:3,title:'Подушка',balance:0,target:0,due:''},
  ]);
  assert.deepEqual(await history(),legacy);
  const correction={id:2,expected_balance:6000,balance:58000};
  const adjustmentKey=randomUUID(), adjusted=await member(a,'adjust_balance',correction,adjustmentKey);
  assert.deepEqual(adjusted,{goal:{id:2,title:'Море',balance:58000,target:0,due:''},previous_balance:6000});
  assert.deepEqual(await member(a,'adjust_balance',correction,adjustmentKey),adjusted);
  assert.deepEqual(await member(a,'adjust_balance',{...correction,balance:0},adjustmentKey),{error:'request_mismatch'});
  assert.deepEqual(await member(a,'adjust_balance',correction),{error:'revision_conflict'});
  for(const payload of [{id:2,expected_balance:58000,balance:-1},{id:2,expected_balance:58000,balance:0.001}])
    assert.deepEqual(await member(a,'adjust_balance',payload),{error:'invalid_amount'});
  assert.deepEqual(await member(b,'adjust_balance',{id:1,expected_balance:5100,balance:0}),{error:'not_member'});
  assert.equal((await server(a,'adjust_balance',{id:2,expected_balance:58000,balance:0})).goal.balance,0);
  assert.equal((await list(a))[1].balance,0);
  assert.equal((await member(a,'adjust_balance',{id:2,expected_balance:0,balance:44000})).goal.balance,44000);
  const startKey=randomUUID(), start={id:2,expected_opening_balance:0,opening_balance:5000};
  const started=await member(a,'set_opening',start,startKey);
  assert.deepEqual(started,{goal:{id:2,title:'Море',balance:49000,target:0,due:'',opening_balance:5000},
    previous_opening_balance:0,previous_balance:44000});
  assert.deepEqual(await member(a,'set_opening',start,startKey),started);
  assert.deepEqual(await member(a,'set_opening',start),{error:'revision_conflict'});
  assert.equal((await list(a))[1].opening_balance,5000);
  assert.equal((await member(a,'set_opening',{id:2,expected_opening_balance:5000,opening_balance:8000})).goal.balance,52000);
  assert.equal((await member(a,'set_opening',{id:2,expected_opening_balance:8000,opening_balance:0})).goal.balance,44000);
  // A later withdrawal may consume some of the initial money; forbid a negative balance.
  assert.equal((await member(a,'set_opening',{id:2,expected_opening_balance:0,opening_balance:1000})).goal.balance,45000);
  assert.equal((await member(a,'transfer',{from:2,to:3,amount:44500})).from_balance,500);
  assert.deepEqual(await member(a,'set_opening',{id:2,expected_opening_balance:1000,opening_balance:0}),{error:'insufficient_pot_balance'});
  assert.equal((await list(a))[1].balance,500);
  const reset={id:2,expected_opening_balance:1000,opening_balance:0},resetKey=randomUUID();
  assert.deepEqual(await member(a,'reset_opening',{...reset,opening_balance:1}),{error:'invalid_payload'});
  const resetReceipt=await member(a,'reset_opening',reset,resetKey);
  assert.equal(resetReceipt.goal.balance,500);
  assert.equal(resetReceipt.goal.opening_balance,0);
  assert.deepEqual(await member(a,'reset_opening',reset,resetKey),resetReceipt);
  assert.deepEqual(await member(a,'reset_opening',reset),{error:'revision_conflict'});
  assert.equal((await list(a))[1].balance,500);
  assert.equal((await list(a))[1].opening_balance??0,0);
  assert.deepEqual(await history(),legacy);
  const originalGoal=(await list(a))[0], modeKey=randomUUID(), modeData={id:1,goal_mode:'payments'};
  const modeReceipt=await member(a,'edit',modeData,modeKey);
  assert.deepEqual(modeReceipt,{goal:{...originalGoal,goal_mode:'payments'}});
  assert.deepEqual(await member(a,'edit',modeData,modeKey),modeReceipt);
  assert.deepEqual(await member(a,'edit',{...modeData,goal_mode:'balance'},modeKey),{error:'request_mismatch'});
  assert.deepEqual(await member(a,'edit',{id:1,goal_mode:'other'}),{error:'invalid_payload'});
  assert.deepEqual(await member(a,'edit',{id:1,goal_mode:null}),{error:'invalid_payload'});
  assert.equal((await member(a,'edit',{id:1,title:'Новая стоматология'})).goal.goal_mode,'payments');
  assert.equal((await list(a))[0].goal_mode,'payments');
  assert.equal((await member(a,'edit',{id:1,goal_mode:'balance'})).goal.goal_mode,undefined);
  assert.equal((await list(a))[0].balance,originalGoal.balance);
  assert.deepEqual(await history(),legacy);
  await pickUser(bob);
  assert.deepEqual(await member(a,'edit',modeData),{error:'not_member'});
  assert.deepEqual(await member(a,'transfer',move,request),{error:'not_member'});
  assert.equal((await list(b))[0].balance,5100);
  assert.equal((await member(b,'create',{title:'Отдельная цель'},createKey)).goal.id,2);
  const seeded=await member(b,'create',{title:'Уже накоплено',opening_balance:1234.56,goal_mode:'payments'});
  assert.equal(seeded.goal.goal_mode,'payments');
  assert.equal((await list(b)).at(-1).goal_mode,'payments');
  assert.equal(seeded.goal.balance,1234.56);
  assert.equal(seeded.goal.opening_balance,1234.56);
  assert.deepEqual(await member(b,'create',{title:'Ошибка',opening_balance:-1}),{error:'invalid_amount'});
  assert.deepEqual(await history(),legacy);
});
