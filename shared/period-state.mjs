import * as finance from './domain.mjs';

const initial = finance.initialPeriod(new Date());
export const state = {
  ...initial,
  monthId: null,
  income: 0,
  saved: 0,
  entries: [],
  allMonths: [],
  catFilter: 'all',
  prevMonthId: null,
  backlog: [],
};

export let contextToken = 0;
let loadToken = 0;

export function resetPeriodState() {
  contextToken++;
  loadToken++;
  Object.assign(state, { monthId: null, income: 0, saved: 0, entries: [], allMonths: [], backlog: [], catFilter: 'all', prevMonthId: null });
  delete state.savingsDetail; delete state.sprintLinks;
}

export function beginPeriodLoad() {
  const token = ++loadToken;
  return () => token === loadToken;
}

export function findPrev(year, month, half) {
  const prev = finance.shiftPeriod({ year, month, half }, -1);
  return state.allMonths.find(row => row.year === prev.year && row.month === prev.month && row.half === prev.half) || null;
}

export function applyPeriodData(data) {
  state.income = data.month.income;
  state.saved = data.month.saved;
  state.entries = data.entries;
  const detail = data.savingsDetail || finance.sprintSavings(state.sprintLinks);
  if (detail) state.savingsDetail = detail;
  else delete state.savingsDetail;
}
