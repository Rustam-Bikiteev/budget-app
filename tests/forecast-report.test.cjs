const {test}=require('node:test');
const assert=require('node:assert/strict');

test('forecast report shows actual opening, skips empty periods, and reconciles dated payments',async()=>{
  const {emptyForecast,forecast}=await import('../shared/forecast.mjs');
  const {forecastReportModel,forecastReportHtml}=await import('../ui/forecast-report.mjs');
  const goals=[{id:1,title:'Без цели',balance:0,target:0},{id:2,title:'Зубы <script>alert(1)</script>',balance:58000,target:285000},
    {id:3,title:'Подушка',balance:44000,target:200000}];
  const active=emptyForecast({year:2026,month:12,half:1},goals);
  active[0].income[0].amount=100000;
  active[0].contributions=[{id:2,amount:33600},{id:3,amount:15000}];
  active[2].payments=[{id:2,amount:33100,date:active[2].end},{id:3,amount:100000,date:active[2].end}];
  const snapshot={active,draft:null,result:forecast(active,goals)};
  const original=JSON.stringify(snapshot);
  const m=forecastReportModel(snapshot);
  assert.equal(m.balanceNow,102000);
  assert.equal(m.endBalance,117500);
  assert.equal(m.contributed,48600);
  assert.equal(m.paid,33100);
  assert.equal(m.rows.length,2);
  assert.deepEqual(m.rows.map(r=>r.total),[150600,117500]); // 150600 - 33100 = 117500
  assert.deepEqual(m.payments.map(p=>p.paid),[33100,0]);
  assert.equal(m.goals.length,2);
  const html=forecastReportHtml(snapshot,'ember');
  assert.match(html,/data-theme="ember"/);
  assert.match(html,/Действующий план/);
  assert.match(html,/102\s000/);
  assert.match(html,/33100|33\s100/);
  assert.match(html,/не учтено/);
  assert.doesNotMatch(html,/<script>alert/);
  assert.match(html,/&lt;script&gt;/);
  assert.match(html,/role="tab" id="tab-0" aria-controls="chart-0" aria-selected="true"/);
  assert.match(html,/id="chart-1" aria-labelledby="tab-1" hidden/);
  assert.match(html,/id="area-1"/);
  assert.doesNotMatch(html,/class="goal-card"/);
  assert.equal(JSON.stringify(snapshot),original);
});

test('report distinguishes draft, empty forecast and theme without a write',async()=>{
  const {emptyForecast,forecast}=await import('../shared/forecast.mjs');
  const {forecastReportHtml,forecastReportModel}=await import('../ui/forecast-report.mjs');
  const goals=[{id:2,title:'Авто',balance:0,target:0}];
  const active=emptyForecast({year:2026,month:12,half:1},goals);
  const empty={active,result:forecast(active,goals)};
  assert.equal(forecastReportModel(empty).rows.length,0);
  assert.match(forecastReportHtml(empty,'paper'),/Пока нет заполненных спринтов/);
  const draft=structuredClone(active);
  draft[1].income[0].amount=1000;
  draft[1].contributions[0].amount=1000;
  const snapshot={active,draft,result:forecast(draft,goals)};
  assert.match(forecastReportHtml(snapshot,'paper'),/Черновик/);
  assert.equal(forecastReportModel(snapshot).endBalance,1000);
  assert.equal(active[1].contributions[0].amount,0);
});

test('future-year report uses projected opening and ignores stale future facts; missing history is not zero fact',async()=>{
  const {emptyForecast,forecast,annualRows}=await import('../shared/forecast.mjs');
  const {forecastReportModel,forecastReportHtml}=await import('../ui/forecast-report.mjs');
  const after={year:2026,month:12,half:1},goals=[{id:2,title:'Test',balance:58000,target:100000}];
  const active=emptyForecast(after,goals,[],25);
  active[0].income[0].amount=10000;
  active[0].contributions[0].amount=10000;
  active[1].income[0].amount=5000;
  active[1].contributions[0].amount=5000;
  active[1].payments=[{id:2,amount:3000,date:active[1].end}];
  const snapshot={active,goals,result:forecast(active,goals),calendar:{after,history:[
    {start:active[1].start,incomeActual:999999,contributionActual:999999,paymentActual:999999}
  ]}};
  const m=forecastReportModel(snapshot,2027);
  assert.equal(m.openingLabel,'К началу года по плану');
  assert.equal(m.balanceNow,68000);
  assert.equal(m.endBalance,70000);
  assert.equal(m.actualPaid,0);assert.equal(m.actualContributed,0);
  assert.equal(annualRows(snapshot,2027)[0].history,undefined);
  const html=forecastReportHtml(snapshot,'ember',2027);
  assert.match(html,/Начало года \(прогноз\)/);
  assert.match(html,/К началу года по плану: 68\s000/);
  assert.doesNotMatch(html,/999\s999/);
  assert.doesNotMatch(html,/Оплаты по факту/);
  assert.match(html,/Нет плана/);

  const current={year:2027,month:1,half:2},future=emptyForecast(current,goals,[],22);
  future[0].income[0].amount=10000;future[0].contributions[0].amount=4000;
  const ongoing={active:future,result:forecast(future,goals),calendar:{after:current,history:[
    {start:'2027-01-10',incomePlan:10000,contributionPlan:5000}, // published, no records
    {start:'2027-01-25',incomeActual:0,contributionActual:0,paymentActual:0},
  ]}};
  const m2=forecastReportModel(ongoing,2027);
  assert.equal(m2.history.length,1);assert.equal(m2.actualContributed,0);
  const h2=forecastReportHtml(ongoing,'ember',2027);
  assert.match(h2,/Сейчас \(факт\)/);
  assert.match(h2,/Нет факта/);
  assert.match(h2,/Факт на сегодня/);
  assert.match(h2,/Прогноз: Взносы 4\s000/);
});
