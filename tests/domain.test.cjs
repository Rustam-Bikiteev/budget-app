const { test } = require('node:test');
const assert = require('node:assert/strict');
const domain = require('../shared/domain.mjs');

test('explicit reserve survives rename and ordinary payment names never change its type', () => {
  const reserve = domain.normalizeEntry({ type: 'mandatory', name: 'Непредвиденные', planned: 100, actual: 20 });
  assert.equal(domain.isReserve({ ...reserve, name: 'Подушка' }), true);
  assert.equal(domain.isReserve(domain.normalizeEntry({ ...reserve, is_reserve: false })), false);
  assert.equal(domain.isReserve({ type: 'mandatory', name: 'Непредвиденные' }), false);
});

test('local and cloud summaries intentionally use different reserve/allocation rules', () => {
  const input = { income: 1000, saved: 100, entries: [
    { type: 'mandatory', name: 'Резерв', is_reserve: true, planned: 200, actual: 50 },
    { type: 'planned', planned: 100, actual: 130 },
  ] };
  assert.deepEqual(domain.localSummary(input), { mandatory: 200, spent: 130, allowed: 700, remain: 570 });
  assert.deepEqual(domain.cloudSummary(input), { mand: 150, mandPaid: 0, mandActual: 0, available:1000,mandatoryUsed:150,reserved:100, life: 750, allocated: 130, spent: 130, free: 620, remaining: 770 });
});

test('periods keep local/current-month and cloud/previous-sprint boundary rules', () => {
  assert.deepEqual(domain.initialPeriod(new Date(2027, 0, 9), 'local'), { year: 2027, month: 1, half: 2 });
  assert.deepEqual(domain.initialPeriod(new Date(2027, 0, 9), 'cloud'), { year: 2026, month: 12, half: 2 });
  assert.deepEqual(domain.shiftPeriod({ year: 2027, month: 1, half: 1 }, -1), { year: 2026, month: 12, half: 2 });
  assert.deepEqual(domain.shiftPeriod({ year: 2026, month: 12, half: 2 }, 1), { year: 2027, month: 1, half: 1 });
  assert.equal(domain.periodDaysLeft({ year: 2026, month: 11, half: 1 }, new Date(2026, 10, 24)), 1);
  assert.equal(domain.periodDaysLeft({ year: 2026, month: 11, half: 1 }, new Date(2026, 10, 25)), null);
});

test('savings through a sprint include earlier years and exclude later sprints', () => {
  const period = { year: 2027, month: 1, half: 1 };
  const months = [
    { ...period, half: 2, saved: 90, income: 900 },
    { ...period, saved: 25, income: 200 },
    { year: 2026, month: 12, half: 2, saved: 10, income: 100 },
  ];
  assert.equal(domain.savingsThroughPeriod(months, period), 35);
  assert.equal(domain.savingsThroughPeriod(months, { ...period, year: 2025 }), 0);
  months[1].savings_opening_balance = -20;
  assert.equal(domain.savingsThroughPeriod(months, period), 5);
  assert.equal(domain.savingsThroughPeriod(months, { ...period, half: 2 }), 95);
});

test('category order uses supplied family categories, including unknown categories', () => {
  const rows = [{ category: 'unknown' }, { category: 'b' }, { category: 'a' }];
  assert.deepEqual(domain.sortCategories(rows, [{ id: 'a' }, { id: 'b' }]).map(row => row.category), ['a','b','unknown']);
  assert.equal(rows[0].category, 'unknown');
});

test('mandatory overruns reduce free money without rewriting the payment plan', () => {
  const entries = [
    { type: 'mandatory', planned: 100, actual: 130 },
    { type: 'mandatory', planned: 70, actual: 20 },
    { type: 'mandatory', planned: 50, actual: 30, is_reserve: true },
    { type: 'planned', planned: 200, actual: 150 },
  ];
  const summary = domain.cloudSummary({ income: 1000, saved: 100, entries,
    savingsDetail: { funding: 50, toSetAside: 40 } });
  assert.equal(summary.mand, 190);
  assert.equal(summary.mandActual, 150);
  assert.equal(summary.remaining, 650);
  assert.equal(summary.free, 490);
  assert.equal(summary.available-summary.mandatoryUsed-summary.allocated-summary.reserved,summary.free);
  assert.equal(summary.remaining - summary.free, 50 + 20 + 50 + 40);
  assert.equal(domain.cloudSummary({ income: 1000, saved: 0, entries: [entries[0]] }).free, 870);
});

test('sprint savings use projected targets, legacy reserve or no pots without carrying over funding', () => {
  const funding = { pots:[{id:1}], funding:12.34 };
  assert.deepEqual(domain.sprintSavings({ funding, projection:{potTargets:[{id:1, amount:100}]},
    contributions:{contributions:[{pot_id:1, amount:35.21}]} }), {funding:12.34, toSetAside:64.79});
  assert.deepEqual(domain.sprintSavings({ funding, reserve:{amount:50}, contributions:{actual:75} }),
    {funding:12.34, toSetAside:0});
  assert.equal(domain.sprintSavings({ funding:{pots:[], funding:12.34} }), undefined);
});

test('cloud calendar uses Kaliningrad even when the device is elsewhere',()=>{
  const current=stamp=>domain.initialPeriod(domain.businessDate(new Date(stamp)),'cloud');
  assert.deepEqual(current('2027-01-09T21:59:59Z'),{year:2026,month:12,half:2});
  assert.deepEqual(current('2027-01-09T22:00:00Z'),{year:2027,month:1,half:1});
  assert.deepEqual(current('2027-01-24T22:00:00Z'),{year:2027,month:1,half:2});
});
test('cent amounts do not leak binary floating point into budget totals',()=>{
  const summary=domain.cloudSummary({income:1,saved:.1,entries:[
    {type:'mandatory',planned:.1,actual:.2},{type:'planned',planned:.2,actual:.1},
    {type:'planned',planned:.1,actual:.2}
  ]});
  assert.equal(summary.free,.3);assert.equal(summary.remaining,.4);
});
