const cents = value => {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > 1e9) throw new Error('Введите корректную сумму.');
  return Math.round(number * 100);
};
const rubles = cents => cents / 100;

export function createPots(seed) {
  const goals = seed.map((goal, i) => ({ id: i + 1, title: goal.title, target: cents(goal.target ?? 0),
    due: goal.due ?? '', goal_mode:goal.goal_mode??'balance', opening: cents(goal.balance ?? 0), adjustments: [] }));
  const periods = new Map(), payments = new Map();
  const lines = id => periods.get(id) ?? new Map();
  const line = (period, id) => lines(period).get(id) ?? { plan: 0, actual: 0 };
  const pot = id => {
    const goal = goals.find(g => g.id === id);
    if (!goal) throw new Error('Выберите кубышку.');
    return goal;
  };
  const outflows = () => [...payments.values()].flat();
  function balance(goal) {
    return goal.opening + goal.adjustments.reduce((s, row) => s + row.amount, 0)
      + [...periods.values()].reduce((s, rows) => s + (rows.get(goal.id)?.actual ?? 0), 0)
      - outflows().filter(row => row.goal === goal.id).reduce((s, row) => s + row.amount, 0);
  }
  function allocations(period) {
    return goals.map(goal => ({ id: goal.id, title: goal.title, plan: rubles(line(period, goal.id).plan),
      actual: rubles(line(period, goal.id).actual) }));
  }
  function setAllocations(period, rows) {
    const updated = new Map(lines(period));
    for (const row of rows) {
      pot(row.id);
      updated.set(row.id, { plan: cents(row.plan), actual: cents(row.actual) });
    }
    for (const goal of goals) {
      if (balance(goal) - line(period, goal.id).actual + (updated.get(goal.id)?.actual ?? 0) < 0)
        throw new Error('Этот взнос уже частично потрачен. Сначала исправьте оплату из кубышки.');
    }
    periods.set(period, updated);
  }
  function debit({ goal: id, period, entry, amount, title }) {
    const goal = pot(id), value = cents(amount);
    if (!value) throw new Error('Введите сумму больше нуля.');
    if (value > balance(goal)) throw new Error('В этой кубышке недостаточно денег.');
    payments.set(entry, [...(payments.get(entry) ?? []), { goal: id, period, amount: value, title }]);
  }
  function adjustExpense(entry, newActual) {
    let overflow = (payments.get(entry) ?? []).reduce((s,row) => s + row.amount, 0) - cents(newActual);
    if (overflow <= 0) return;
    if (Number(newActual) !== 0)
      throw new Error('Эта сумма меньше уже списанного из кубышки. Чтобы отменить оплату, удалите запись целиком.');
    payments.delete(entry);
  }
  return {
    list: () => goals.map(g => ({ id:g.id, title:g.title, target:rubles(g.target), due:g.due, balance:rubles(balance(g)),...(g.goal_mode==='payments'&&{goal_mode:'payments'}) })),
    saveGoal(id, values) {
      const goal = pot(id), title = values.title.trim().slice(0, 60), due = values.due || '';
      if (!title) throw new Error('Введите название кубышки.');
      if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) throw new Error('Укажите корректный срок.');
      const target = cents(values.target), corrected = cents(values.balance);
      const delta = corrected - balance(goal);
      const goal_mode=values.goal_mode??goal.goal_mode;
      if(!['balance','payments'].includes(goal_mode))throw new Error('Проверьте тип цели.');
      Object.assign(goal,{title,target,due,goal_mode});
      if (delta) goal.adjustments.push({ amount:delta, period:values.period });
    },
    addGoal(title,values={}) {
      if (!title.trim()) throw new Error('Введите название кубышки.');
      goals.push({id:goals.length+1,title:title.trim().slice(0,60),target:cents(values.target??0),due:values.due??'',goal_mode:values.goal_mode??'balance',opening:0,adjustments:[]});
    },
    allocations, setAllocations,
    copyPlan(from,to) {
      setAllocations(to, allocations(from).map(row => ({...row,actual:0})));
    },
    summary(period) {
      const rows = [...lines(period).values()];
      return { plan:rubles(rows.reduce((s,r)=>s+r.plan,0)), actual:rubles(rows.reduce((s,r)=>s+r.actual,0)),
        toSetAside:rubles(rows.reduce((s,r)=>s+Math.max(0,r.plan-r.actual),0)),
        funding:rubles(outflows().filter(r=>r.period===period).reduce((s,r)=>s+r.amount,0)) };
    },
    debit, adjustExpense, isFunded: id => payments.has(id),
    paymentActuals: () => goals.map(g=>({id:g.id,amount:rubles(outflows().filter(p=>p.goal===g.id).reduce((s,p)=>s+p.amount,0))})),
    history(id) {
      const g = pot(id);
      return [
        ...(g.opening ? [{title:'Начальный остаток',amount:rubles(g.opening)}] : []),
        ...[...periods].filter(([,rows])=>rows.get(id)?.actual).map(([period,rows])=>({period,title:'Взнос',amount:rubles(rows.get(id).actual)})),
        ...g.adjustments.map(row=>({period:row.period,title:'Сверка остатка',amount:rubles(row.amount)})),
        ...outflows().filter(row=>row.goal===id).map(row=>({period:row.period,title:row.title,amount:-rubles(row.amount)})),
      ];
    },
  };
}
