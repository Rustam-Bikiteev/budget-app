// Pure calculations. Storage and UI pass values explicitly.
export const roundedMoney = value => Math.round(value * 100) / 100;
export const sumBy = (rows, fn) => rows.reduce((sum, row) => sum + Math.round(fn(row) * 100), 0) / 100;
export const used = row => Math.max(row.planned, row.actual);
export const reserveLeft = row => Math.max(0, roundedMoney(row.planned - row.actual));
export const isReserve = row => row.type === 'mandatory' && row.is_reserve === true;
export const isPaid = row => !isReserve(row) && row.planned > 0 && row.actual >= row.planned;

// Legacy names are interpreted once at the storage/backup boundary, never in UI.
export function normalizeEntry(row) {
  return { ...row, is_reserve: row.type === 'mandatory' &&
    (typeof row.is_reserve === 'boolean' ? row.is_reserve : /непредвид/i.test(row.name || '')) };
}

// Sprint dates are calendar dates in the household business timezone.
export function businessDate(now = new Date(), timeZone = 'Europe/Kaliningrad') {
  const values=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone,
    year:'numeric',month:'numeric',day:'numeric'}).formatToParts(now).map(({type,value})=>[type,Number(value)]));
  return new Date(values.year,values.month-1,values.day,12);
}

export function initialPeriod(now, mode = 'local') {
  let year = now.getFullYear(), month = now.getMonth() + 1;
  const day = now.getDate(), half = day >= 10 && day <= 24 ? 1 : 2;
  if (mode === 'cloud' && day < 10) { month--; if (!month) { month = 12; year--; } }
  return { year, month, half };
}

export function shiftPeriod({ year, month, half }, direction) {
  const index = year * 24 + (month - 1) * 2 + half - 1 + (direction > 0 ? 1 : -1);
  return { year: Math.floor(index / 24), month: Math.floor((index % 24) / 2) + 1, half: index % 2 + 1 };
}

export function periodRange(year, month, half) {
  return half === 1
    ? { start: new Date(year, month - 1, 10), end: new Date(year, month - 1, 24) }
    : { start: new Date(year, month - 1, 25), end: new Date(year, month, 9) };
}

export function periodDaysLeft(period, now) {
  const { start, end } = periodRange(period.year, period.month, period.half);
  const today = new Date(now); today.setHours(0, 0, 0, 0);
  return today < start || today > end ? null : Math.round((end - today) / 864e5) + 1;
}

export function plannedTotalsFor(entries, category = 'all', categories = null) {
  let filtered = entries.filter(row => row.type === 'planned' && (category === 'all' || row.category === category));
  if (categories) filtered = sortCategories(filtered, categories);
  const totPlan = sumBy(filtered, row => row.planned), totActual = sumBy(filtered, row => row.actual);
  return { filtered, totPlan, totActual, totRem: roundedMoney(totPlan - totActual) };
}

export function sortCategories(rows, categories) {
  const index = id => { const i = categories.findIndex(category => category.id === id); return i < 0 ? categories.length : i; };
  return [...rows].sort((a, b) => index(a.category) - index(b.category));
}

export function localSummary({ income, saved, entries }) {
  const mandatory = sumBy(entries.filter(row => row.type === 'mandatory'), row => row.planned);
  const spent = sumBy(entries.filter(row => row.type === 'planned'), row => row.actual);
  const allowed = roundedMoney(income - mandatory - saved);
  return { mandatory, spent, allowed, remain: roundedMoney(allowed - spent) };
}

export function remainingPotTargets(targets=[],contributions=[]) {
  const actual=new Map();
  for(const row of contributions) actual.set(String(row.pot_id),(actual.get(String(row.pot_id))??0)+Math.round(Number(row.amount)*100));
  return targets.reduce((sum,row)=>sum+Math.max(0,Math.round(Number(row.amount)*100)-(actual.get(String(row.id))??0)),0)/100;
}

export function sprintSavings(links) {
  if (!links?.funding?.pots?.length) return;
  const { funding, contributions, projection, reserve } = links;
  const toSetAside = contributions?.plan || projection
    ? remainingPotTargets(contributions?.plan ?? projection.potTargets, contributions?.contributions)
    : Math.max(0, Number(reserve?.amount ?? 0) - Number(contributions?.actual ?? 0));
  return { funding: funding.funding, toSetAside };
}

export const paymentPlan = row => isReserve(row) ? reserveLeft(row) : row.planned;

export function cloudSummary({ income, saved, entries, savingsDetail, carry_in, carry_out }) {
  const mandatory = entries.filter(row => row.type === 'mandatory'), planned = entries.filter(row => row.type === 'planned');
  const mand = sumBy(mandatory, paymentPlan);
  const mandPaid = sumBy(mandatory.filter(isPaid), row => row.planned);
  const mandActual = sumBy(mandatory.filter(row => !isReserve(row)), row => row.actual);
  const available = income + (savingsDetail?.funding ?? 0) + Number(carry_in ?? 0) - Number(carry_out ?? 0);
  // Keep the original payment plan visible, but reserve the full cost of overruns.
  const mandatoryUsed = sumBy(mandatory, row => isReserve(row) ? reserveLeft(row) : used(row));
  const reserved = roundedMoney(saved + (savingsDetail?.toSetAside ?? 0));
  const life = roundedMoney(available - mandatoryUsed - reserved);
  const allocated = sumBy(planned, used), spent = sumBy(planned, row => row.actual);
  return { mand, mandPaid, mandActual, available, mandatoryUsed, reserved, life, allocated, spent, free: roundedMoney(life - allocated),
    remaining: roundedMoney(available - saved - mandActual - spent) };
}

// A correction replaces the opening balance, preserving this sprint's contribution.
export function savingsCorrection(period, target) {
  return roundedMoney(target - period.saved);
}

export function savingsThroughPeriod(months, period) {
  const periodKey = ({ year, month, half }) => (year * 12 + month) * 2 + half;
  const end = periodKey(period);
  return months.filter(row => periodKey(row) <= end)
    .sort((a, b) => periodKey(a) - periodKey(b))
    .reduce((total, row) => (row.savings_opening_balance ?? total) + row.saved, 0);
}

export function budgetSummary(period, entries, savingsDetail = period.savingsDetail) {
  const totals = cloudSummary({ ...period, entries, savingsDetail });
  const ids = new Set(entries.filter(row => row.type === 'planned').map(row => row.category));
  const categories = [...ids].map(category => {
    const { totPlan, totActual, totRem } = plannedTotalsFor(entries, category);
    return { category, planned: roundedMoney(totPlan), actual: roundedMoney(totActual), remaining: roundedMoney(totRem) };
  });
  const unpaid = sumBy(entries.filter(row => row.type === 'mandatory' && !isReserve(row)), reserveLeft);
  return { totals: Object.fromEntries(Object.entries(totals).map(([k,v]) => [k, roundedMoney(v)])), categories, unpaid };
}
