const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {PGlite}=require('@electric-sql/pglite');
const read=name=>readFileSync(require('node:path').resolve(__dirname,'..',name),'utf8');

test('December extends into next year without losing transition; annual report has all 24 dates and real history',async()=>{
 const {annualHorizon,emptyForecast,forecast,annualRows,calendarYears,rollingForecast}=await import('../shared/forecast.mjs');
 const {forecastReportModel,forecastReportHtml}=await import('../ui/forecast-report.mjs');
 const pots=[{id:2,title:'Зубы',balance:58000,target:285000}];
 const after={year:2026,month:12,half:1}, count=annualHorizon(after);
 assert.equal(count,25);
 const old=emptyForecast(after,pots);
 old[0].income[0].amount=10000;old[0].contributions[0].amount=10000;
 const extended=emptyForecast(after,pots,[],count);
 const normal={income:[10000,0],mandatory:0,living:0,contributions:[{id:2,amount:5000}]};
 const view=rollingForecast(extended,{active:old,draft:null,rolling:{halves:{1:normal,2:normal}}},pots);
 assert.equal(view.active.length,25);
 assert.equal(view.active[0].contributions[0].amount,10000);
 assert.equal(view.autoStarts.length,19);
 assert.equal(view.draft.at(-1).start,'2027-12-25');
 assert.equal(annualHorizon({year:2027,month:1,half:1}),23);
 const snapshot={...view,calendar:{after,history:[]},result:forecast(view.draft,pots)};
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
 browser.prefetchForecast();
 const opened=await browser.forecastRequest(new Request('https://fixture.invalid/v1/forecast'));
 assert.equal(opened.status,200);
 const snapshotFromBrowser=await opened.json();
 assert.equal(snapshotFromBrowser.active.length,annual.length);
 assert.equal(snapshotFromBrowser.result.rows.length,annual.length);
 assert.equal(rpcCalls,1);

 const month=(await db.query("SELECT id FROM public.months WHERE household_id=$1 AND year=2027",[a])).rows[0].id;
 const sprint=(await db.query("SELECT public.budget_member_sprint_links($1,$2,$3) v",[a,annual[0].start,month])).rows[0].v;
 const oldLinks=(await db.query("SELECT jsonb_build_object('projection',public.budget_forecast_sprint($1,$2),'funding',public.budget_pots_funding_summary($1,$3),'contributions',public.budget_pots_contribution_summary($1,$3),'reserve',public.budget_pots_legacy_reserve($1,$3)) v",[a,annual[0].start,month])).rows[0].v;
 assert.deepEqual(sprint,oldLinks);
 const {funding,contributions,reserve}=(await db.query("SELECT public.budget_member_sprint_links($1,$2,NULL) v",[a,annual[0].start])).rows[0].v;
 assert.deepEqual([funding,contributions,reserve],[null,null,null]);
 await assert.rejects(db.query("SELECT public.budget_member_sprint_links($1,$2,NULL)",[b,annual[0].start]),/not_member/);
 await assert.rejects(db.query('SELECT public.budget_member_forecast_read($1)',[b]),/not_member/);
 await db.query("SELECT set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:'00000000-0000-0000-0000-000000000002',role:'authenticated'})]);
 await assert.rejects(db.query('SELECT public.budget_member_forecast_read($1)',[a]),/not_member/);
 await db.exec('RESET ROLE; SET ROLE anon');
 await assert.rejects(db.query('SELECT public.budget_member_forecast_read($1)',[a]),/permission denied/);
 await assert.rejects(db.query('SELECT public.budget_member_sprint_links($1,$2,NULL)',[a,annual[0].start]),/permission denied/);
 await db.exec('RESET ROLE');
 assert.deepEqual((await db.query('SELECT revision,active,draft FROM budget_forecast_private.plans WHERE household_id=$1',[a])).rows[0],beforeRead);

});
