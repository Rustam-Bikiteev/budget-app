import {cloudSummary,roundedMoney,sprintSavings,isReserve} from './domain.mjs';

// The same numbers as the ordinary sprint, not the forecast or today's bank balance.
export function closeReview(month,entries,links) {
  const payments=entries.filter(row=>row.type==='mandatory'&&!isReserve(row)&&row.planned>row.actual)
    .map(row=>({id:row.id,title:row.name||'Без названия',amount:roundedMoney(row.planned-row.actual)}));
  const goals=links?.funding?.pots??[];
  const actuals=new Map();
  for(const row of links?.contributions?.contributions??[])actuals.set(String(row.pot_id),
    roundedMoney((actuals.get(String(row.pot_id))??0)+Number(row.amount)));
  const targets=links?.contributions?.can_batch?links.contributions.plan??links.projection?.potTargets??[]:[];
  const pots=targets.map(t=>({id:t.id,title:goals.find(g=>String(g.id)===String(t.id))?.title??'Кубышка',
    amount:roundedMoney(Number(t.amount)-(actuals.get(String(t.id))??0))})).filter(t=>t.amount>0);
  return {book:cloudSummary({...month,entries,savingsDetail:sprintSavings(links)}).remaining,payments,pots,
    destinations:links?.contributions?.can_batch?goals:[]};
}

export function reconcileClosure(review,remaining,paymentChoices,potChoices,destination,transferred) {
  const valid=(rows,choices)=>rows.every(row=>['paid','move','covered','cancel'].includes(choices[row.id]));
  const paid=rows=>rows.reduce((sum,row)=>sum+row.amount,0);
  const book=roundedMoney(review.book-paid(review.payments.filter(r=>paymentChoices[r.id]==='paid'))-paid(review.pots.filter(r=>potChoices[r.id]==='paid')));
  const gap=remaining===null?null:roundedMoney(book-remaining);
  const ready=Number.isFinite(remaining)&&remaining>=0&&gap>=0&&gap<=1e12&&remaining<=1e12
    &&valid(review.payments,paymentChoices)&&valid(review.pots,potChoices)
    &&(remaining===0||destination==='next'||(transferred&&review.destinations.some(g=>'pot-'+g.id===destination)));
  const selected=(rows,choices)=>Object.fromEntries(rows.map(row=>[row.id,{action:choices[row.id],amount:row.amount}]));
  return {book,gap,ready,payments:selected(review.payments,paymentChoices),pots:selected(review.pots,potChoices)};
}
