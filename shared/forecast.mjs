import { roundedMoney as money, periodRange, shiftPeriod } from './domain.mjs';

const total = rows => money(rows.reduce((sum,row) => sum + row.amount,0));
const iso = date => [date.getFullYear(),date.getMonth()+1,date.getDate()].map(x=>String(x).padStart(2,'0')).join('-');
const problem = (message,status=400) => Object.assign(new Error(message),{status});

// Include the rest of the calendar year. In December also allow planning next year.
export const annualHorizon=({month,half})=>24-(month-1)*2-half+(month===12?24:0);
// Shared transport contract: identical server and browser read validation.
const forecastObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const forecastMoney = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const forecastUnavailable = () => new Error('invalid_forecast_payload');
export function parseForecastInputs(data,{requireBaseline=false}={}) {
  if (data?.error === 'pots_not_initialized')
    throw Object.assign(new Error(),{status:409,code:'pots_not_initialized'});
  const {after,goals,baseline,legacyPlans=[],horizonCount,history=[],paymentActuals}=data??{};
  if (!forecastObject(after) || !Number.isInteger(after.year) || after.year<1900 || after.year>9998 ||
      !Number.isInteger(after.month) || after.month<1 || after.month>12 || ![1,2].includes(after.half) ||
      !Array.isArray(legacyPlans)||legacyPlans.length>(horizonCount??6)||
      legacyPlans.some(x=>!x||typeof x.start!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(x.start)||!forecastMoney(x.amount)) ||
      (horizonCount!==undefined&&(horizonCount!==annualHorizon(after)||!Array.isArray(history))) ||
      !Array.isArray(goals) || (requireBaseline&&(typeof baseline!=='string'||!baseline||baseline.length>4096)))
    throw forecastUnavailable();
  const seen=new Set();
  const clean=goals.map(goal=>{
    if (!forecastObject(goal) || !Number.isSafeInteger(goal.id) || goal.id<1 || seen.has(goal.id) ||
        typeof goal.title!=='string' || !forecastMoney(goal.balance) || !forecastMoney(goal.target) ||
        !(goal.goal_mode===undefined||['balance','payments'].includes(goal.goal_mode)) ||
        !(goal.due==null || typeof goal.due==='string' && /^(?:\d{4}-\d{2}-\d{2})?$/.test(goal.due)))
      throw forecastUnavailable();
    seen.add(goal.id);
    return {id:goal.id,title:goal.title,balance:goal.balance,target:goal.target,due:goal.due??'',...(goal.goal_mode==='payments'&&{goal_mode:'payments'})};
  });
  if(paymentActuals!==undefined){
    const paidIds=new Set();
    if(!Array.isArray(paymentActuals))throw forecastUnavailable();
    for(const p of paymentActuals){
      if(!forecastObject(p)||!seen.has(p.id)||paidIds.has(p.id)||!forecastMoney(p.amount))throw forecastUnavailable();
      paidIds.add(p.id);
    }
  }
  return {after:{year:after.year,month:after.month,half:after.half},goals:clean,baseline,legacyPlans,horizonCount,history,
    ...(paymentActuals!==undefined&&{paymentActuals:paymentActuals.map(({id,amount})=>({id,amount}))})};
}
export function parseForecastRecord(value) {
  if (!forecastObject(value)||!Number.isSafeInteger(value.revision)||value.revision<0||
      ![value.active,value.draft].every(plan=>plan===null||Array.isArray(plan)&&plan.length>=1&&plan.length<=25))
    throw forecastUnavailable();
  return {revision:value.revision,active:value.active,draft:value.draft,...(value.rolling&&{rolling:value.rolling})};
}
export function forecastSnapshot(inputs,rawRecord) {
  const {after,goals,legacyPlans,horizonCount,history,paymentActuals}=parseForecastInputs(inputs);
  const record=parseForecastRecord(rawRecord);
  const skeleton=emptyForecast(after,goals,legacyPlans,horizonCount??6);
  const view=rollingForecast(skeleton,record,goals,legacyPlans,{annual:!!horizonCount}),last=record.draft??record.active;
  return {revision:record.revision,...view,goals,rolling:record.rolling??null,
    result:forecast(view.draft??view.active,goals),
    ...(paymentActuals!==undefined&&{paymentActuals}),
    ...(horizonCount?{calendar:{after,history,...(inputs.historyYear && {historyYear:inputs.historyYear,years:inputs.historyYears})},annualSources:annualSources(skeleton,record,goals)}:{}),
    windowChanged:!!(last&&last[0]?.start!==skeleton[0].start)};
}

export function emptyForecast(after, pots, legacyPlans=[], count=6) {
  const legacy=new Map(legacyPlans.map(x=>[x.start,x.amount]));
  let period=after;
  return Array.from({length:count},()=>{
    period=shiftPeriod(period,1);
    const span=periodRange(period.year,period.month,period.half);
    const start=iso(span.start), end=iso(span.end);
    const empty={amount:0,date:start};
    return {...period,start,end,income:[{...empty},{...empty}],mandatory:{...empty},living:{...empty},
      transferDate:start,contributions:pots.map(({id})=>({id,amount:id===1?(legacy.get(start)??0):0})),payment:null};
  });
}

export const paymentsFor=s=>Array.isArray(s.payments)?s.payments:(s.payment?[s.payment]:[]);

// Dates are cash-flow dates. Receipts precede committed costs, contributions
// and envelope payments on the same day. Do not silently fund a missed transfer.
export function forecast(plan, pots) {
  const values = new Map(pots.map(p=>[p.id,p.balance]));
  // A missed payment still reserves money in the assessment. The ordinary
  // projected ledger keeps its existing successful-payment semantics.
  const commitments = new Map(values);
  const start = plan[0]?.start, end = plan.at(-1)?.end;
  const deadlines = new Map(pots.filter(p=>p.due).map(p=>[p.id,{
    due:p.due>=start && p.due<=end ? p.due : null,
    target:p.target, balance:p.balance, committed:p.balance, targetBy:null
  }]));
  function observe(id,date) {
    const goal=deadlines.get(id);
    if(!goal || (goal.due && date>goal.due))return;
    goal.balance=values.get(id);
    goal.committed=commitments.get(id);
    if(goal.targetBy===null && goal.target>0 && goal.balance>=goal.target)goal.targetBy=date;
  }
  let first=true;
  let cash=0;
  const rows = plan.map(s => {
    const events=[
      ...s.income.map(row=>({...row,kind:'income'})),
      {...s.mandatory,kind:'expense'},{...s.living,kind:'expense'},
      ...s.contributions.map(row=>({...row,date:s.transferDate,kind:'contribution'})),
      ...paymentsFor(s).map(row=>({...row,kind:'payment'})),
    ].filter(e=>e.amount>0);
    const order=['income','expense','contribution','payment'];
    events.sort((a,b)=>a.date.localeCompare(b.date)||order.indexOf(a.kind)-order.indexOf(b.kind));
    const opening=cash, warnings=[], paymentResults=[];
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
          commitments.set(e.id,money(commitments.get(e.id)+e.amount));
        }
      }
      if(e.kind==='payment') {
        const covered=values.get(e.id)>=e.amount;
        if(!covered)warnings.push({kind:e.kind,date:e.date,amount:money(e.amount-values.get(e.id)),requested:e.amount,id:e.id});
        else {values.set(e.id,money(values.get(e.id)-e.amount));paid=money(paid+e.amount);}
        const available=Math.max(0,commitments.get(e.id));
        commitments.set(e.id,money(commitments.get(e.id)-e.amount));
        const deficit=Math.max(0,-commitments.get(e.id));
        paymentResults.push({id:e.id,date:e.date,amount:e.amount,paid:covered?e.amount:0,available,deficit});
      }
      minCash = Math.min(minCash,cash);
      // Even an unrelated first event observes already-funded goals, after that event.
      if(first){
        for(const id of deadlines.keys())observe(id,e.date);
        first=false;
      }else if(e.kind==='payment'||e.kind==='contribution')observe(e.id,e.date);
    }
    return {start:s.start,end:s.end,opening,closing:cash,minCash,balances:Object.fromEntries(values),
      income:total(s.income),expenses:total([s.mandatory,s.living]),planned:total(s.contributions),contributed,paid,paymentResults,warnings};
  });
  return {start,end,rows,goals:pots.map(p=>{
    const goal=deadlines.get(p.id);
    return {...p,endBalance:values.get(p.id),atDeadline:goal?.due?goal.balance:null,
      committedBalance:commitments.get(p.id),committedAtDeadline:goal?.due?goal.committed:null,
      targetBy:goal?.targetBy??null};
  })};
}

export function normalizeForecast(next, active, pots) {
  if(!Array.isArray(next)||next.length!==active.length) throw problem('Сохраните все будущие спринты одним черновиком.');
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
    const normalizePayment=p=>{
      if(!p||!ids.has(p.id))throw problem('Выберите кубышку для оплаты.');
      const item={...row(p),id:p.id};
      if(item.amount<=0)throw problem('Укажите положительную сумму оплаты.');
      return item;
    };
    let payment=null, payments;
    if(Object.hasOwn(s,'payments')){
      if(!Array.isArray(s.payments)||s.payments.length>50||s.payment!=null)
        throw problem('Проверьте список оплат.');
      payments=s.payments.map(normalizePayment);
    }else if(s.payment&&amount(s.payment.amount)>0)payment=normalizePayment(s.payment);
    const normalized={...base,income:s.income.map(row),mandatory:row(s.mandatory),living:row(s.living),
      transferDate:date(s.transferDate),contributions,payment};
    delete normalized.payments;
    if(payments)normalized.payments=payments;
    return normalized;
  });
}

// A template deliberately has no payment and no calendar dates. The same
// half-month pattern can cross February or a year boundary without copying
// one-off expenses, stale dates, or bank facts.
export function normalizeSprintTemplate(value,goals) {
  if(value===null)return null;
  const bad=()=>{throw problem('Проверьте суммы и кубышки шаблона.');};
  const shape=(obj,keys)=>obj&&typeof obj==='object'&&!Array.isArray(obj)&&
    Object.keys(obj).length===keys.length&&keys.every(k=>Object.hasOwn(obj,k));
  const amount=x=>{
    if(!Number.isFinite(x)||x<0||x>100000000||money(x)!==x)bad();
    return x;
  };
  if(!shape(value,['income','mandatory','living','contributions'])||
    !Array.isArray(value.income)||value.income.length!==2||!Array.isArray(value.contributions)||
    value.contributions.length>100)bad();
  const ids=new Set(goals.map(g=>g.id)), seen=new Set();
  const contributions=value.contributions.map(row=>{
    if(!shape(row,['id','amount'])||!ids.has(row.id)||seen.has(row.id))bad();
    seen.add(row.id);
    return {id:row.id,amount:amount(row.amount)};
  }).filter(row=>row.amount);
  return {income:value.income.map(amount),mandatory:amount(value.mandatory),
    living:amount(value.living),contributions};
}

function applyPattern(row,pattern,ids){
  const transferDate=row.half===2?row.end:row.start;
  return {...row,income:[{amount:pattern.income[0],date:row.start},{amount:pattern.income[1],date:transferDate}],
    mandatory:{amount:pattern.mandatory,date:row.start},living:{amount:pattern.living,date:row.start},
    transferDate,contributions:pattern.contributions.filter(c=>ids.has(c.id)),payment:null};
}

// Explicit annual fill never overwrites a row carrying any financial plan.
export const emptyAnnualRow = row => ![...row.income,row.mandatory,row.living,...row.contributions,...paymentsFor(row)].some(x=>x.amount>0);
export const annualEmptyRows = (plan,year) => plan.filter(row=>row.year===year&&emptyAnnualRow(row));

export function annualSources(skeleton,record,goals){
  const previous=new Map((record.active??[]).map(row=>[row.start,row]));
  for(const row of record.draft??[])previous.set(row.start,row);
  const candidates=[...previous.values()].filter(row=>!emptyAnnualRow(row)).sort((a,b)=>a.start.localeCompare(b.start));
  const result={};
  for(const year of new Set(skeleton.map(row=>row.year))){
    result[year]={};
    for(const half of [1,2]){
      const source=candidates.filter(row=>row.year===year-1&&row.half===half).at(-1);
      if(!source)continue;
      result[year][half]={start:source.start,income:source.income.map(r=>r.amount),
        mandatory:source.mandatory.amount,living:source.living.amount,
        contributions:source.contributions.filter(c=>c.amount>0&&goals.some(g=>g.id===c.id&&(g.goal_mode==='payments'||(!g.target||g.balance<g.target)&&(!g.due||g.due>=year+'-01-01'))))};
    }
  }
  return result;
}

export function fillAnnualPlan(plan,year,patterns,goals){
  const ids=new Set(goals.map(g=>g.id));
  const validated=Object.fromEntries([1,2].map(half=>[half,normalizeSprintTemplate(patterns[half],goals)]));
  return plan.map(row=>row.year===year&&emptyAnnualRow(row)&&validated[row.half]
    ?applyPattern(row,validated[row.half],ids):row);
}

export function rollingForecast(skeleton,record,goals,legacyPlans=[],{annual=false}={}) {
  const prior=new Map((record.active??[]).map(row=>[row.start,row]));
  const working=new Map((record.draft??[]).map(row=>[row.start,row]));
  const reserved=new Set(legacyPlans.filter(row=>row.amount>0).map(row=>row.start));
  const ids=new Set(goals.map(g=>g.id)), autoStarts=[];
  const active=skeleton.map(row=>prior.get(row.start)??row);
  const projection=skeleton.map((row,i)=>{
    const existing=working.get(row.start)??prior.get(row.start);
    if(existing)return existing;
    const template=record.rolling?.halves?.[row.half];
    if(annual||!template||reserved.has(row.start))return active[i];
    autoStarts.push(row.start);
    return applyPattern(row,template,ids);
  });
  const shifted=!!record.draft&&(record.draft.length!==skeleton.length||record.draft.some((row,i)=>row.start!==skeleton[i]?.start));
  const draft=record.draft||autoStarts.length?projection:null;
  return {active,draft,autoStarts,hasSavedDraft:!!record.draft,needsSave:shifted||autoStarts.length>0};
}

// The annual view starts in 2027; earlier dates remain in the forecast
// calculation and ordinary Budget history, never reconstructed as fact.
export const firstAnnualYear=2027;
export function calendarYears(snapshot){
  const plan=snapshot.draft??snapshot.active;
  const years=new Set([...plan,...(snapshot.calendar?.history??[])].map(r=>Number(r.start.slice(0,4))).filter(y=>y>=firstAnnualYear));
  for(const year of snapshot.calendar?.years??[])years.add(year);
  years.add(Math.max(firstAnnualYear,snapshot.calendar?.after.year??firstAnnualYear));
  return [...years].sort((a,b)=>a-b);
}
export function annualRows(snapshot,year){
  const plan=snapshot.draft??snapshot.active, index=new Map(plan.map((s,i)=>[s.start,i]));
  const history=new Map((snapshot.calendar?.history??[]).map(r=>[r.start,r]));
  const after=snapshot.calendar?.after;
  const current=after?iso(periodRange(after.year,after.month,after.half).start):'';
  return Array.from({length:24},(_,i)=>{
    const month=Math.floor(i/2)+1, half=i%2+1, span=periodRange(year,month,half);
    const start=iso(span.start),end=iso(span.end),future=start>current,forecastIndex=future?index.get(start):undefined;
    return {start,end,month,half,forecastIndex,history:future?undefined:history.get(start),
      status:start===current?'current':start<current?'past':forecastIndex!==undefined?'future':'unplanned'};
  });
}

// Simulate one payment at a time, never editing a saved plan or moving existing funds.
export function paymentProposal(plan, pots, warning) {
  const none = {changes:[], uncovered:warning.amount};
  if (warning.kind !== 'payment') return none;
  const original = forecast(plan,pots);
  const draft = structuredClone(plan);
  const changes = [];
  let left = warning.amount;
  function safe(result) {
    return result.rows.every((row,i) => {
      const prior = original.rows[i];
      if (row.minCash < Math.min(0,prior.minCash)) return false;
      if (row.paymentResults.some((p,j) => p.paid < prior.paymentResults[j].paid)) return false;
      const old = [...prior.warnings];
      return row.warnings.every(w => {
        const j = old.findIndex(o => o.kind===w.kind && o.id===w.id && o.date===w.date &&
          o.requested===w.requested && o.amount>=w.amount);
        if (j<0) return false;
        old.splice(j,1);
        return true;
      });
    }) && result.goals.every((g,i) => g.atDeadline == null ||
      g.atDeadline >= Math.min(g.target,original.goals[i].atDeadline));
  }
  for (let i=draft.length-1; i>=0 && left>0; i--) {
    const sprint=draft[i], row=original.rows[i];
    if (sprint.end >= warning.date || sprint.transferDate >= warning.date) continue;
    const free=money(row.income-row.expenses-row.planned);
    let item=sprint.contributions.find(c=>c.id===warning.id);
    if (free<=0 || row.contributed!==row.planned) continue;
    if (!item) {
      item={id:warning.id,amount:0};
      sprint.contributions.push(item);
    }
    const base=item.amount;
    // Capacity at transfer time can be lower than the closing free balance.
    let lo=0, hi=Math.round(Math.min(left,free,1e8-base)*100);
    while (lo<hi) {
      const mid=Math.ceil((lo+hi)/2);
      item.amount=money(base+mid/100);
      if (safe(forecast(draft,pots))) lo=mid;
      else hi=mid-1;
    }
    item.amount=money(base+lo/100);
    if (lo>0) {
      changes.push({start:sprint.start,end:sprint.end,date:sprint.transferDate,amount:lo/100});
      left=money(left-lo/100);
    }
  }
  const checked=forecast(draft,pots);
  if (!safe(checked)) return none;
  const missing=checked.rows.flatMap(r=>r.warnings).find(w=>w.kind==='payment' &&
    w.id===warning.id && w.date===warning.date && w.requested===warning.requested);
  if ((missing?.amount??0)!==left) return none;
  return {changes:changes.reverse(), uncovered:left};
}
