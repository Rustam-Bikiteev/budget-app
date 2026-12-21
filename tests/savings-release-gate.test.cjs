const test = require('node:test');
const assert = require('node:assert/strict');

test('legacy cutover inherits only the latest signed correction and actual deposits through cutoff', async () => {
  const {savingsThroughPeriod} = await import('../shared/domain.mjs');
  const {createPots} = await import('../design/pots-model.mjs');
  const cutoff = {year:2027, month:1, half:1};
  const rows = [
    {year:2027,month:1,half:2,saved:0,planned:90000},
    {...cutoff,saved:10500},
    {year:2026,month:12,half:2,saved:12000,savings_opening_balance:-2000},
    {year:2026,month:12,half:1,saved:15000,savings_opening_balance:80000},
  ];
  const before = structuredClone(rows);
  const opening = savingsThroughPeriod(rows,cutoff);
  assert.equal(opening,20500);
  const pots = createPots([{title:'Без цели',balance:opening}]);
  assert.equal(pots.list()[0].balance,20500);
  assert.deepEqual(pots.summary(1),{plan:0,actual:0,funding:0,toSetAside:0});
  assert.deepEqual(rows,before);
  assert.equal(savingsThroughPeriod(rows.map((r,i)=>i===2?{...r,savings_opening_balance:0}:r),cutoff),22500);
});

test('excess in one pot cannot close another planned contribution; only fact affects cash', async () => {
  const {createPots} = await import('../design/pots-model.mjs');
  const {cloudSummary} = await import('../shared/domain.mjs');
  const pots = createPots([{title:'Машина',balance:200},{title:'Отпуск',balance:300}]);
  const cash = () => {
    const savingsDetail = pots.summary(1);
    const {free,remaining} = cloudSummary({income:5000,saved:savingsDetail.actual,entries:[],savingsDetail});
    return {free,remaining};
  };
  pots.setAllocations(1,[{id:1,plan:1000,actual:1300},{id:2,plan:2000,actual:0}]);
  assert.equal(pots.summary(1).toSetAside,2000);
  assert.deepEqual(cash(),{free:1700,remaining:3700});
  pots.setAllocations(1,[{id:2,plan:2000,actual:1000}]);
  assert.equal(pots.summary(1).toSetAside,1000);
  assert.deepEqual(cash(),{free:1700,remaining:2700});
  pots.saveGoal(2,{title:'Новый отпуск',balance:1250,target:5000,due:'2027-07-01',period:1});
  assert.equal(pots.list()[1].balance,1250);
  assert.equal(pots.summary(1).actual,2300);
  assert.deepEqual(cash(),{free:1700,remaining:2700});
});

test('failed batch after a funded contribution leaves all pots unchanged; refund is scoped and exact', async () => {
  const {createPots} = await import('../design/pots-model.mjs');
  const pots = createPots([{title:'Лечение'},{title:'Машина',balance:0.11}]);
  pots.setAllocations(1,[{id:1,plan:0.30,actual:0.30},{id:2,plan:1.04,actual:0.05}]);
  pots.debit({goal:1,period:2,entry:21,amount:0.20,title:'Исследование'});
  pots.debit({goal:2,period:2,entry:21,amount:0.07,title:'Исследование'});
  assert.equal(pots.summary(1).funding,0);
  assert.equal(pots.summary(2).funding,0.27);
  const before = pots.allocations(1);
  assert.throws(()=>pots.setAllocations(1,[{id:2,plan:9,actual:4},{id:1,plan:0.30,actual:0.19}]),/уже частично потрачен/);
  assert.deepEqual(pots.allocations(1),before);
  assert.deepEqual(pots.list().map(p=>p.balance),[0.10,0.09]);
  pots.adjustExpense(21,0);
  pots.adjustExpense(21,0);
  assert.equal(pots.summary(2).funding,0);
  assert.deepEqual(pots.list().map(p=>p.balance),[0.30,0.16]);
});
