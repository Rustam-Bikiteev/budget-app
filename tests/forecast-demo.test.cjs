const test=require('node:test');
const assert=require('node:assert/strict');

test('forecast walks six cross-year sprints and never uses money before receipt', async()=>{
  const {seedForecast,forecast}=await import('../design/forecast-model.mjs');
  const pots=[{id:1,title:'Отпуск',balance:22000,target:120000,due:'2027-01-03'}];
  const plan=seedForecast({year:2026,month:12,half:1},pots);
  assert.equal(plan.length,6);
  assert.equal(plan[0].start,'2026-12-25');
  assert.equal(plan[5].end,'2027-03-24');
  const clear=forecast(plan,pots);
  assert.equal(clear.goals[0].endBalance,82000);
  assert.equal(clear.goals[0].atDeadline,22000);
  plan[0].contributions[0].amount=40000;
  plan[0].transferDate='2026-12-26';
  plan[0].payment={id:1,amount:30000,date:'2026-12-27'};
  const short=forecast(plan,pots);
  assert.equal(short.rows[0].contributed,0);
  assert.equal(short.rows[0].paid,0);
  assert.deepEqual(short.rows[0].warnings.map(x=>[x.kind,x.amount]),[['contribution',16000],['payment',8000]]);
  assert.equal(short.goals[0].endBalance,72000);
  assert.equal(pots[0].balance,22000);
});

test('one draft spans all six sprints, only explicit apply updates plan and stale data is refused',async()=>{
  const {seedForecast,createForecastApi}=await import('../design/forecast-model.mjs');
  const pots=[{id:1,title:'Отпуск',balance:22000,target:120000,due:''}];
  const seed=seedForecast({year:2026,month:12,half:1},pots);
  let live='unchanged', writes=0, applied=[];
  const request=createForecastApi({seed,pots:()=>pots,planStamp:()=>live,onApply:plan=>{writes++;applied=plan;}});
  const call=(path,method,body)=>request(new Request('https://budget-demo.invalid/v1/forecast'+path,
    {method,...(body===undefined?{}:{body:JSON.stringify(body)})}));
  const proposed=structuredClone(seed);
  proposed[0].living.amount-=10000;
  proposed[1].contributions[0].amount=15000;
  let resp=await call('/draft','PUT',{revision:0,plan:proposed});
  assert.equal(resp.status,200);
  let data=await resp.json();
  assert.equal(writes,0);
  assert.equal(data.active[0].living.amount,seed[0].living.amount);
  assert.equal(data.draft.length,6);
  assert.equal(data.result.goals[0].endBalance,87000);
  assert.equal((await call('/apply','POST',{revision:0})).status,409);
  live='edited outside';
  assert.equal((await call('/apply','POST',{revision:1})).status,409);
  assert.equal(writes,0);
  data=await (await call('/draft','PUT',{revision:1,plan:null})).json();
  assert.equal(data.draft,null);
  data=await (await call('/draft','PUT',{revision:2,plan:proposed})).json();
  data=await (await call('/apply','POST',{revision:3})).json();
  assert.equal(data.draft,null);
  assert.equal(writes,1);
  assert.equal(applied[0].living.amount,proposed[0].living.amount);
  assert.equal(pots[0].balance,22000);
  assert.equal((await call('/apply','POST',{revision:3})).status,409);
});

test('multiple dated payments across one or more pots are independent and never double-count legacy payment',async()=>{
  const {emptyForecast,forecast,normalizeForecast}=await import('../shared/forecast.mjs');
  const pots=[{id:1,title:'Зубы',balance:44000,target:100000},{id:2,title:'Машина',balance:5000,target:50000}];
  const base=emptyForecast({year:2026,month:12,half:1},pots);
  const proposed=structuredClone(base), first=proposed[0];
  first.income[0].amount=10000;
  first.contributions[0].amount=5000;
  first.payments=[{id:1,date:first.start,amount:30000},{id:2,date:first.start,amount:2000},
    {id:1,date:first.end,amount:25000},{id:2,date:first.end,amount:1000}];
  const normalized=normalizeForecast(proposed,base,pots);
  const result=forecast(normalized,pots).rows[0];
  assert.deepEqual(result.balances,{1:19000,2:2000});
  assert.equal(result.paid,33000);
  assert.deepEqual(result.paymentResults.map(p=>p.paid),[30000,2000,0,1000]);
  assert.equal(result.warnings[0].kind,'payment');
  assert.equal(pots[0].balance,44000);
  assert.throws(()=>normalizeForecast([{...first,payment:first.payments[0]},...proposed.slice(1)],base,pots),/список оплат/);
  assert.throws(()=>normalizeForecast([{...first,payments:[{id:1,date:first.start,amount:-1}]},...proposed.slice(1)],base,pots),/Проверьте суммы/);
});
