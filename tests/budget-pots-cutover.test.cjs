const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const read=f=>readFileSync(join(__dirname,'..',f),'utf8');

test('legacy cutover preserves exact signed snapshot, rejects negative, and changes no legacy row',async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  for(const name of ['tests/fixtures/budget-auth.sql','supabase/migrations/001_households.sql','supabase/migrations/003_savings_adjustment.sql'])
    await db.exec(read(name));
  await db.exec('CREATE ROLE service_role NOLOGIN');
  await db.exec(read('api/pots/install.sql'));
  const [a,b,c,d,absent]=Array.from({length:5},()=>randomUUID());
  await db.query("INSERT INTO public.households(id,name) VALUES($1,'A'),($2,'B'),($3,'C'),($4,'D')",[a,b,c,d]);
  await db.query(`INSERT INTO public.months(household_id,year,month,half,saved,savings_opening_balance) VALUES
     ($1,2019,12,1,10000,75000),($1,2019,12,2,12000,-10500.35),($1,2020,1,1,500.50,NULL),($1,2020,1,2,90000,85000),
     ($2,2020,1,1,100,-101),($3,2019,12,2,110,519),($3,2020,1,1,1.22,0)`,[a,b,c]);
  const legacy=async()=>({
    households:(await db.query('SELECT * FROM public.households ORDER BY id')).rows,
    months:(await db.query('SELECT * FROM public.months ORDER BY id')).rows,
    budgetMutate:(await db.query("SELECT pg_get_functiondef('public.budget_mutate(uuid,uuid,text,jsonb)'::regprocedure) AS s")).rows,
  });
  const before=await legacy();
  // Even the worker cannot update legacy state despite SELECT FOR UPDATE.
  await db.exec('SET ROLE budget_pots_worker');
  await assert.rejects(db.query('UPDATE public.households SET id=id WHERE id=$1',[a]),/row-level security/);
  await db.exec('RESET ROLE');
  const list=async house=>(await db.query('SELECT public.budget_pots_list($1) AS payload',[house])).rows[0].payload;
  const init=async (house,cutoff)=>(await db.query('SELECT public.budget_pots_init($1,$2) AS payload',[house,cutoff])).rows[0].payload;
  for(const role of ['anon','authenticated']){
    await db.exec('SET ROLE '+role);
    await assert.rejects(init(a,'2020-01-10'),/permission denied/);
    await assert.rejects(list(a),/permission denied/);
    await assert.rejects(db.query('SELECT * FROM budget_pots_private.goals'),/permission denied/);
    await db.exec('RESET ROLE');
  }
  await db.exec('SET ROLE service_role');
  await assert.rejects(db.query('SELECT * FROM budget_pots_private.goals'),/permission denied/);
  assert.deepEqual(await list(a),[]);
  assert.deepEqual(await init(a,'2099-12-25'),{error:'invalid_cutover'});
  assert.deepEqual(await init(a,'2020-01-09'),{error:'invalid_cutover'});
  assert.deepEqual(await init(absent,'2020-01-10'),{error:'not_found'});
  assert.deepEqual(await init(b,'2020-01-10'),{error:'negative_legacy_balance'});
  assert.deepEqual(await list(b),[]);
  const expected={cutover:'2020-01-10',goals:[{id:1,title:'Без цели',balance:2000.15,target:0,due:''}]};
  assert.deepEqual(await init(a,'2020-01-10'),expected);
  assert.deepEqual(await init(a,'2020-01-10'),expected);
  assert.deepEqual(await init(a,'2020-01-25'),{error:'cutover_already_initialized'});
  assert.deepEqual(await list(a),expected.goals);
  assert.deepEqual(await list(c),[]);
  assert.equal((await init(c,'2020-01-10')).goals[0].balance,1.22);
  assert.equal((await init(d,'2020-01-10')).goals[0].balance,0);
  assert.deepEqual(await list(a),expected.goals);
  await db.exec('RESET ROLE');
  assert.deepEqual(await legacy(),before);
});
