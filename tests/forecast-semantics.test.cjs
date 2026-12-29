const {test}=require('node:test');
const assert=require('node:assert/strict');

test('future sprint summary uses the published plan, not previously entered current facts',async()=>{
  const {businessDate,initialPeriod,shiftPeriod}=await import('../shared/domain.mjs');
  // The UI's imported controller registers a calendar click handler at load.
  global.document={addEventListener(){}};
  const {sprintOverview,currentSprintSummary}=await import('../ui/forecast-view.mjs');
  delete global.document;
  const period=initialPeriod(businessDate(new Date()),'cloud'), next=shiftPeriod(period,1);
  const state={...next,monthId:1,income:165000,saved:15000,entries:[
    {type:'mandatory',planned:10000,actual:12000},{type:'planned',planned:40000,actual:50000}
  ]};
  const projection={plannedIncome:214000,mandatoryPlan:34000,livingPlan:100000,potTargets:[{id:1,amount:80000}]};
  const future=sprintOverview(state,15000,projection);
  assert.equal(future.started,false);
  assert.equal(future.future,true);
  assert.equal(future.incomeLabel,'Плановый доход');
  assert.deepEqual([future.income,future.mandatory,future.living,future.planned],[214000,34000,100000,80000]);
  assert.match(currentSprintSummary(state,15000,projection),/214\s000/);
  assert.doesNotMatch(currentSprintSummary(state,15000,projection),/165\s000/);
  assert.match(currentSprintSummary(state,15000,null),/ещё не запланирован/);
});
