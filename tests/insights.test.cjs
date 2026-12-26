const {test}=require('node:test');
const assert=require('node:assert/strict');
const {purchaseImpact,closedPeriods,spendingReport,recurringGap}=require('../shared/insights.mjs');
const {emptyForecast,forecast,paymentProposal}=require('../shared/forecast.mjs');
const p=(year,month,half)=>({year,month,half});
const entry=(name,planned,actual,category='shared',id=1,type='planned')=>({name,planned,actual,category,id,type});

test('purchase preview reuses reserved plan, does not mutate or double-charge, checks cash',()=>{
 const state={income:1000,saved:200,entries:[entry('Food',400,100),entry('Mortgage',150,150,'shared',2,'mandatory')]};
 const before=structuredClone(state);
 let result=purchaseImpact(state,250,1);
 assert.equal(result.before.free,250);assert.equal(result.after.free,250);assert.equal(result.covered,250);
 assert.equal(result.before.remaining-result.after.remaining,250);
 result=purchaseImpact(state,500,1);assert.equal(result.covered,300);assert.equal(result.after.free,50);
 result=purchaseImpact(state,300,null);assert.equal(result.after.free,-50);assert.equal(result.covered,0);
 result=purchaseImpact(state,750,null);assert.ok(result.after.remaining<0);
 assert.equal(purchaseImpact(state,10,2),null);assert.equal(purchaseImpact(state,-1,null),null);
 assert.deepEqual(state,before);
});
test('only closed periods: last day remains current and year transition is inclusive',()=>{
 const ms=[p(2027,1,1),p(2026,12,2),p(2026,12,1),p(2026,11,2),p(2026,11,1),p(2026,10,2)];
 assert.deepEqual(closedPeriods(ms,new Date(2027,0,9,12)).map(x=>[x.month,x.half]),[[12,1],[11,2],[11,1],[10,2]]);
 assert.deepEqual(closedPeriods(ms,new Date(2027,0,10,12)).map(x=>[x.month,x.half]),[[12,2],[12,1],[11,2],[11,1]]);
});
test('report uses named expense and category rather than mixing household members or mandatory, requires consecutive history',()=>{
 const periodList=[p(2026,12,1),p(2026,11,2),p(2026,11,1)];
 const reports=periodList.map((period,i)=>({...spendingReport({income:400,saved:20},[entry('Food',50,70+i),entry('Food',10,10,'me'),entry('Mortgage',90,95,'shared',2,'mandatory')]),period}));
 assert.equal(reports[0].plan,60);assert.equal(reports[0].spent,80);assert.equal(reports[0].mandActual,95);assert.equal(reports[0].remaining,205);
 const gap=recurringGap(reports);assert.equal(gap.name,'Food');assert.equal(gap.category,'shared');assert.equal(gap.amount,20);
 assert.equal(recurringGap(reports.slice(0,2)),undefined);
 assert.equal(recurringGap([reports[0],{...reports[1],partial:true},reports[2]]),undefined);
 assert.equal(recurringGap([reports[0],reports[1],{...reports[2],period:p(2026,10,2)}]),undefined);
});
test('shortfall proposal only uses free prior sprint funds and never edits the plan',()=>{
 const pots=[{id:1,title:'Goal',balance:20,target:0},{id:2,title:'Other',balance:0,target:0}];
 const plan=emptyForecast(p(2026,12,1),pots,[],3);
 plan[0].income[0].amount=60;plan[0].living.amount=10;plan[1].income[0].amount=40;
 plan[2].payment={id:1,date:plan[2].end,amount:100};
 const original=structuredClone(plan), warning=forecast(plan,pots).rows[2].warnings[0];
 let proposal=paymentProposal(plan,pots,warning);
 assert.equal(proposal.uncovered,0); assert.deepEqual(proposal.changes.map(c=>c.amount),[40,40]);
 assert.deepEqual(plan,original);
 plan[0].living.amount=40;
 proposal=paymentProposal(plan,pots,warning);
 assert.equal(proposal.uncovered,20);assert.equal(proposal.changes.reduce((a,c)=>a+c.amount,0),60);
 // No plan free funds => cannot invent money; balance is not a forecast income.
 plan[0].living.amount=60;plan[1].living.amount=40;
 assert.deepEqual(paymentProposal(plan,pots,warning),{changes:[],uncovered:80});
});
test('shortfall proposal does not break other future cash or payments',()=>{
 const pots=[{id:1,title:'Target',balance:0,target:0},{id:2,title:'Later',balance:0,target:0}];
 const plan=emptyForecast(p(2026,12,1),pots,[],3);
 plan[0].income[0].amount=100;
 plan[1].payment={id:1,date:plan[1].end,amount:80};
 // The apparent surplus funds a later already planned contribution.
 plan[2].contributions.find(c=>c.id===2).amount=100;
 plan[2].payment={id:2,date:plan[2].end,amount:100};
 const warning=forecast(plan,pots).rows[1].warnings[0];
 assert.deepEqual(paymentProposal(plan,pots,warning),{changes:[],uncovered:80});
});
