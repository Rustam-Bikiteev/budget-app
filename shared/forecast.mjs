import { periodRange, shiftPeriod } from './domain.mjs';

const money = value => Math.round(value * 100) / 100;
const total = rows => money(rows.reduce((sum,row) => sum + row.amount,0));
const iso = date => [date.getFullYear(),date.getMonth()+1,date.getDate()].map(x=>String(x).padStart(2,'0')).join('-');
const problem = (message,status=400) => Object.assign(new Error(message),{status});

export function emptyForecast(after, pots, legacyPlans=[]) {
  const legacy=new Map(legacyPlans.map(x=>[x.start,x.amount]));
  let period=after;
  return Array.from({length:6},()=>{
    period=shiftPeriod(period,1);
    const span=periodRange(period.year,period.month,period.half);
    const start=iso(span.start), end=iso(span.end);
    const empty={amount:0,date:start};
    return {...period,start,end,income:[{...empty},{...empty}],mandatory:{...empty},living:{...empty},
      transferDate:start,contributions:pots.map(({id})=>({id,amount:id===1?(legacy.get(start)??0):0})),payment:null};
  });
}

// Dates are cash-flow dates. Receipts precede committed costs, contributions
// and envelope payments on the same day. Do not silently fund a missed transfer.
export function forecast(plan, pots) {
  const values = new Map(pots.map(p=>[p.id,p.balance]));
  const timeline = [];
  let cash=0;
  const rows = plan.map(s => {
    const events=[
      ...s.income.map(row=>({...row,kind:'income'})),
      {...s.mandatory,kind:'expense'},{...s.living,kind:'expense'},
      ...s.contributions.map(row=>({...row,date:s.transferDate,kind:'contribution'})),
      ...(s.payment?[{...s.payment,kind:'payment'}]:[]),
    ].filter(e=>e.amount>0);
    const order=['income','expense','contribution','payment'];
    events.sort((a,b)=>a.date.localeCompare(b.date)||order.indexOf(a.kind)-order.indexOf(b.kind));
    const opening=cash, warnings=[];
    let contributed=0, paid=0, minCash=cash;
    for (const e of events) {
      if(e.kind==='income') cash=money(cash+e.amount);
      if(e.kind==='expense') {
        cash=money(cash-e.amount);
        if(cash<0) warnings.push({kind:'cash',date:e.date,amount:-cash});
      }
      if(e.kind==='contribution') {
        if(cash<e.amount) warnings.push({kind:e.kind,date:e.date,amount:money(e.amount-Math.max(0,cash)),requested:e.amount,id:e.id});
        else {
          cash=money(cash-e.amount);contributed=money(contributed+e.amount);
          values.set(e.id,money(values.get(e.id)+e.amount));
        }
      }
      if(e.kind==='payment') {
        if(values.get(e.id)<e.amount)
          warnings.push({kind:e.kind,date:e.date,amount:money(e.amount-values.get(e.id)),requested:e.amount,id:e.id});
        else {values.set(e.id,money(values.get(e.id)-e.amount));paid=money(paid+e.amount);}
      }
      minCash = Math.min(minCash,cash);
      timeline.push({date:e.date, balances:Object.fromEntries(values)});
    }
    return {start:s.start,end:s.end,opening,closing:cash,minCash,balances:Object.fromEntries(values),
      income:total(s.income),expenses:total([s.mandatory,s.living]),planned:total(s.contributions),contributed,paid,warnings};
  });
  const start = plan[0]?.start, end = plan.at(-1)?.end;
  return {start,end,rows,goals:pots.map(p=>{
    const inHorizon=!!(p.due && p.due>=start && p.due<=end);
    const atDeadline=inHorizon?timeline.filter(point=>point.date<=p.due).at(-1)?.balances[p.id]??p.balance:null;
    return {...p,endBalance:values.get(p.id),atDeadline,
      targetBy:p.due?timeline.find(point=>p.target>0&&(!inHorizon||point.date<=p.due)&&point.balances[p.id]>=p.target)?.date??null:null,
    };
  })};
}

export function normalizeForecast(next, active, pots) {
  if(!Array.isArray(next)||next.length!==active.length) throw problem('Сохраните все шесть спринтов одним черновиком.');
  const ids=new Set(pots.map(p=>p.id));
  const amount=value=>{
    if(typeof value!=='number' || !Number.isFinite(value) || value<0 || value>1e8 || money(value)!==value)
      throw problem('Проверьте суммы в прогнозе.');
    return value;
  };
  return next.map((s,i)=>{
    const base=active[i];
    const date=v=>{
      const parsed=new Date(v+'T12:00:00Z');
      if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v)||!Number.isFinite(parsed.getTime())||parsed.toISOString().slice(0,10)!==v||v<base.start||v>base.end)
        throw problem('Дата операции должна быть внутри спринта.');
      return v;
    };
    const row=r=>({amount:amount(r?.amount),date:date(r?.date)});
    if(s?.start!==base.start||!Array.isArray(s.income)||s.income.length!==2||!Array.isArray(s.contributions)||s.contributions.length>ids.size)
      throw problem('Некорректный спринт.');
    const seen=new Set(), contributions=s.contributions.map(c=>{
      if(!c||!ids.has(c.id)||seen.has(c.id)) throw problem('Выберите известную кубышку только один раз.');
      seen.add(c.id);return {id:c.id,amount:amount(c.amount)};
    });
    let payment=null;
    if(s.payment && amount(s.payment.amount)>0){
      if(!ids.has(s.payment.id)) throw problem('Выберите кубышку для оплаты.');
      payment={...row(s.payment),id:s.payment.id};
    }
    return {...base,income:s.income.map(row),mandatory:row(s.mandatory),living:row(s.living),
      transferDate:date(s.transferDate),contributions,payment};
  });
}
