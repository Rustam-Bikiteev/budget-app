import { businessDate, cloudSummary, periodRange, roundedMoney, sumBy, shiftPeriod } from './domain.mjs';

export function purchaseImpact(state, amount, id) {
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1e12) return null;
  const before = cloudSummary(state);
  const entries = [...state.entries];
  if (id == null) entries.push({ type:'planned', actual:amount, planned:0 });
  else {
    const index = entries.findIndex(e => e.type === 'planned' && e.id === id);
    if (index < 0) return null;
    entries[index] = {...entries[index], actual:roundedMoney(entries[index].actual + amount)};
  }
  const after = cloudSummary({...state, entries});
  return { before, after, covered:roundedMoney(amount - (before.free - after.free)) };
}

export function closedPeriods(months, today = businessDate()) {
  const midnight = new Date(today); midnight.setHours(0,0,0,0);
  return months.map(m => ({...m, ...periodRange(m.year,m.month,m.half)}))
    .filter(m => m.end < midnight).sort((a,b) => b.end - a.end).slice(0,4);
}

export function spendingReport(month, entries, savingsDetail) {
  const planned = entries.filter(e => e.type === 'planned');
  const groups = new Map();
  for (const row of planned) {
    const name=String(row.name??'').trim();
    const key=JSON.stringify([row.category,name.toLocaleLowerCase('ru-RU')]);
    if (!groups.has(key)) groups.set(key,{name,category:row.category,rows:[]});
    groups.get(key).rows.push(row);
  }
  const categories = [...groups].map(([id, {rows,name,category}]) => {
    const plan = sumBy(rows, e => e.planned), actual = sumBy(rows, e => e.actual);
    return {id, name, category, plan, actual, delta:roundedMoney(actual-plan)};
  }).sort((a,b) => Math.abs(b.delta)-Math.abs(a.delta) || b.actual-a.actual);
  const {spent, remaining, mandActual} = cloudSummary({...month, entries, savingsDetail});
  return {categories, plan:sumBy(planned,e=>e.planned), spent, remaining, mandActual};
}

// Only compare a recurring, explicitly budgeted category in consecutive samples.
export function recurringGap(reports) {
  if (reports.length < 3 || reports.some(r => r.partial || !r.period)) return;
  for (let i=1;i<reports.length;i++) {
    const expected=shiftPeriod(reports[i-1].period,-1), actual=reports[i].period;
    if (expected.year!==actual.year || expected.month!==actual.month || expected.half!==actual.half) return;
  }
  for (const {id,name,category} of reports[0].categories) {
    const rows = reports.map(r => r.categories.find(c => c.id === id));
    if (name && rows.every(c => c?.plan > 0 && c.delta > 0)) {
      return { id, name, category, gaps:rows.map(c => c.delta), amount:Math.min(...rows.map(c => c.delta)) };
    }
  }
}
