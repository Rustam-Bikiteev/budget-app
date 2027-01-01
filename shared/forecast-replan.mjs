import {emptyAnnualRow,forecast,normalizeForecast,paymentsFor} from './forecast.mjs';

// A bulk edit is a pure transformation of the existing future-plan snapshot.
// Work in integer kopecks, including proportional splits; do not copy facts.
const cents=n=>Math.round(n*100);
const rub=n=>n/100;
const fail=message=>{throw new Error(message);};
const amount=n=>{
  if(typeof n!=='number'||!Number.isFinite(n)||n<0||n>1e8||Math.abs(n-rub(cents(n)))>1e-8)fail('Проверьте суммы.');
  return cents(n);
};
const contribution=(row,id)=>row.contributions.find(c=>c.id===id)?.amount??0;
const keyOf=w=>[w.kind,w.id??'',w.date].join(':');
function warningDiff(before,after){
  // Several payments may share a date and pot. Compare amounts separately
  // (largest first), so an improved shortage never looks like a new one.
  const collect=result=>{
    const groups=new Map();
    for(const row of result.rows)for(const w of [...row.warnings.filter(w=>w.kind!=='payment'),
      ...row.paymentResults.filter(p=>p.deficit>0).map(p=>({kind:'payment',id:p.id,date:p.date,amount:p.deficit,requested:p.amount}))]){
      const key=keyOf(w);
      if(!groups.has(key))groups.set(key,[]);
      groups.get(key).push(w);
    }
    for(const list of groups.values())list.sort((a,b)=>b.amount-a.amount);
    return groups;
  };
  const old=collect(before);
  const changes=[];
  for(const [key,items] of collect(after))items.forEach((w,i)=>{
    const previous=old.get(key)?.[i]?.amount??0;
    if(cents(w.amount)>cents(previous))changes.push({...w,previous});
  });
  return changes;
}
function proportional(total,weights){
  // Include the unallocated share. Largest remainders conserve every kopeck.
  const all=[...weights,10000-weights.reduce((a,b)=>a+b,0)];
  const products=all.map(w=>total*w), parts=products.map(n=>Math.floor(n/10000));
  const order=products.map((n,i)=>[n%10000,i]).sort((a,b)=>b[0]-a[0]||a[1]-b[1]);
  const missing=total-parts.reduce((a,b)=>a+b,0);
  for(let i=0;i<missing;i++)parts[order[i][1]]++;
  return parts;
}
export function compareGoals(plan,proposed,goals,year){
  const first=plan[0].start,last=plan.at(-1).end,yearEnd=year+'-12-31';
  const limit=yearEnd<last?yearEnd:last;
  const hasPayments=new Set([...plan,...proposed].flatMap(s=>paymentsFor(s).map(p=>p.id)));
  const rows=goals.filter(g=>g.target>0||g.goal_mode==='payments'||hasPayments.has(g.id)).map(g=>{
    const mode=g.goal_mode==='payments'||!g.target?'payments':'balance';
    const past=mode==='balance'&&!!g.due&&g.due<first, late=mode==='balance'&&!!g.due&&g.due>last;
    const cutoff=mode==='payments'?limit:past?first:g.due&&!late?g.due:late?last:limit;
    return {goal:g,mode,cutoff,past,late,partial:mode==='balance'&&!g.due&&limit<yearEnd};
  });
  const cuts=new Map(rows.map(r=>[r.goal.id,r.cutoff]));
  const projected=goals.map(g=>({...g,due:cuts.get(g.id)??g.due}));
  const beforeResult=forecast(plan,projected),afterResult=plan===proposed?beforeResult:forecast(proposed,projected);
  function index(result){
    const byId=new Map(result.goals.map(g=>[g.id,{goal:g,payments:[]} ]));
    for(const row of result.rows)for(const p of row.paymentResults)byId.get(p.id).payments.push(p);
    return byId;
  }
  const old=index(beforeResult),next=index(afterResult);
  const assessment=rows.map(({goal,mode,cutoff,past,late,partial})=>{
    const a=old.get(goal.id),b=next.get(goal.id);
    const read=g=>past?g.balance:g.committedAtDeadline??g.committedBalance;
    const before=read(a.goal),after=read(b.goal);
    const payments=b.payments,firstRisk=payments.find(p=>p.deficit>0)??null;
    const noSchedule=mode==='payments'&&!payments.length;
    const shortfall=mode==='balance'?rub(Math.max(0,cents(goal.target)-cents(after))):0;
    const balanceReached=mode==='balance'&&after>=goal.target;
    return {id:goal.id,title:goal.title,target:goal.target,due:goal.due,mode,cutoff,past,partial:late||partial||noSchedule,
      before,after,shortfall,balanceReached,reached:!firstRisk&&(mode==='payments'?!!payments.length:balanceReached),
      targetBy:past?null:goal.balance>=goal.target?first:b.goal.targetBy,
      payments,firstRisk,noSchedule,previousPayments:a.payments.length,
      paymentTotal:rub(payments.reduce((sum,p)=>sum+cents(p.amount),0)),
      endDeficit:Math.max(0,-b.goal.committedBalance),paymentHorizon:last};
  });
  return {beforeResult,afterResult,assessment};
}
// A read-only cursor through the same simulation; it never limits the
// proposed plan or the full-horizon warning/confirmation check.
export function goalProgress(goal,assessment,beforeResult,afterResult,asOf,actuals){
  const now=asOf==='now',actual=actuals===undefined?null:actuals.find(p=>p.id===goal.id)?.amount??0;
  const snapshot=result=>{
    const rows=now?[]:result.rows.filter(r=>r.end<=asOf);
    const balance=rows.at(-1)?.balances[goal.id]??goal.balance;
    const payments=rows.flatMap(r=>r.paymentResults.filter(p=>p.id===goal.id));
    const allPayments=result.rows.flatMap(r=>r.paymentResults.filter(p=>p.id===goal.id));
    const forecastPaid=rub(payments.reduce((sum,p)=>sum+cents(p.paid),0));
    const paid=actual===null?null:rub(cents(actual)+cents(forecastPaid));
    const spentMode=assessment.mode==='payments';
    const remaining=!goal.target||spentMode&&paid===null?null:rub(Math.max(0,cents(goal.target)-cents(balance)-(spentMode?cents(paid):0)));
    const unpaid=rub(payments.reduce((sum,p)=>sum+cents(p.amount)-cents(p.paid),0));
    return {balance,paid,forecastPaid,remaining,unpaid,payments,firstRisk:payments.find(p=>p.deficit>0)??null,
      laterRisk:now?null:allPayments.find(p=>p.date>asOf&&p.deficit>0)??null,
      totalPlanned:rub(allPayments.reduce((sum,p)=>sum+cents(p.amount),0)),
      deficit:Math.max(0,rub(cents(unpaid)-cents(balance)))};
  };
  return {asOf,actual,now,before:snapshot(beforeResult),after:snapshot(afterResult),
    laterRisk:!now&&assessment.firstRisk?.date>asOf?assessment.firstRisk:null};
}
export function replanForecast(plan,goals,{from,to,half=0,source,mode,value=0,unit='percent',destinations=[],cancelPayments=false,year,asOf,paymentActuals}){
  if(!Array.isArray(plan)||!plan.length||!Number.isInteger(year)||!plan.some(s=>s.start===from&&s.year===year)||!plan.some(s=>s.start===to&&s.year===year)||from>to||
     ![0,1,2].includes(half)||!['stop','set','decrease','increase'].includes(mode)||!['percent','rubles'].includes(unit))
    fail('Выберите корректный период и действие.');
  const known=new Set(goals.map(g=>g.id));
  if(!known.has(source))fail('Выберите кубышку.');
  const change=mode==='stop'?0:amount(value);
  const seen=new Set(),weights=destinations.map(({id,value})=>{
    if((!known.has(id)&&id!=='living')||id===source||seen.has(id))fail('Направления должны быть разными.');
    seen.add(id);
    return amount(value);
  });
  const weightTotal=weights.reduce((a,b)=>a+b,0);
  if(unit==='percent'&&weightTotal>10000)fail('Распределение не может превышать 100%.');
  const changes=[],totals=destinations.map(d=>({id:d.id,amount:0})),payments=[];
  let released=0,allocated=0,added=0;
  const proposed=plan.map(row=>{
    if(row.start<from||row.start>to||(half&&row.half!==half)||emptyAnnualRow(row))return row;
    const before=cents(contribution(row,source));
    const after=mode==='stop'?0:mode==='set'?change:mode==='decrease'?Math.max(0,before-change):before+change;
    if(after>1e10)fail('Сумма взноса слишком велика.');
    const freed=Math.max(0,before-after),increase=Math.max(0,after-before);
    const selectedPayments=paymentsFor(row).filter(p=>p.id===source);
    for(const p of selectedPayments)payments.push({...p,start:row.start});
    if(before===after&&(!cancelPayments||!selectedPayments.length))return row;
    let parts=weights.map(()=>0);
    if(freed){
      if(unit==='rubles'&&weightTotal>freed)fail('В спринте '+row.start+' освобождается только '+rub(freed)+' ₽. Уменьшите распределение или выберите проценты.');
      parts=unit==='percent'?proportional(freed,weights).slice(0,weights.length):weights;
    }
    if(increase){
      const free=cents(row.income.reduce((s,x)=>s+x.amount,0)-row.mandatory.amount-row.living.amount-row.contributions.reduce((s,x)=>s+x.amount,0));
      if(increase>Math.max(0,free))fail('В спринте '+row.start+' недостаточно свободного плана для увеличения взноса. Сначала освободите средства.');
    }
    const next=structuredClone(row),set=(id,n)=>{
      const existing=next.contributions.find(c=>c.id===id);
      if(existing)existing.amount=rub(n);else if(n)next.contributions.push({id,amount:rub(n)});
    };
    set(source,after);
    parts.forEach((v,i)=>{
      if(!v)return;
      const id=destinations[i].id;
      if(id==='living')next.living.amount=rub(cents(next.living.amount)+v);else set(id,cents(contribution(next,id))+v);
      totals[i].amount+=v;allocated+=v;
    });
    if(cancelPayments&&selectedPayments.length){
      next.payment=null;next.payments=paymentsFor(row).filter(p=>p.id!==source);
    }
    released+=freed;added+=increase;
    changes.push({start:row.start,end:row.end,before:rub(before),after:rub(after),released:rub(freed),unallocated:rub(freed-parts.reduce((a,b)=>a+b,0)),parts:parts.map(rub)});
    return next;
  });
  const normalized=normalizeForecast(proposed,plan,goals);
  const {beforeResult,afterResult,assessment}=compareGoals(plan,normalized,goals,year);
  if(asOf!==undefined){
    if(asOf!=='now'&&!plan.some(s=>s.end===asOf))fail('Выберите спринт прогноза.');
    const byId=new Map(goals.map(g=>[g.id,g]));
    for(const a of assessment)a.progress=goalProgress(byId.get(a.id),a,beforeResult,afterResult,asOf,paymentActuals);
  }
  return {plan:normalized,changes,released:rub(released),allocated:rub(allocated),unallocated:rub(released-allocated),added:rub(added),
    totals:totals.map(t=>({...t,amount:rub(t.amount)})),payments,
    cancelledPayments:cancelPayments?payments:[],warnings:warningDiff(beforeResult,afterResult),goals:assessment};
}
