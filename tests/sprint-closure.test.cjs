const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {PGlite}=require('@electric-sql/pglite');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {cloudSummary}=require('../shared/domain.mjs');
const {closeReview,reconcileClosure}=require('../shared/close-sprint.mjs');
const migrations=require('../supabase/migration-order.json');
const read=f=>readFileSync(join(__dirname,'..',f),'utf8');

test('closure reconciles actual cash and distinguishes carry from salary and pot funding',()=>{
 const month={income:1000,saved:200,carry_in:100,carry_out:20};
 const entries=[{id:1,type:'mandatory',name:'P',planned:100,actual:20},{id:2,type:'planned',name:'Food',planned:300,actual:200}];
 const links={funding:{pots:[{id:1,title:'Pot'}],funding:30},contributions:{can_batch:true,plan:[{id:1,amount:250}],contributions:[{pot_id:1,amount:200}]}};
 const review=closeReview(month,entries,links);
 assert.equal(review.book,690);
 assert.equal(reconcileClosure(review,null,{},{},"next",false).ready,false);
 const resolved=reconcileClosure(review,100,{1:'paid'},{1:'move'},'next',false);
 assert.equal(resolved.book,610);assert.equal(resolved.gap,510);assert.equal(resolved.ready,true);
 assert.equal(reconcileClosure(review,1000,{1:'paid'},{1:'move'},'next',false).ready,false);
 assert.equal(reconcileClosure(review,100,{1:'paid'},{1:'move'},'pot-1',false).ready,false);
 assert.equal(cloudSummary({income:500,saved:0,entries:[],carry_in:100}).remaining,600);
 const planned={...review,planEntries:[{id:7,revision:2,planned:150,actual:200,title:'Продукты'}]};
 assert.equal(reconcileClosure(planned,100,{1:'paid'},{1:'move'},'next-entry-7-2',false).ready,true);
 assert.equal(reconcileClosure(planned,100,{1:'paid'},{1:'move'},'next-entry-7-1',false).ready,false);
 assert.equal(reconcileClosure(planned,100,{1:'paid'},{1:'move'},'next-plan',false).ready,true);

});

test('PostgreSQL closure atomically resolves payments and goals, carries once, rejects stale, foreign and invalid writes',async t=>{
 const db=new PGlite(); t.after(()=>db.close());
 await db.exec(read('tests/fixtures/budget-auth.sql'));await db.exec('CREATE ROLE service_role NOLOGIN');
 for(const migration of migrations)await db.exec(read(migration));
 const A=randomUUID(),B=randomUUID(),user='00000000-0000-0000-0000-000000000001',member='00000000-0000-0000-0000-000000000002';
 const q=(sql,args)=>db.query(sql,args),v=async(sql,args)=>(await q(sql,args)).rows[0].v;
 await q("INSERT INTO public.households(id,name) VALUES($1,'A'),($2,'B')",[A,B]);
 await q("INSERT INTO public.household_members VALUES($1,$2,'owner'),($1,$3,'member')",[A,user,member]);
 const today="(statement_timestamp() AT TIME ZONE 'Europe/Kaliningrad')::date";
 const current="CASE WHEN extract(day FROM "+today+")<10 THEN (date_trunc('month',"+today+")-interval '1 month')::date+24 WHEN extract(day FROM "+today+")<25 THEN date_trunc('month',"+today+")::date+9 ELSE date_trunc('month',"+today+")::date+24 END";
 const prev="CASE WHEN extract(day FROM d)=10 THEN (date_trunc('month',d)-interval '1 month')::date+24 ELSE date_trunc('month',d)::date+9 END";
 const {rows:[period]}=await q("WITH c AS (SELECT "+current+" d) SELECT d::text AS curr,("+prev+")::text AS prev FROM c");
 // Before cutover insert old and new; initialise pots, then plan the explicit pending contribution.
 const make=async(h,date,income)=>v("INSERT INTO public.months(household_id,year,month,half,income) SELECT $1,extract(year FROM $2::date),extract(month FROM $2::date),CASE extract(day FROM $2::date) WHEN 10 THEN 1 ELSE 2 END,$3 RETURNING id v",[h,date,income]);
 const old=await make(A,period.prev,2300),next=await make(A,period.curr,5000),foreign=await make(B,period.curr,9000);
 await q("INSERT INTO budget_pots_private.cutovers(household_id,cutoff) VALUES($1,$2)",[A,period.prev]);
 await q("INSERT INTO budget_pots_private.goals(household_id,id,title,balance,target) VALUES($1,1,'Repair',0,5000)",[A]);
 await q("INSERT INTO budget_pots_private.sprint_plans VALUES($1,$2,$4),($1,$3,$5)",[A,old,next,JSON.stringify([{id:1,amount:500}]),JSON.stringify([{id:1,amount:1000}])]);
 const pay=await v("INSERT INTO public.entries(household_id,month_id,type,category,name,planned) VALUES($1,$2,'mandatory','general','Utilities',800) RETURNING id v",[A,old]);
 const as=async u=>{await db.exec('RESET ROLE; SET ROLE authenticated');await q("SELECT set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:u})]);};
 await as(user);
 const payload={previous_id:old,next_id:next,previous_revision:1,next_revision:1,remaining:1000,category:'general',destination:'next',confirmed_transfer:false,payments:{[pay]:{amount:800,action:'move'}},pots:{1:{amount:500,action:'move'}}};
 const close=(h,p,key=randomUUID())=>v("SELECT public.budget_close_sprint($1,$2,$3) v",[h,key,p]);
 await assert.rejects(close(B,payload),/not_member/);
 await assert.rejects(close(A,{...payload,next_id:foreign}),/not_found/);
 await assert.rejects(close(A,{...payload,remaining:9999}),/invalid_cash_reconciliation/);
 await assert.rejects(close(A,{...payload,pots:{}}),{code:'PT409',message:'revision_conflict'});
 assert.equal(await v('SELECT count(*)::int v FROM public.entries WHERE month_id=$1',[next]),0);
 const key=randomUUID(),result=await close(A,payload,key);
 assert.equal(result.missing,1300);assert.equal(result.carried,1000);
 assert.equal(result.previous.carry_out,1000);assert.equal(result.month.carry_in,1000);assert.equal(result.month.income,5000);
 assert.deepEqual(await close(A,payload,key),result);
 await assert.rejects(close(A,payload),{code:'PT409',message:'revision_conflict'});
 await as(member);
 await assert.rejects(close(A,{...payload,previous_revision:result.previous.revision,next_revision:result.month.revision}),/sprint_already_closed/);
 const n=await v("SELECT jsonb_agg(to_jsonb(e)) v FROM public.entries e WHERE month_id=$1",[next]);assert.equal(n.length,1);assert.equal(n[0].planned,800);
 const prevRows=await v("SELECT jsonb_agg(to_jsonb(e)) v FROM public.entries e WHERE month_id=$1",[old]);
 assert.equal(cloudSummary({...result.previous,entries:prevRows}).remaining,0);
 assert.equal(cloudSummary({...result.month,entries:n}).remaining,6000);
 const plan=await v("SELECT public.budget_pots_contribution_summary($1,$2) v",[A,next]);assert.deepEqual(plan.plan,[{id:1,amount:1500}]);
 assert.equal(await v("SELECT public.budget_is_member($1) v",[B]),false);
 // A late historical correction reopens the reconciliation without duplicating an existing transfer.
 await db.exec('RESET ROLE');
 await q("UPDATE public.months SET income=income+100,revision=revision+1 WHERE id=$1",[old]);
 await as(member);
 // A read of the forecast must start from actual balances until closure.
 const {forecastSnapshot}=await import('../shared/forecast.mjs');
 const readForecast=async()=>{
   const snapshot=await v("SELECT public.budget_member_forecast_read($1) v",[A]);
   return forecastSnapshot(snapshot.inputs,snapshot.record);
 };
 const beforeReclose=await readForecast();
 const reclose=await close(A,{...payload,previous_revision:result.previous.revision+1,next_revision:result.month.revision,
   remaining:100,payments:{},pots:{},destination:'pot-1',confirmed_transfer:true});
 assert.equal(reclose.missing,0);assert.equal(reclose.carried,0);
 assert.equal(reclose.previous.saved,100);assert.equal(reclose.previous.carry_out,1000);
 assert.equal(reclose.month.carry_in,1000);
 assert.equal((await v("SELECT public.budget_pots_contribution_summary($1,$2) v",[A,old])).actual,100);
 const afterReclose=await readForecast();
 assert.equal(afterReclose.goals.find(g=>g.id===1).balance,beforeReclose.goals.find(g=>g.id===1).balance+100);
 assert.equal(afterReclose.result.goals.find(g=>g.id===1).endBalance,beforeReclose.result.goals.find(g=>g.id===1).endBalance+100);
 assert.deepEqual(afterReclose.active,beforeReclose.active);
 assert.deepEqual(afterReclose.draft,beforeReclose.draft);
 // Confirming completed obligations records actuals, and excludes them from
 // the missing-expense difference before moving the residual.
 await db.exec('RESET ROLE');
 const C=randomUUID();
 await q("INSERT INTO public.households(id,name) VALUES($1,'C')",[C]);
 await q("INSERT INTO public.household_members VALUES($1,$2,'owner')",[C,user]);
 const pastC=await make(C,period.prev,2300),nowC=await make(C,period.curr,5000);
 await q("INSERT INTO budget_pots_private.cutovers(household_id,cutoff) VALUES($1,$2)",[C,period.prev]);
 await q("INSERT INTO budget_pots_private.goals(household_id,id,title,balance,target) VALUES($1,1,'Repair',0,5000)",[C]);
 await q("INSERT INTO budget_pots_private.sprint_plans VALUES($1,$2,$3)",[C,pastC,JSON.stringify([{id:1,amount:500}])]);
 const payC=await v("INSERT INTO public.entries(household_id,month_id,type,category,name,planned) VALUES($1,$2,'mandatory','general','Utilities',800) RETURNING id v",[C,pastC]);
 await as(user);
 const paid=await close(C,{...payload,previous_id:pastC,next_id:nowC,remaining:500,
   payments:{[payC]:{amount:800,action:'paid'}},pots:{1:{amount:500,action:'paid'}}});
 assert.equal(paid.missing,500);assert.equal(paid.previous.saved,500);assert.equal(paid.carried,500);
 assert.equal(await v("SELECT actual::int v FROM public.entries WHERE id=$1",[payC]),800);
 assert.equal((await v("SELECT public.budget_pots_contribution_summary($1,$2) v",[C,pastC])).actual,500);
 assert.equal(await v("SELECT count(*)::int v FROM public.entries WHERE month_id=$1",[nowC]),0);

 // Allocate real residual to a specific planned row; stale and cross-family
 // destination revisions fail atomically, and retries must never add twice.
 await db.exec('RESET ROLE');
 const D=randomUUID();await q("INSERT INTO households(id,name) VALUES($1,'D')",[D]);
 await q("INSERT INTO household_members VALUES($1,$2,'owner')",[D,user]);
 const pastD=await make(D,period.prev,2300),nowD=await make(D,period.curr,5000);
 const food=await v("INSERT INTO entries(household_id,month_id,type,category,name,planned,actual) VALUES($1,$2,'planned','general','Food',1000,1200) RETURNING id v",[D,nowD]);
 const foreignRow=await v("INSERT INTO entries(household_id,month_id,type,category,name,planned) VALUES($1,$2,'planned','general','Foreign',500) RETURNING id v",[B,foreign]);
 await as(user);
 const planPayload={...payload,previous_id:pastD,next_id:nowD,remaining:1000,payments:{},pots:{},destination:'next-entry-'+food+'-1'};
 await assert.rejects(close(D,{...planPayload,destination:'next-entry-'+foreignRow+'-1'}),{code:'PT409'});
 await assert.rejects(close(D,{...planPayload,destination:'next-entry-'+food+'-2'}),{code:'PT409'});
 assert.equal(await v('SELECT carry_in v FROM months WHERE id=$1',[nowD]),null);
 const planKey=randomUUID(),allocation=await close(D,planPayload,planKey);
 assert.equal(allocation.carried,1000);assert.equal(allocation.missing,1300);
 assert.equal(allocation.month.income,5000);assert.equal(allocation.month.carry_in,1000);
 assert.equal(await v('SELECT planned::int v FROM entries WHERE id=$1',[food]),2200);
 assert.equal(await v('SELECT actual::int v FROM entries WHERE id=$1',[food]),1200);
 const carriedRows=await v("SELECT jsonb_agg(to_jsonb(e)) v FROM entries e WHERE month_id=$1",[nowD]);
 assert.equal(cloudSummary({...allocation.month,entries:carriedRows}).free,3800);
 assert.deepEqual(await close(D,planPayload,planKey),allocation);
 assert.equal(await v('SELECT planned::int v FROM entries WHERE id=$1',[food]),2200);
 // A later old-period correction can be carried to a new planned article.
 await db.exec('RESET ROLE');await q('UPDATE months SET income=income+100,revision=revision+1 WHERE id=$1',[pastD]);await as(user);
 const fresh=await close(D,{...planPayload,previous_revision:allocation.previous.revision+1,next_revision:allocation.month.revision,remaining:100,destination:'next-plan'});
 const created=await v("SELECT jsonb_build_object('planned',planned,'actual',actual) v FROM entries WHERE month_id=$1 AND name='Перенос прошлого спринта'",[nowD]);
 assert.deepEqual(created,{planned:100,actual:0});
 assert.equal(fresh.month.carry_in,1100);

});
