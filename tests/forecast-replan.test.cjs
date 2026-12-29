const test=require('node:test');
const assert=require('node:assert/strict');

async function fixture(){
  const {emptyForecast,forecast}=await import('../shared/forecast.mjs');
  const {replanForecast}=await import('../shared/forecast-replan.mjs');
  const goals=[{id:2,title:'Ремонт',balance:7000,target:0},{id:3,title:'Подушка',balance:570000,target:600000,due:'2027-12-31'},
    {id:4,title:'Ребёнок',balance:80000,target:100000,due:''},{id:5,title:'Отпуск',balance:200000,target:200000,due:'2027-09-24'}];
  const plan=emptyForecast({year:2026,month:12,half:2},goals,[],24);
  for(const s of plan){s.income[0].amount=10000;s.mandatory.amount=3000;s.living.amount=4500;s.contributions=[{id:2,amount:2500}]}
  const run=(opts={})=>replanForecast(plan,goals,{from:plan[0].start,to:plan.at(-1).start,year:2027,source:2,mode:'stop',unit:'percent',
    destinations:[{id:3,value:60},{id:4,value:20},{id:'living',value:20}],...opts});
  return {plan,goals,run,forecast};
}
test('bulk reduction conserves the plan, recalculates 24 sprints and compares exact deadline balances',async()=>{
  const {plan,goals,run}=await fixture(),original=structuredClone(plan),originalGoals=structuredClone(goals),r=run();
  assert.equal(r.changes.length,24);assert.equal(r.released,60000);assert.equal(r.allocated,60000);assert.equal(r.unallocated,0);
  assert.deepEqual(r.totals,[{id:3,amount:36000},{id:4,amount:12000},{id:'living',amount:12000}]);
  assert.ok(r.plan.every(s=>s.living.amount===5000&&s.contributions.find(c=>c.id===2).amount===0&&s.contributions.find(c=>c.id===3).amount===1500));
  assert.deepEqual(plan,original);assert.deepEqual(goals,originalGoals);
  const pillow=r.goals.find(g=>g.id===3),child=r.goals.find(g=>g.id===4);
  assert.deepEqual([pillow.before,pillow.after,pillow.reached],[570000,606000,true]);
  assert.deepEqual([child.before,child.after,child.shortfall],[80000,92000,8000]);
  assert.equal(r.warnings.length,0);
});
test('selected half and dates only, preserve empty rows and unrelated values',async()=>{
  const {plan,run}=await fixture();
  for(const row of [plan[2]]){row.income[0].amount=0;row.mandatory.amount=0;row.living.amount=0;row.contributions=[]}
  const r=run({from:plan[0].start,to:plan[5].start,half:1,destinations:[]});
  assert.equal(r.changes.length,2);assert.equal(r.unallocated,5000);
  for(let i=0;i<plan.length;i++)if(![0,4].includes(i))assert.deepEqual(r.plan[i],plan[i]);
});
test('split rounding conserves each variable sprint to the kopeck; fixed over-allocation rejected',async()=>{
  const {plan,run}=await fixture();
  plan[0].contributions[0].amount=.01;plan[1].contributions[0].amount=.02;
  const r=run({from:plan[0].start,to:plan[1].start,destinations:[{id:3,value:33.33},{id:4,value:33.33},{id:'living',value:33.34}]});
  assert.equal(r.allocated,.03);assert.equal(r.unallocated,0);
  for(const c of r.changes)assert.equal(Math.round((c.parts.reduce((a,b)=>a+b,0)+c.unallocated)*100),Math.round(c.released*100));
  assert.throws(()=>run({unit:'rubles',destinations:[{id:3,value:500}]}),/освобождается/);
  assert.throws(()=>run({destinations:[{id:3,value:80},{id:4,value:21}]}),/100%/);
  assert.throws(()=>run({destinations:[{id:2,value:100}]}),/разными/);
});
test('increase uses free plan only; mixed set preserves different old contributions',async()=>{
  const {plan,run}=await fixture();
  assert.throws(()=>run({mode:'increase',value:1,destinations:[]}),/недостаточно/);
  plan[0].income[0].amount+=1000;
  let r=run({from:plan[0].start,to:plan[0].start,mode:'increase',value:500,destinations:[]});
  assert.equal(r.added,500);assert.equal(r.plan[0].contributions[0].amount,3000);
  plan[0].contributions[0].amount=1000;plan[1].contributions[0].amount=3000;
  r=run({from:plan[0].start,to:plan[1].start,mode:'set',value:2000,destinations:[{id:3,value:100}]});
  assert.equal(r.added,1000);assert.equal(r.released,1000);assert.equal(r.totals[0].amount,1000);
  assert.equal(r.plan[0].contributions.length,1);
});
test('future payments stay in plan unless explicitly cancelled; new payment failure is called out',async()=>{
  const {plan,run}=await fixture();
  plan[0].payments=[{id:2,amount:9000,date:plan[0].end},{id:3,amount:1000,date:plan[0].end}];plan[0].payment=null;
  const r=run();assert.deepEqual(r.plan[0].payments,plan[0].payments);
  assert.ok(r.warnings.some(w=>w.kind==='payment'&&w.id===2&&w.amount===2000));
  const cancelled=run({cancelPayments:true});assert.deepEqual(cancelled.plan[0].payments,[plan[0].payments[1]]);
  assert.equal(cancelled.cancelledPayments.length,1);
});
test('goal assessment ignores transfers after deadline/calendar cutoff; outside horizon is incomplete',async()=>{
  const {plan,goals,run}=await fixture();
  goals[2].due='2027-02-01';goals[3].due='2028-04-01';
  plan.at(-1).transferDate=plan.at(-1).end;
  const r=run();
  assert.equal(r.goals.find(g=>g.id===3).after,604500);
  assert.equal(r.goals.find(g=>g.id===4).after,81000);
  assert.equal(r.goals.find(g=>g.id===5).partial,true);
});
test('a reduced existing shortage is not presented as a new warning',async()=>{
  const {plan,run}=await fixture();
  plan[0].income[0].amount=8500; // 1000 free for an existing 2500 contribution
  const r=run({from:plan[0].start,to:plan[0].start,mode:'set',value:2000,destinations:[]});
  assert.equal(r.warnings.length,0);
});

test('payment goals use chronological obligations, not target balance or successful-payment residual',async()=>{
  const {plan,goals,run,forecast}=await fixture();
  // Use one funded pot, two payments on different dates, and a later transfer.
  const g=goals[0];Object.assign(g,{balance:30000,target:285000,goal_mode:'payments'});
  for(const s of plan){s.income[0].amount=100000;s.mandatory.amount=0;s.living.amount=0;s.contributions=[]}
  plan[0].contributions=[{id:2,amount:60000}];plan[0].transferDate='2027-01-20';plan[0].payments=[{id:2,amount:50000,date:'2027-01-12'},{id:2,amount:40000,date:'2027-01-22'}];
  const read=opts=>run({from:plan[0].start,to:plan[0].start,source:2,mode:'set',value:60000,destinations:[],...opts}).goals.find(g=>g.id===2);
  let result=read();assert.equal(result.mode,'payments');assert.equal(result.reached,false);
  assert.deepEqual(result.payments.map(p=>[p.available,p.deficit]),[[30000,20000],[40000,0]]);
  assert.equal(result.firstRisk.date,'2027-01-12');assert.equal(result.after,0);assert.equal(result.endDeficit,0);
  assert.equal(forecast(plan,goals).goals[0].endBalance,50000); // unpaid item is not free
  result=read({value:40000});assert.equal(result.endDeficit,20000);
  assert.deepEqual(result.payments.map(p=>p.deficit),[20000,20000]);
  const changed=run({from:plan[0].start,to:plan[0].start,source:2,mode:'set',value:40000,destinations:[]});
  assert.ok(changed.warnings.some(w=>w.date==='2027-01-22'&&w.kind==='payment'&&w.amount===20000));
  plan[0].transferDate='2027-01-12'; // same-day deposit first, fully funded
  result=read();assert.equal(result.reached,true);assert.equal(result.after,0);assert.equal(result.firstRisk,null);
  result=read({cancelPayments:true});assert.equal(result.noSchedule,true);assert.equal(result.reached,false);assert.equal(result.previousPayments,2);
  // Balance goals may also have planned expenses; reaching the target later
  // never clears a missed obligation earlier in the year.
  g.goal_mode='balance';g.target=1000;plan[0].transferDate='2027-01-20';plan[1].contributions=[{id:2,amount:50000}];
  result=read();assert.equal(result.balanceReached,true);assert.equal(result.reached,false);assert.equal(result.firstRisk.deficit,20000);
});
test('same-day payments share funds and do not spend a forecast transfer that failed',async()=>{
  const {plan,goals,run}=await fixture();const g=goals[0];Object.assign(g,{balance:60000,target:0,goal_mode:'payments'});
  for(const s of plan)s.contributions=[];
  plan[0].payments=[{id:2,amount:40000,date:plan[0].start},{id:2,amount:30000,date:plan[0].start}];
  plan[0].contributions=[{id:2,amount:2500}];plan[0].income[0].date=plan[0].end;
  const r=run({from:plan[0].start,to:plan[0].start,source:2,mode:'set',value:2500,destinations:[]});
  const g2=r.goals.find(g=>g.id===2);assert.equal(g2.firstRisk.deficit,10000);assert.equal(g2.firstRisk.available,20000);assert.equal(g2.endDeficit,10000);
});
test('payment assessment includes the transition payment after Dec 31, year-end balance remains dated',async()=>{
  const {plan,goals,run}=await fixture();const g=goals[0];Object.assign(g,{balance:7000,target:0,goal_mode:'payments'});
  plan.at(-1).payments=[{id:2,amount:100000,date:plan.at(-1).end}];
  const r=run({destinations:[]});const assessment=r.goals.find(g=>g.id===2);
  assert.equal(assessment.cutoff,'2027-12-31');assert.equal(assessment.after,7000);
  assert.equal(assessment.firstRisk.date,'2028-01-09');assert.equal(assessment.endDeficit,93000);assert.equal(assessment.reached,false);
});

test('five-payment treatment example: successful zero/low balance is not a failed savings target',async()=>{
  const {plan,goals,run}=await fixture();Object.assign(goals[0],{balance:91600,target:285000,goal_mode:'payments'});
  const deposits=[29500,25500,53500,49500,53500,49500,5000,0,0];
  const payments=[0,53100,0,0,52000,150000,0,20000,46000];
  for(const [i,s] of plan.entries()){
    s.income[0].amount=100000;s.mandatory.amount=0;s.living.amount=0;
    s.contributions=deposits[i]?[{id:2,amount:deposits[i]}]:[];s.payment=null;
    s.payments=payments[i]?[{id:2,amount:payments[i],date:s.end}]:[];
  }
  const normal=run({from:plan[2].start,to:plan[4].start,source:2,mode:'decrease',value:0,destinations:[]}).goals.find(g=>g.id===2);
  assert.equal(normal.paymentTotal,321100);assert.equal(normal.reached,true);assert.equal(normal.after,36500);
  const change=run({from:plan[2].start,to:plan[4].start,source:2,mode:'decrease',value:35000,destinations:[]});
  const risk=change.goals.find(g=>g.id===2);
  assert.equal(change.released,105000);assert.equal(risk.firstRisk.date,'2027-04-09');assert.equal(risk.firstRisk.deficit,7500);
  assert.equal(risk.firstRisk.available,142500);assert.equal(risk.endDeficit,68500);assert.equal(risk.reached,false);
});

test('independent sprint cursor uses actual linked payments and projected executed payments only',async()=>{
  const {plan,goals,run}=await fixture();
  Object.assign(goals[0],{balance:91600,target:350000,goal_mode:'payments'});
  const deposits=[29500,25500,53500,49500,53500,49500,5000,0,0];
  const payments=[0,53100,0,0,52000,150000,0,20000,46000];
  for(const [i,s] of plan.entries()){
    s.income[0].amount=100000;s.mandatory.amount=0;s.living.amount=0;
    s.contributions=deposits[i]?[{id:2,amount:deposits[i]}]:[];
    s.payments=payments[i]?[{id:2,amount:payments[i],date:s.end}]:[];
  }
  const opts={from:plan[2].start,to:plan[4].start,source:2,mode:'decrease',value:0,destinations:[],paymentActuals:[{id:2,amount:10000}]};
  const get=asOf=>run({...opts,asOf}).goals.find(g=>g.id===2).progress;
  let p=get('now');assert.deepEqual([p.after.paid,p.after.balance,p.after.remaining],[10000,91600,248400]);
  p=get(plan[0].end);assert.deepEqual([p.after.paid,p.after.balance,p.after.remaining],[10000,121100,218900]);
  p=get(plan[1].end);assert.deepEqual([p.after.paid,p.after.balance,p.after.remaining],[63100,93500,193400]);
  p=get(plan[8].end);assert.deepEqual([p.after.paid,p.after.balance,p.after.remaining],[331100,36500,0]);
  assert.equal(p.after.payments.length,5);
  const old=run({...opts,asOf:plan[8].end,paymentActuals:undefined}).goals.find(g=>g.id===2).progress;
  assert.equal(old.after.paid,null);assert.equal(old.after.remaining,null);
  const partial=run({...opts,value:35000,asOf:plan[0].end});
  assert.equal(partial.goals.find(g=>g.id===2).progress.laterRisk.date,'2027-04-09');
  const compared=partial.goals.find(g=>g.id===2).progress;
  assert.equal(compared.before.laterRisk,null);
  assert.equal(compared.after.laterRisk.date,'2027-04-09');
  assert.equal(compared.before.totalPlanned,321100);
  assert.equal(compared.after.totalPlanned,321100);
  const hypothetical=run({...opts,mode:'stop',from:plan[0].start,to:plan.at(-1).start,asOf:'now'}).goals.find(g=>g.id===2).progress;
  assert.deepEqual(hypothetical.before,hypothetical.after);
  assert.ok(partial.warnings.some(w=>w.date==='2027-04-09'));
  const missed=run({...opts,value:35000,asOf:plan[8].end}).goals.find(g=>g.id===2).progress;
  assert.equal(missed.after.firstRisk.date,'2027-04-09');
  assert.ok(missed.after.unpaid>0);
  assert.equal(missed.after.paid,10000+missed.after.forecastPaid);
  assert.throws(()=>get('2027-01-23'),/Выберите спринт/);
});
