const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {PGlite}=require('@electric-sql/pglite');
const read=name=>readFileSync(require('node:path').resolve(__dirname,'..',name),'utf8');

test('December extends into next year without losing transition; annual report has all 24 dates and real history',async()=>{
 const {annualHorizon,emptyForecast,forecast,annualRows,calendarYears,rollingForecast,fillAnnualPlan,annualEmptyRows,forecastSnapshot}=await import('../shared/forecast.mjs');
 const {forecastReportModel,forecastReportHtml}=await import('../ui/forecast-report.mjs');
 const pots=[{id:2,title:'Зубы',balance:58000,target:285000}];
 const after={year:2026,month:12,half:1}, count=annualHorizon(after);
 assert.equal(count,25);
 const old=emptyForecast(after,pots);
 old[0].income[0].amount=10000;old[0].contributions[0].amount=10000;
 const extended=emptyForecast(after,pots,[],count);
 const normal={income:[10000,0],mandatory:0,living:0,contributions:[{id:2,amount:5000}]};
 const view=rollingForecast(extended,{active:old,draft:null,rolling:{halves:{1:normal,2:normal}}},pots,[],{annual:true});
 assert.equal(view.active.length,25);
 assert.equal(view.active[0].contributions[0].amount,10000);
 assert.deepEqual(view.autoStarts,[]);
 assert.equal(view.draft,null);
 assert.equal(view.active.at(-1).start,'2027-12-25');
 const filled=fillAnnualPlan(view.active,2027,{1:normal,2:normal},pots);
 assert.deepEqual(filled[0],old[0]);
 assert.equal(filled.at(-1).income[0].amount,10000);
 assert.equal(filled.at(-1).payment,null);
 assert.equal(annualEmptyRows(filled,2027).length,0);
 assert.equal(annualHorizon({year:2027,month:1,half:1}),23);
 const snapshot={...view,draft:filled,calendar:{after,history:[]},result:forecast(filled,pots)};
 assert.deepEqual(calendarYears(snapshot),[2027]);
 assert.equal(annualRows(snapshot,2027).length,24);
 const m=forecastReportModel(snapshot,2027);
 assert.equal(m.balanceNow,68000);
 assert.equal(m.calendar.length,24);
 assert.equal(m.year,2027);
 assert.match(forecastReportHtml(snapshot,'ember',2027),/Все 24 спринта/);
 const later={year:2027,month:1,half:1};
 const future=emptyForecast(later,pots,[],annualHorizon(later));
 const history=[{start:'2027-01-10',end:'2027-01-24',contributionActual:12000,paymentActual:3000}];
 const mixed={active:future,calendar:{after:later,history},result:forecast(future,pots)};
 assert.equal(annualRows(mixed,2027)[0].status,'current');
 assert.equal(forecastReportModel(mixed,2027).actualContributed,12000);
 assert.equal(forecastReportModel(mixed,2027).actualPaid,3000);
});

test('annual migration preserves six-period data, guards truncation, and publishes family-scoped year',async t=>{
 const db=new PGlite(); t.after(()=>db.close());
 await db.exec(read('tests/fixtures/budget-auth.sql'));
 await db.exec('CREATE ROLE service_role NOLOGIN');
 for(const name of ['supabase/migrations/001_households.sql','supabase/migrations/003_savings_adjustment.sql',
   'api/pots/install.sql','api/pots/funding.sql','api/pots/contributions.sql','api/pots/goals.sql','api/pots/goals-allow-opening-edit.sql','api/pots/goal-balance.sql','api/pots/reset-opening.sql',
   'api/forecast/install.sql','api/forecast/access.sql','api/forecast/sprints.sql','api/forecast/multiple-payments.sql',
   'api/family-read/install.sql','api/pots/family-snapshot.sql','api/pots/plan-rollover.sql','api/pots/family-snapshot-rollover.sql','api/pots/forecast-rollover.sql','api/pots/contribution-batch.sql','api/forecast/templates.sql','api/forecast/pot-balance-access.sql'])await db.exec(read(name));
 const {annualHorizon,emptyForecast}=await import('../shared/forecast.mjs');
 const a=randomUUID(),b=randomUUID();
 await db.query("INSERT INTO public.households(id,name) VALUES($1,'A'),($2,'B')",[a,b]);
 await db.query('INSERT INTO budget_dot_read.binding(household_id) VALUES($1)',[a]);
 await db.query("INSERT INTO public.household_members VALUES($1,'00000000-0000-0000-0000-000000000001','owner'),($2,'00000000-0000-0000-0000-000000000002','owner')",[a,b]);
 await db.query("INSERT INTO public.months(household_id,year,month,half,income,saved) VALUES($1,2020,1,1,10000,2000),($1,2027,1,1,165000,0),($2,2027,1,1,999999,0)",[a,b]);
 await db.exec('SET ROLE service_role');
 await db.query("SELECT public.budget_pots_init($1,'2020-01-10')",[a]);
 let inp=(await db.query('SELECT public.budget_forecast_inputs($1) v',[a])).rows[0].v;
 let old=emptyForecast(inp.after,inp.goals);
 old[0].income[0].amount=10000;old[0].contributions[0].amount=10000;
 const store=async(action,revision,plan,baseline,horizon,key=randomUUID())=>(await db.query('SELECT public.budget_forecast_store($1,$2,$3,$4,$5,$6,$7,$8) v',[a,action,key,{operation:action,body:{revision,plan}},revision,plan,horizon,baseline])).rows[0].v;
 assert.equal((await store('draft',0,old,inp.baseline,old[0].start)).revision,1);
 assert.equal((await store('apply',1,null,inp.baseline,old[0].start)).revision,2);
 await db.exec('RESET ROLE');
 const prior=await db.query('SELECT * FROM budget_forecast_private.sprints WHERE household_id=$1 ORDER BY period_start',[a]);
 await db.exec(read('api/forecast/annual.sql'));
 assert.deepEqual((await db.query('SELECT * FROM budget_forecast_private.sprints WHERE household_id=$1 ORDER BY period_start',[a])).rows,prior.rows);
 await db.exec('SET ROLE service_role');
 inp=(await db.query('SELECT public.budget_forecast_inputs($1) v',[a])).rows[0].v;
 assert.equal(inp.horizonCount,annualHorizon(inp.after));
 const {createForecastHttp}=await import('../api/forecast/http.mjs');
 const handle=createForecastHttp({authenticate:async()=>({householdId:a,scopes:['read']}),loadInputs:async()=>inp,store:async()=>({revision:2,active:old,draft:null})});
 const response=await handle(new Request('https://fixture.invalid/v1/forecast'));
 assert.equal(response.status,200);
 const snapshot=await response.json();
 assert.equal(snapshot.active.length,inp.horizonCount);
 assert.deepEqual(snapshot.calendar.after,inp.after);
 assert.deepEqual(snapshot.calendar.history,inp.history);

 assert.equal((await store('draft',2,[...old,...old],inp.baseline,old[0].start)).error,'invalid_payload');
 let annual=emptyForecast(inp.after,inp.goals,[],inp.horizonCount);
 annual=annual.map((row,i)=>i<old.length?old[i]:row);
 assert.equal((await store('draft',2,annual,inp.baseline,annual[0].start)).revision,3);
 assert.equal((await store('apply',3,null,inp.baseline,annual[0].start)).revision,4);
 await db.exec('RESET ROLE');
 assert.equal((await db.query('SELECT count(*) n FROM budget_forecast_private.sprints WHERE household_id=$1',[a])).rows[0].n,annual.length);
 await db.exec('SET ROLE budget_forecast_worker');
 const hist=(await db.query("SELECT budget_forecast_private.annual_history($1,'2027-02-01') v",[a])).rows[0].v;
 assert.equal(hist.find(r=>r.start==='2027-01-10').incomeActual,165000);
 assert.ok(!hist.some(r=>r.incomeActual===999999));
 assert.deepEqual((await db.query("SELECT budget_forecast_private.bound_history_facts($1,'2027-02-01') v",[b])).rows[0].v,[]);
 await assert.rejects(db.query('SELECT income FROM public.months'),/permission denied/);
 await assert.rejects(db.query('SELECT actual FROM public.entries'),/permission denied/);
 await assert.rejects(db.query('SELECT amount FROM budget_pots_private.fundings'),/permission denied/);
 assert.ok(!hist.some(r=>r.start.startsWith('2020')));
 await db.exec('RESET ROLE; SET ROLE authenticated');
 await assert.rejects(db.query("SELECT budget_forecast_private.annual_history($1,'2027-02-01')",[a]),/permission denied/);
 await db.exec('RESET ROLE');
 await db.exec(read('api/forecast/member-read.sql'));
 await db.exec(read('api/forecast/member-sprint-links.sql'));
 await db.exec(read('supabase/migrations/004_member_snapshot.sql'));
 await db.exec("INSERT INTO public.entries(household_id,month_id,type,category,actual) SELECT household_id,id,'planned','general',42 FROM public.months WHERE year=2027");
 const beforeRead=(await db.query('SELECT revision,active,draft FROM budget_forecast_private.plans WHERE household_id=$1',[a])).rows[0];
 await db.exec('SET ROLE authenticated');
 await db.query("SELECT set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:'00000000-0000-0000-0000-000000000001',role:'authenticated'})]);
 const memberRead=(await db.query('SELECT public.budget_member_forecast_read($1) v',[a])).rows[0].v;
 assert.equal(memberRead.record.active.length,annual.length);
 assert.equal(memberRead.record.revision,4);
 assert.equal(memberRead.inputs.horizonCount,annual.length);
 assert.equal(Object.hasOwn(memberRead.inputs,'baseline'),false);
 const {createSupabaseAdapter}=await import('../storage/supabase.mjs');
 let rpcCalls=0;
 const browser=createSupabaseAdapter({householdId:a,client:{
   rpc:async(name,args)=>{rpcCalls++;assert.equal(name,'budget_member_forecast_read');return {data:(await db.query('SELECT public.budget_member_forecast_read($1) v',[args.p_house])).rows[0].v};},
   functions:{invoke:async()=>{throw new Error('Unexpected Edge read');}}
 }});
 const opened=await browser.forecastRequest(new Request('https://fixture.invalid/v1/forecast'));
 assert.equal(opened.status,200);
 const snapshotFromBrowser=await opened.json();
 assert.equal(snapshotFromBrowser.active.length,annual.length);
 assert.equal(snapshotFromBrowser.result.rows.length,annual.length);
 assert.equal(rpcCalls,1);

 const month=(await db.query("SELECT id FROM public.months WHERE household_id=$1 AND year=2027",[a])).rows[0].id;
 const readSnapshot=async id=>(await db.query('SELECT public.budget_member_snapshot($1,2027,1,1) v',[id])).rows[0].v;
 const screen=await readSnapshot(a);
 assert.deepEqual(screen.months.map(m=>m.income),[165000,10000]);
 assert.deepEqual(screen.entries.map(e=>[e.household_id,e.month_id,e.actual]),[[a,month,42]]);
 assert.deepEqual(screen.links,(await db.query("SELECT public.budget_member_sprint_links($1,'2027-01-10',$2) v",[a,month])).rows[0].v);
 await assert.rejects(readSnapshot(b),/not_member/);
 const sprint=(await db.query("SELECT public.budget_member_sprint_links($1,$2,$3) v",[a,annual[0].start,month])).rows[0].v;
 const oldLinks=(await db.query("SELECT jsonb_build_object('projection',public.budget_forecast_sprint($1,$2),'funding',public.budget_pots_funding_summary($1,$3),'contributions',public.budget_pots_contribution_summary($1,$3),'reserve',public.budget_pots_legacy_reserve($1,$3)) v",[a,annual[0].start,month])).rows[0].v;
 assert.deepEqual(sprint,oldLinks);
 const {funding,contributions,reserve}=(await db.query("SELECT public.budget_member_sprint_links($1,$2,NULL) v",[a,annual[0].start])).rows[0].v;
 assert.deepEqual([funding,contributions,reserve],[null,null,null]);
 await assert.rejects(db.query("SELECT public.budget_member_sprint_links($1,$2,NULL)",[b,annual[0].start]),/not_member/);
 await assert.rejects(db.query('SELECT public.budget_member_forecast_read($1)',[b]),/not_member/);
 await db.query("SELECT set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:'00000000-0000-0000-0000-000000000002',role:'authenticated'})]);
 await assert.rejects(readSnapshot(a),/not_member/);
 assert.deepEqual((await readSnapshot(b)).months.map(m=>m.income),[999999]);
 await assert.rejects(db.query('SELECT public.budget_member_forecast_read($1)',[a]),/not_member/);
 await db.exec('RESET ROLE; SET ROLE anon');
 await assert.rejects(readSnapshot(a),/permission denied/);
 await assert.rejects(db.query('SELECT public.budget_member_forecast_read($1)',[a]),/permission denied/);
 await assert.rejects(db.query('SELECT public.budget_member_sprint_links($1,$2,NULL)',[a,annual[0].start]),/permission denied/);
 await db.exec('RESET ROLE');
 assert.deepEqual((await db.query('SELECT revision,active,draft FROM budget_forecast_private.plans WHERE household_id=$1',[a])).rows[0],beforeRead);

});

test('annual fill is explicit, preserves paid/edited rows and does not import historical payments or attained goals',async()=>{
 const {annualHorizon,emptyForecast,forecastSnapshot,fillAnnualPlan,annualEmptyRows}=await import('../shared/forecast.mjs');
 const goals=[{id:2,title:'Лечение',balance:100,target:100,due:'2027-06-01'},{id:3,title:'Ремонт',balance:0,target:0,due:''}];
 const after={year:2027,month:12,half:1}, horizonCount=annualHorizon(after);
 const rows=emptyForecast(after,goals,[],horizonCount);
 const old=emptyForecast({year:2027,month:11,half:2},goals,[],2);
 old[0].income[0].amount=12345;old[0].mandatory.amount=3456;old[0].living.amount=2000;
 old[0].contributions[0].amount=5000;old[0].payment={id:2,amount:200,date:old[0].end};
 old[1].income[0].amount=9876;
 rows[2].living.amount=88;rows[3].payments=[{id:2,amount:10,date:rows[3].end}];rows[4].contributions[0].amount=1;
 const active=[...old.slice(0,1),...rows.slice(0,24)];
 const record={revision:3,active,draft:null,rolling:{halves:{1:{income:[999999,0],mandatory:0,living:0,contributions:[]}}}};
 const snap=forecastSnapshot({after,goals,horizonCount,history:[]},record);
 assert.equal(snap.draft,null);assert.deepEqual(snap.autoStarts,[]);
 assert.equal(snap.annualSources[2028][1].income[0],12345);
 assert.deepEqual(snap.annualSources[2028][1].contributions,[]);
 const pattern={income:[30000,10000],mandatory:4000,living:5000,contributions:[{id:3,amount:2000}]};
 const before=structuredClone(snap.active);
 const filled=fillAnnualPlan(snap.active,2028,{1:pattern,2:pattern},goals);
 for(const i of [0,2,3,4])assert.deepEqual(filled[i],before[i]);
 assert.deepEqual(snap.active,before);
 assert.equal(filled[1].income[0].amount,30000);
 assert.equal(filled[1].payment,null);assert.deepEqual(filled[1].contributions,[{id:3,amount:2000}]);
 assert.equal(annualEmptyRows(filled,2028).length,0);
 assert.throws(()=>fillAnnualPlan(snap.active,2028,{1:{...pattern,mandatory:-1},2:null},goals));
});

test('annual member and server reports follow each household independently of the personal binding',async t=>{
 const db=new PGlite(); t.after(()=>db.close());
 await db.exec(read('tests/fixtures/budget-auth.sql'));
 await db.exec('CREATE ROLE service_role NOLOGIN');
 const migrations=require('../supabase/migration-order.json');
 const upgrade=migrations.indexOf('supabase/migrations/005_household_history.sql');
 assert.ok(upgrade>0);
 for(const name of migrations.slice(0,upgrade))await db.exec(read(name));
 // Freeze only the forecast clock in this disposable database, including on pre-2027 CI.
 await db.exec(`DO $$ BEGIN EXECUTE replace(pg_get_functiondef('budget_forecast_private.inputs(uuid)'::regprocedure),
   'statement_timestamp()', 'timestamptz ''2027-02-01 12:00Z'''); END $$;`);
 const {createSupabaseAdapter}=await import('../storage/supabase.mjs');
 const {forecastReportModel}=await import('../ui/forecast-report.mjs');
 const houses=[randomUUID(),randomUUID()];
 const query=async(sql,...args)=>(await db.query(sql,args)).rows[0]?.v;
 const personal=()=>query("SELECT public.budget_dot_snapshot(repeat('a',64),2027,1,1) v");
 const server=id=>query('SELECT public.budget_forecast_inputs($1) v',id);
 const member=id=>query('SELECT public.budget_member_forecast_read($1) v',id);
 await db.exec("INSERT INTO budget_dot_read.keys(digest,expires_at) VALUES(repeat('a',64),statement_timestamp()+interval '2 minutes')");
 for(const [i,id] of houses.entries()){
   const user='00000000-0000-0000-0000-00000000000'+(i+1);
   await db.query("INSERT INTO public.households(id,name) VALUES($1,'Fixture')",[id]);
   await db.query("INSERT INTO public.household_members VALUES($1,$2,'owner')",[id,user]);
   if(!i)await db.query('INSERT INTO budget_dot_read.binding(household_id) VALUES($1)',[id]);
   const month=await query('INSERT INTO public.months(household_id,year,month,half,income,saved) VALUES($1,2027,1,1,$2,$3) RETURNING id v',id,1000+i,100+i);
   const entry=await query("INSERT INTO public.entries(household_id,month_id,type,category,actual) VALUES($1,$2,'planned','general',$3) RETURNING id v",id,month,60+i);
   await query("SELECT public.budget_pots_init($1,'2020-01-10') v",id);
   const pot=await query('SELECT min(id) v FROM budget_pots_private.goals WHERE household_id=$1',id);
   await db.query('INSERT INTO budget_pots_private.contribution_totals VALUES($1,$2,0,$3)',[id,month,100+i]);
   await db.query('INSERT INTO budget_pots_private.contributions VALUES($1,$2,$3,$4,$5)',[id,randomUUID(),month,pot,100+i]);
   await db.query('INSERT INTO budget_pots_private.fundings VALUES($1,$2,$3,$4,$5,$6)',[id,randomUUID(),month,entry,pot,30+i]);
   await db.query('INSERT INTO budget_forecast_private.plans(household_id) VALUES($1)',[id]);
   await db.query(`INSERT INTO budget_forecast_private.sprints VALUES($1,'2027-01-10','2027-01-24',1,$2,10,20,'[]',NULL)`,[id,900+i]);
 }
 await db.exec('SET ROLE service_role');
 const prior=await server(houses[0]);
 assert.equal((await server(houses[1])).history[0].incomeActual,undefined);
 await db.exec('RESET ROLE');
 for(const name of migrations.slice(upgrade))await db.exec(read(name));
 for(const [i,id] of houses.entries()){
   await db.exec('SET ROLE service_role');
   if(!i){const {paymentActuals,...rest}=await server(id);assert.deepEqual(rest,prior);assert.deepEqual(paymentActuals,[{id:1,amount:30}]);}
   assert.equal((await personal()).period.income,1000);
   const {history}=await server(id);
   assert.equal(history.length,1);
   const [row]=history;
   assert.deepEqual([row.incomeActual,row.incomePlan,row.livingActual,row.contributionActual,row.paymentActual,
     row.contributions?.map(c=>c.amount),row.payments?.map(p=>p.amount)],[1000+i,900+i,60+i,100+i,30+i,[100+i],[30+i]]);
   await db.exec('RESET ROLE; SET ROLE authenticated');
   await db.query("SELECT set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:'00000000-0000-0000-0000-00000000000'+(i+1),role:'authenticated'})]);
   await assert.rejects(member(houses[1-i]),/not_member/);
   await assert.rejects(server(id),{code:'42501'});
   await assert.rejects(personal(),{code:'42501'});
   const browser=createSupabaseAdapter({householdId:id,client:{rpc:async(name,args)=>{
     assert.equal(name,'budget_member_forecast_read');
     return {data:await member(args.p_house)};
   }}});
   const response=await browser.forecastRequest(new Request('https://fixture.invalid/v1/forecast'));
   assert.equal(response.status,200);
   const snapshot=await response.json();
   assert.deepEqual(snapshot.calendar.history,history);
   assert.deepEqual(snapshot.paymentActuals,[{id:1,amount:30+i}]);
   const report=forecastReportModel(snapshot,2027);
   assert.deepEqual([report.actualContributed,report.actualPaid],[100+i,30+i]);
   await db.exec('RESET ROLE');
 }
 await db.exec('DELETE FROM budget_dot_read.binding; SET ROLE service_role');
 assert.equal(await personal(),null);
 for(const [i,id] of houses.entries())assert.equal((await server(id)).history[0].incomeActual,1000+i);
 await db.exec('RESET ROLE');
 // Restore access to the second book for a different account, without a personal binding.
 await db.query("UPDATE public.household_members SET user_id='00000000-0000-0000-0000-000000000003' WHERE household_id=$1",[houses[1]]);
 await db.exec('SET ROLE authenticated');
 await assert.rejects(member(houses[1]),/not_member/);
 await db.exec(`SET request.jwt.claims='{"sub":"00000000-0000-0000-0000-000000000003","role":"authenticated"}'`);
 assert.equal((await member(houses[1])).inputs.history[0].incomeActual,1001);
 assert.deepEqual((await db.query('SELECT income FROM public.months')).rows,[{income:'1001'}]);
 assert.deepEqual((await db.query('SELECT actual FROM public.entries')).rows,[{actual:'61'}]);
 await db.exec('RESET ROLE');
 await db.exec(`DO $$ BEGIN EXECUTE replace(pg_get_functiondef('budget_forecast_private.inputs(uuid)'::regprocedure),
   '2027-02-01 12:00Z','2028-01-10 12:00Z'); END $$;`);
 await db.query("INSERT INTO public.months(household_id,year,month,half,income,saved) VALUES($1,2028,1,1,123,0)",[houses[1]]);
 await db.exec(`SET ROLE authenticated; SET request.headers='{"x-budget-year":"current"}'`);
 const current=(await member(houses[1])).inputs;
 assert.deepEqual(current.historyYears,[2027,2028]);
 assert.equal(current.historyYear,2028);
 assert.deepEqual(current.history.map(r=>r.incomeActual),[123]);
 assert.deepEqual(current.paymentActuals,[{id:1,amount:31}]);
 await db.exec(`SET request.headers='{"x-budget-year":"2027"}'`);
 await assert.rejects(member(houses[0]),/not_member/);
 const old=(await member(houses[1])).inputs;
 assert.deepEqual(old.history.map(r=>[r.incomeActual,r.incomePlan]),[[1001,901]]);
 assert.deepEqual(old.after,current.after);
 assert.deepEqual(old.paymentActuals,current.paymentActuals);
 await db.exec('RESET ROLE; RESET request.headers');
 const {emptyForecast}=await import('../shared/forecast.mjs');
 const plan=emptyForecast(current.after,current.goals,[],current.horizonCount);
 const request={operation:'draft',body:{revision:0,plan}},key=randomUUID();
 const store=(action,body=request,uuid=key)=>query(
   "SELECT budget_forecast_private.budget_forecast_store($1,$2,$3,$4,0,$5,$6,'fixture') v",
   houses[1],action,uuid,JSON.stringify(body),JSON.stringify(plan),plan[0].start);
 const saved=await store('draft');
 assert.deepEqual(saved.draft,plan);
 assert.deepEqual(await query('SELECT result v FROM budget_forecast_private.receipts WHERE key=$1',key),
   {revision:1,active:null,draftRef:'request-v1'});
 assert.deepEqual(await store('receipt'),{record:saved});
 assert.deepEqual(await store('draft'),{replay:saved});
 assert.deepEqual(await store('receipt',{...request,extra:true}),{error:'request_mismatch'});
 assert.deepEqual(await store('draft',request,randomUUID()),{error:'revision_conflict'});
 const legacy=randomUUID();
 await db.query('INSERT INTO budget_forecast_private.receipts VALUES($1,$2,$3,$4)',
   [houses[1],legacy,JSON.stringify(request),JSON.stringify(saved)]);
 assert.deepEqual(await store('receipt',request,legacy),{record:saved});
 await db.exec('RESET ROLE');
 // Cancellation/reversal removes its linked actual expense from the aggregate, not another household's.
 await db.query('DELETE FROM budget_pots_private.fundings WHERE household_id=$1',[houses[1]]);
 assert.deepEqual((await server(houses[1])).paymentActuals,[]);
 assert.deepEqual((await server(houses[0])).paymentActuals,[{id:1,amount:30}]);
 await db.exec('SET ROLE anon');
 await assert.rejects(server(houses[0]),{code:'42501'});
 await assert.rejects(member(houses[1]),{code:'42501'});
 await assert.rejects(personal(),{code:'42501'});
});

// SHA-256 of all 200 JSON results from b9e0988, including row balances and warnings.
test('seeded forecast agrees with the full timeline reference',async()=>{
 const {forecast,emptyForecast}=await import('../shared/forecast.mjs');
 const {createHash}=require('node:crypto');
 let seed=123456;
 const rnd=n=>(seed=(1664525*seed+1013904223)>>>0)%n;
 const hash=createHash('sha256');
 for(let i=0;i<200;i++){
   const goals=Array.from({length:8},(_,id)=>({id:id+1,balance:rnd(200)/10,target:rnd(200)/10,due:['','2026-12-15','2027-01-15','2027-03-10','2028-01-10'][rnd(5)]}));
   const plan=emptyForecast({year:2026,month:12,half:2},goals);
   for(const s of plan){
     s.income[0].amount=rnd(900)/10;
     s.mandatory.amount=rnd(300)/10;
     for(const c of s.contributions)c.amount=rnd(180)/10;
     s.payments=Array.from({length:4},()=>({id:rnd(8)+1,date:rnd(2)?s.start:s.end,amount:rnd(250)/10}));
   }
   // Coverage metadata is additive. Preserve the reference for ALL existing
   // values, rather than replacing the golden hash after an unrelated feature.
   const result=forecast(plan,goals);
   for(const row of result.rows)for(const payment of row.paymentResults){delete payment.available;delete payment.deficit;}
   for(const g of result.goals){delete g.committedBalance;delete g.committedAtDeadline;}
   hash.update(JSON.stringify(result));
 }
 assert.equal(hash.digest('hex'),'69a66bad9326dbf4a042235a419be26dd0e979b58862daf1377d320cfbde60fd');
});
