const { runtimeSource } = require('./runtime-source.cjs');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

function setup(income = 1000) {
  const fields = {};
  const field = id => fields[id] ||= {
    textContent: '', innerHTML: '', style: {}, classList: { toggle() {} },
    setAttribute(name, value) { this[name] = value; },
  };
  const context = vm.createContext({ document: { addEventListener() {}, getElementById: field } });
  for (const path of ['shared/core.js', 'app.js']) {
    vm.runInContext(runtimeSource(path), context);
  }
  const run = code => vm.runInContext(code, context);
  run(`
    state.income = ${income}; state.saved = 200;
    state.entries = [
      {type:'mandatory',name:'Ипотека',planned:300,actual:300},
      {type:'mandatory',name:'Непредвиденные',is_reserve:true,planned:100,actual:20},
      {type:'planned',name:'Продукты',planned:150,actual:50},
      {type:'planned',name:'Транспорт',planned:50,actual:70},
    ];
    const charts = {};
    const nativeChart = renderBudgetChart;
    renderBudgetChart = (ring, legend, parts, label) => {
      charts[ring] = parts;
      nativeChart(ring, legend, parts, label);
    };
    renderSummary();
  `);
  return { fields, run, parts: id => JSON.parse(run(`JSON.stringify(charts['${id}'])`)) };
}

test('budget sectors reconcile to income without including income as a sector', () => {
  const app = setup();
  const parts = app.parts('h-ring');
  assert.deepEqual(parts.map(p => [p.label, p.value]), [
    ['Оплаченные платежи', 300], ['Потрачено', 120], ['Отложено', 200], ['Остаток по факту', 380],
  ]);
  assert.equal(parts.reduce((sum, p) => sum + p.value, 0), 1000);
  assert.match(app.fields['h-income'].textContent, /1\s*000/);
});

test('spending sectors count overspending once and retain unspent allocations', () => {
  const app = setup();
  assert.deepEqual(app.parts('h-spending-ring').map(p => [p.label, p.value]), [
    ['Потрачено', 120], ['Остаток выделенных средств', 100],
  ]);
  assert.match(app.fields['h-left'].textContent, /100/);
  assert.match(app.fields['h-spending-explanation'].textContent, /200.*120.*80.*20/);
});

test('only the budget infographic shows percentages of income', () => {
  const app = setup();
  const shares = () => [...app.fields['h-legend'].innerHTML.matchAll(/class="chart-share">([^<]+)/g)].map(match => match[1]);
  assert.deepEqual(shares(), ['30%', '12%', '20%', '38%']);
  assert.match(app.fields['h-ring']['aria-label'], /Оплаченные платежи:.*30%/);
  assert.doesNotMatch(app.fields['h-spending-legend'].innerHTML, /%/);
  assert.doesNotMatch(app.fields['h-spending-ring']['aria-label'], /%/);

  app.run('state.income = 500; renderSummary()');
  assert.deepEqual(shares(), ['60%', '24%', '40%', '-24%']);
  app.run('state.income = state.saved = 0; state.entries = []; renderSummary()');
  assert.deepEqual(shares(), ['0%', '0%', '0%', '0%']);
});

test('deficit remains explicit and empty charts have no invalid gradient', () => {
  const app = setup(500);
  assert.deepEqual(app.parts('h-ring').at(-1).value, -120);
  assert.equal(app.parts('h-ring').reduce((sum, p) => sum + p.value, 0), 500);
  assert.match(app.fields['h-ring']['aria-label'], /Дефицит/);
  app.run('state.entries = []; state.income = state.saved = 0; renderSummary()');
  for (const id of ['h-ring', 'h-spending-ring']) {
    assert.equal(app.fields[id].style.background, 'var(--border)');
  }
});

test('demo separates original plan, allocation with overspend and both remainders', () => {
  const app = setup(165000);
  app.run(`
    state.saved = 34500;
    state.entries = [
      {type:'mandatory',name:'Ипотека',planned:28500,actual:28500},
      {type:'mandatory',name:'Коммунальные услуги',planned:4500,actual:0},
      {type:'mandatory',name:'Подписки',planned:1800,actual:1800},
      {type:'mandatory',name:'Непредвиденные',is_reserve:true,planned:8000,actual:0},
      {type:'planned',planned:18000,actual:12450},
      {type:'planned',planned:6000,actual:2400},
      {type:'planned',planned:12000,actual:4200},
      {type:'planned',planned:3500,actual:4100},
      {type:'planned',planned:7000,actual:0},
    ];
    renderSummary();
  `);
  const totals = JSON.parse(app.run('JSON.stringify(plannedTotals())'));
  const summary = JSON.parse(app.run('JSON.stringify(calc())'));
  assert.equal(totals.totPlan, 46500);
  assert.equal(summary.allocated, 47100);
  assert.equal(summary.allocated - summary.spent, 23950);
  assert.equal(totals.totRem, 23350);
  assert.equal(summary.allocated - totals.totPlan, 600);
});

test('ordinary payment overrun reduces the free amount and the cash balance together', () => {
  const app = setup();
  const before = JSON.parse(app.run('JSON.stringify(calc())'));
  app.run('state.entries[0].actual += 30; renderSummary()');
  const after = JSON.parse(app.run('JSON.stringify(calc())'));
  assert.equal(after.free, before.free - 30);
  assert.equal(after.remaining, before.remaining - 30);
  assert.equal(after.mand, before.mand);
});
