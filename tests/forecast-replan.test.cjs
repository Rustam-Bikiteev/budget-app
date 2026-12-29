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
