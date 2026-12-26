const {test}=require('node:test');
const assert=require('node:assert/strict');
const {emptyForecast,forecast,paymentProposal}=require('../shared/forecast.mjs');
const p=(year,month,half)=>({year,month,half});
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
