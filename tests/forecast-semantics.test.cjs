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

test('current goal tile uses confirmed payments and balance, never a forecast payment',async()=>{
  global.document={addEventListener(){}};
  const {renderActualPotGoals,contributionTile,sprintSummary}=await import('../ui/forecast-view.mjs');
  delete global.document;
  const el={dataset:{actualGoal:'2'},hidden:true,innerHTML:''};
  const host={querySelectorAll:()=>[el]};
  const goal={id:2,title:'Зубы',target:100000,mode:'payments',progress:{after:{paid:20000,balance:30000,remaining:50000}}};
  renderActualPotGoals(host,[goal]);
  assert.equal(el.hidden,false);
  assert.match(el.innerHTML,/width:20%/);
  assert.match(el.innerHTML,/width:30%/);
  assert.match(el.innerHTML,/Ещё накопить<b>50\s000 ₽/);
  goal.progress.after={paid:null,balance:30000,remaining:null};
  renderActualPotGoals(host,[goal]);
  assert.equal(el.innerHTML,'<small>Факт оплат недоступен</small>');
  assert.match(contributionTile(30000,30000,false,true),/Есть невыполненные взносы/);
  assert.doesNotMatch(contributionTile(30000,30000,false,true),/pots-status done/);
  assert.match(sprintSummary({income:10,mandatory:5,living:4,planned:2}),/is-deficit/);
  assert.doesNotMatch(sprintSummary({income:10,mandatory:5,living:4,planned:1}),/is-surplus/);
});
