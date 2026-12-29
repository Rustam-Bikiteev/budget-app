import {paymentsFor,annualRows} from '../shared/forecast.mjs?v=4';

const money = new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2});
const shortDate = new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short'});
const longDate = new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short',year:'numeric'});
const rub=n=>money.format(n)+' ₽';
const short=n=>Math.abs(n)>=1000000?money.format(Math.round(n/10000)/100)+' млн':Math.abs(n)>=1000?money.format(Math.round(n/100)/10)+' тыс.':money.format(n);
const date=d=>new Date(d+'T12:00:00');
const esc=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'","&#39;");
const sum=values=>Math.round(values.reduce((a,b)=>a+Number(b||0),0)*100)/100;
const total=balances=>sum(Object.values(balances));
const signed=n=>n>0?'+'+rub(n):n<0?'−'+rub(-n):rub(0);
const hasActual=h=>!!h&&['incomeActual','contributionActual','paymentActual'].some(k=>h[k]!=null);
const periodFilled=s=>s.income.some(x=>x.amount>0)||s.mandatory.amount>0||s.living.amount>0||
  s.contributions.some(x=>x.amount>0)||paymentsFor(s).some(x=>x.amount>0);

// Read-only projection. Use the already calculated result; never recalculate
// deposits from targets or treat a failed payment as an actual debit.
export function forecastReportModel(snapshot,year=null) {
  const plan=snapshot.draft??snapshot.active;
  const {result}=snapshot;
  const allRows=result.rows.map((r,i)=>({...r,sprint:plan[i],total:total(r.balances)}));
  const annual=!!(snapshot.calendar&&Number.isInteger(year));
  const calendar=annual?annualRows(snapshot,year):[];
  const history=calendar.filter(r=>hasActual(r.history)).map(r=>r.history);
  const firstIndex=annual?allRows.findIndex(r=>Number(r.start.slice(0,4))===year):0;
  const opening=firstIndex>0?allRows[firstIndex-1].balances:null;
  const baseGoals=result.goals.map(g=>({...g,balance:opening?.[g.id]??g.balance}));
  const rows=allRows.filter(r=>(!annual||Number(r.start.slice(0,4))===year)&&periodFilled(r.sprint));
  const balanceNow=sum(baseGoals.map(g=>g.balance));
  const payments=rows.flatMap(r=>(r.paymentResults??paymentsFor(r.sprint).map(p=>({...p,paid:r.paid>=p.amount?p.amount:0})))
    .map(p=>({...p,title:result.goals.find(g=>g.id===p.id)?.title??'Кубышка'})));
  const goals=baseGoals.filter(g=>g.balance||g.target||g.due||rows.some(r=>r.balances[g.id]||
    r.sprint.contributions.some(c=>c.id===g.id&&c.amount>0)||paymentsFor(r.sprint).some(p=>p.id===g.id&&p.amount>0)));
  return {rows,goals,payments,balanceNow,endBalance:rows.at(-1)?.total??balanceNow,
    contributed:sum(rows.map(r=>r.contributed)),paid:sum(rows.map(r=>r.paid)),
    warnings:rows.flatMap(r=>r.warnings??[]),draft:!!snapshot.draft,
    first:rows[0]?.start,last:rows.at(-1)?.end,annual,year,calendar,history,openingLabel:opening?'К началу года по плану':'Накоплено сейчас',actualContributed:sum(history.map(r=>r.contributionActual)),actualPaid:sum(history.map(r=>r.paymentActual))};
}
const chartSize={w:800,h:274,left:65,right:34,top:25,bottom:42};
const compactSize={w:340,h:218,left:42,right:20,top:25,bottom:35};
const niceStep=value=>{
  const raw=Math.max(1,value/4), base=10**Math.floor(Math.log10(raw));
  return ([1,2,5,10].find(n=>n*base>=raw)??10)*base;
};
const chartLabel=d=>shortDate.format(date(d));
function lineChart(m,g,index,compact=false) {
  const {w,h,left,right,top,bottom}=compact?compactSize:chartSize;
  const plotW=w-left-right,plotH=h-top-bottom;
  const values=g?[g.balance,...m.rows.map(r=>r.balances[g.id]??0)]:[m.balanceNow,...m.rows.map(r=>r.total)];
  const label=g?'Прогноз накоплений: '+g.title:'Прогноз общей суммы накоплений по спринтам';
  const labels=[m.openingLabel==='К началу года по плану'?'Старт':'Сейчас',...m.rows.map(r=>chartLabel(r.end))];
  const step=niceStep(Math.max(...values)), max=step*4;
  const x=i=>left+plotW*i/Math.max(1,values.length-1);
  const y=n=>top+plotH*(1-n/max);
  const points=values.map((n,i)=>[x(i),y(n)]);
  const labelPoint=i=>compact?(i===0||i===values.length-1||(values.length>4&&i===Math.floor((values.length-1)/2))):values.length<=10||i===0||i===values.length-1||(i%Math.ceil(values.length/9)===0);
  const path=points.map(([x,y],i)=>(i?'L':'M')+x+' '+y).join(' ');
  return `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(label)}">
      <defs><linearGradient id="area-${index}" x1="0" x2="0" y1="0" y2="1"><stop stop-color="var(--gold)" stop-opacity=".30"/><stop offset="1" stop-color="var(--gold)" stop-opacity="0"/></linearGradient></defs>
      ${Array.from({length:5},(_,i)=>{const n=i*step;return `<line x1="${left}" y1="${y(n)}" x2="${w-right}" y2="${y(n)}" class="grid"/><text x="${left-9}" y="${y(n)+4}" text-anchor="end" class="axis">${esc(short(n))}</text>`;}).join('')}
      <path d="${path} L${points.at(-1)[0]} ${y(0)} L${points[0][0]} ${y(0)}Z" fill="url(#area-${index})"/>
      <path d="${path}" class="line"/>
      ${points.map(([px,py],i)=>`<circle cx="${px}" cy="${py}" r="${compact?2.5:5}" class="dot"><title>${esc((i===0?m.openingLabel:'Прогноз к '+labels[i])+': '+rub(values[i]))}</title></circle>
        ${labelPoint(i)?`<text x="${px}" y="${Math.max(13,py-12)}" text-anchor="${i===0?'start':i===points.length-1?'end':'middle'}" class="point-label">${esc(short(values[i]))}</text>
        <text x="${px}" y="${h-14}" text-anchor="${i===0?'start':i===points.length-1?'end':'middle'}" class="axis">${esc(labels[i])}</text>`:''}`).join('')}
  </svg>`;
}
function flowChart(m,compact=false) {
  const {w,h,left,right,top,bottom}=compact?compactSize:chartSize;
  const plotW=w-left-right,plotH=h-top-bottom;
  const values=m.annual?m.calendar.map(row=>{
    const f=m.rows.find(r=>r.start===row.start), h=row.history;
    return hasActual(h)?{start:row.start,end:row.end,contributed:h.contributionActual??0,paid:h.paymentActual??0,actual:true,current:row.status==='current'}:
      f??{start:row.start,end:row.end,contributed:0,paid:0,unplanned:true};
  }):m.rows;
  const max=Math.max(1,...values.flatMap(r=>[r.contributed,r.paid]));
  const mid=top+plotH/2, step=plotW/Math.max(1,values.length), bar=Math.min(32,step*(m.annual ? .48 : .26));
  const height=n=>n/max*(plotH/2-18);
  const tick=i=>compact&&values.length>6?i===0||i===values.length-1||i%4===0:values.length<=10||i%2===1;
  return `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="Взносы вверх, оплаты вниз по спринтам">
    <line x1="${left}" y1="${mid}" x2="${w-right}" y2="${mid}" class="grid"/>
    <text x="${left-9}" y="${mid+4}" text-anchor="end" class="axis">0</text>
    ${m.annual?[max,-max].map(n=>`<line x1="${left}" y1="${mid-height(n)}" x2="${w-right}" y2="${mid-height(n)}" class="grid"/><text x="${left-9}" y="${mid-height(n)+4}" text-anchor="end" class="axis">${esc(short(n))}</text>`).join(''):''}
    ${values.map((r,i)=>{
      const x=left+(i+.5)*step, a=height(r.contributed), p=height(r.paid);
      const mode=r.actual?(r.current?'Факт на сегодня: ':'Факт: '):'Прогноз: ';
      const tickText=tick(i)?`<text x="${m.annual?x-step/2:x}" y="${h-14}" text-anchor="middle" class="axis">${esc(m.annual?new Intl.DateTimeFormat('ru-RU',{month:'short'}).format(date(r.start)):chartLabel(r.end))}</text>`:'';
      if(r.unplanned)return tickText;
      return `<rect class="inflow ${r.actual?'actual-bar':m.annual?'planned-bar':''}" x="${x-bar/2}" y="${mid-a}" width="${bar}" height="${a}" rx="5"><title>${esc(chartLabel(r.end)+' · '+mode+'Взносы '+rub(r.contributed))}</title></rect>
        ${r.contributed&&!compact&&values.length<=10?`<text class="point-label" x="${x}" y="${mid-a-10}" text-anchor="middle">+${esc(short(r.contributed))}</text>`:''}
        <rect class="outflow ${r.actual?'actual-bar':m.annual?'planned-bar':''}" x="${x-bar/2}" y="${mid}" width="${bar}" height="${p}" rx="5"><title>${esc(chartLabel(r.end)+' · '+mode+'Оплаты '+rub(r.paid))}</title></rect>
        ${r.paid&&!compact&&values.length<=10?`<text class="point-label" x="${x}" y="${mid+p+17}" text-anchor="middle">−${esc(short(r.paid))}</text>`:''}
        ${tickText}`;
    }).join('')}
  </svg>`;
}
function savingsChart(m){
  const tabs=[null,...m.goals];
  return `<section class="section"><div class="section-title"><h2>Динамика накоплений</h2><span class="muted">Прогноз остатка к концу спринта</span></div>
    ${tabs.map((g,i)=>`<div role="tabpanel" id="chart-${i}" aria-labelledby="tab-${i}"${i?' hidden':''}>
      <div class="chart-caption"><strong>${esc(g?.title??'Все кубышки')}</strong>${g?'<span>'+esc(m.openingLabel==='К началу года по плану'?'Начало года по плану':'Сейчас (факт)')+' '+esc(rub(g.balance))+' · К концу '+esc(rub(m.rows.at(-1)?.balances[g.id]??g.balance))+(g.target>0?' · Цель '+esc(rub(g.target)):'')+'</span>':''}</div>
      <div class="plot wide-chart">${lineChart(m,g,i)}</div><div class="plot compact-chart">${lineChart(m,g,"compact-"+i,true)}</div></div>`).join('')}
    <div class="chart-tabs" role="tablist" aria-label="Кубышки">${tabs.map((g,i)=>`<button role="tab" id="tab-${i}" aria-controls="chart-${i}" aria-selected="${i===0}" tabindex="${i?-1:0}" type="button">${esc(g?.title??'Все')}</button>`).join('')}</div>
  </section>`;
}
function annualTable(m){
  const n=v=>v==null?'—':esc(rub(v));
  return `<details class="section"><summary>Все 24 спринта</summary><div class="table-wrap"><table><thead><tr><th>Спринт</th><th>Статус</th><th>Взносы</th><th>Оплаты из кубышек</th><th>Прогноз остатка</th></tr></thead><tbody>
    ${m.calendar.map(row=>{
      const r=m.rows.find(f=>f.start===row.start), h=hasActual(row.history)?row.history:null;
      return `<tr><th>${esc(chartLabel(row.start))} – ${esc(chartLabel(row.end))}</th><td>${h?(row.status==='current'?'Факт на сегодня':'Факт'):r?'Прогноз':row.status==='current'||row.status==='past'?'Нет факта':'Нет плана'}</td><td>${n(h?h.contributionActual:r?.contributed)}</td><td>${n(h?h.paymentActual:r?.paid)}</td><td>${n(h?null:r?.total)}</td></tr>`;
    }).join('')}</tbody></table></div></details>`;
}
function tables(m){
  if(!m.rows.length)return '';
  return `<details class="section"><summary>Подробные суммы по спринтам</summary>
    <div class="table-wrap"><table><thead><tr><th>Кубышка</th><th>${esc(m.openingLabel==='К началу года по плану'?'Начало года (прогноз)':'Сейчас (факт)')}</th>${m.rows.map(r=>`<th>К ${esc(chartLabel(r.end))}</th>`).join('')}</tr></thead>
      <tbody>${m.goals.map(g=>`<tr><th>${esc(g.title)}</th><td>${esc(rub(g.balance))}</td>${m.rows.map(r=>`<td>${esc(rub(r.balances[g.id]??0))}</td>`).join('')}</tr>`).join('')}
      <tr class="table-total"><th>Всего</th><td>${esc(rub(m.balanceNow))}</td>${m.rows.map(r=>`<td>${esc(rub(r.total))}</td>`).join('')}</tr>
      <tr><th>Взносы по прогнозу</th><td>—</td>${m.rows.map(r=>`<td>${esc(rub(r.contributed))}</td>`).join('')}</tr>
      <tr><th>Оплаты по прогнозу</th><td>—</td>${m.rows.map(r=>`<td>${esc(rub(r.paid))}</td>`).join('')}</tr></tbody></table></div></details>`;
}

export function forecastReportHtml(snapshot,theme='ember',year=null) {
  const m=forecastReportModel(snapshot,year), palette=theme==='ember'?'ember':'paper';
  const dateRange=m.annual?m.year+' г.':m.first?longDate.formatRange(date(m.first),date(m.last)):'Пока нет заполненных спринтов';
  return `<!doctype html><html lang="ru" data-theme="${palette}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <title>Budget · Прогноз накоплений</title><style>
  :root{color-scheme:light;--bg:#f4efe5;--card:#fffdf9;--ink:#30251e;--muted:#746557;--border:#e2d5c6;--gold:#a76630;--positive:#527461;--negative:#af5642}
  [data-theme=ember]{color-scheme:dark;--bg:#171411;--card:#241e19;--ink:#f6eadb;--muted:#bca893;--border:#483a30;--gold:#edbc83;--positive:#9fbe98;--negative:#df9682}
  *{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;font-variant-numeric:tabular-nums}
  main{max-width:1120px;margin:auto;padding:36px 22px 48px}header{display:flex;justify-content:space-between;align-items:flex-start;gap:15px;margin-bottom:24px}
  .eyebrow{font-size:.77rem;letter-spacing:.13em;text-transform:uppercase;color:var(--gold);font-weight:700}h1{overflow-wrap:anywhere;font-size:clamp(29px,5vw,47px);letter-spacing:-.04em;line-height:1.13;margin:6px 0 9px}h2{font-size:1.22rem;letter-spacing:-.025em;margin:0 0 16px}h3{font-size:1rem;margin:0 0 8px;overflow-wrap:anywhere}
  .muted,.chart-caption span,.axis{color:var(--muted)}.chip{display:inline-block;font-size:.81rem;padding:4px 9px;border:1px solid var(--border);border-radius:100px;margin-right:8px}
  button{font:inherit;padding:9px 16px;border:1px solid var(--border);border-radius:12px;background:var(--card);color:var(--ink);cursor:pointer;white-space:nowrap}button:hover{border-color:var(--gold)}
  .metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,200px),1fr));gap:10px}.metric,.section{background:var(--card);border:1px solid var(--border);border-radius:18px;padding:18px}
  .metric span{display:block;color:var(--muted);font-size:.87rem}.metric strong{display:block;font-size:clamp(22px,3vw,31px);letter-spacing:-.025em;margin-top:3px;overflow-wrap:anywhere}.metric.primary strong{color:var(--gold)}
  .section{margin-top:16px}.section-title{display:flex;flex-wrap:wrap;justify-content:space-between;gap:6px 16px;align-items:baseline}.section-title h2{margin-bottom:10px}.legend{display:flex;gap:13px;font-size:.84rem;color:var(--muted);flex-wrap:wrap}.legend i{display:inline-block;width:10px;height:10px;border-radius:4px;margin-right:5px}
  .plot{overflow-x:auto;overscroll-behavior-x:contain}.plot svg{display:block;width:100%;min-width:560px;height:auto}.grid{stroke:var(--border);stroke-width:1}.axis{fill:var(--muted);font-size:11px}.point-label{fill:var(--ink);font-size:11px;font-weight:650}.line{fill:none;stroke:var(--gold);stroke-width:3;stroke-linecap:round;stroke-linejoin:round}.dot{fill:var(--gold);stroke:var(--card);stroke-width:2}.inflow{fill:var(--positive)}.outflow{fill:var(--negative)}.planned-bar{opacity:.78;stroke:var(--ink);stroke-width:1;stroke-dasharray:3 2}.annual-plot svg{min-width:880px}.compact-chart{display:none}.compact-chart svg{min-width:0}
  .chart-caption{display:flex;justify-content:space-between;align-items:baseline;gap:8px;flex-wrap:wrap;margin:0 0 4px}.chart-caption span{font-size:.87rem}.chart-tabs{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px;border-top:1px solid var(--border);padding-top:14px}.chart-tabs button{border-radius:100px;padding:8px 15px;white-space:normal;overflow-wrap:anywhere;max-width:100%}.chart-tabs button[aria-selected="true"]{background:var(--gold);color:var(--bg);border-color:var(--gold);font-weight:700}[role=tabpanel][hidden]{display:none}
  .payment-list{padding:0;margin:0;list-style:none}.payment-list li{display:grid;grid-template-columns:100px minmax(0,1fr) auto;gap:10px;align-items:baseline;padding:12px 0;border-bottom:1px solid var(--border)}.payment-list li:last-child{border-bottom:0}.payment-list time{color:var(--muted);font-size:.9rem}.payment-list b{color:var(--negative)}.payment-list small{display:block;color:var(--muted)}.notice{margin:14px 0 0;color:var(--negative)}
  summary{cursor:pointer;font-weight:650}.table-wrap{overflow-x:auto;margin-top:10px}table{border-collapse:collapse;font-size:.82rem;width:100%;white-space:nowrap}td,th{padding:8px;text-align:right;border-bottom:1px solid var(--border)}th:first-child{text-align:left}.table-total{color:var(--gold);font-weight:750}
  @media(max-width:600px){.wide-chart{display:none}.compact-chart{display:block}main{padding:24px 12px 32px}.metrics{grid-template-columns:repeat(2,minmax(0,1fr))}.metric,.section{padding:12px}.chart-tabs{gap:6px}.chart-tabs button{padding:7px 12px}.payment-list li{grid-template-columns:minmax(0,1fr) auto}.payment-list time{grid-column:1/-1}.payment-list li{gap:2px 8px}header{flex-wrap:wrap;align-items:flex-start}header>div{min-width:0;max-width:100%}header button{padding:7px 10px}}
  @media print{.wide-chart{display:block}.compact-chart{display:none}html[data-theme]{color-scheme:light;--bg:#fff;--card:#fff;--ink:#201b17;--muted:#61584f;--border:#ddd2c5;--gold:#9c652d;--positive:#527461;--negative:#af5642}main{padding:0}button{display:none}.section{break-inside:avoid}.chart-tabs{display:none}.plot svg{min-width:0}body{-webkit-print-color-adjust:exact;print-color-adjust:exact}}
  </style></head><body><main>
  <header><div><div class="eyebrow">Budget · Семейный план</div><h1>${m.annual?'Накопления · '+m.year:'Прогноз накоплений'}</h1><span class="chip">${m.draft?'Черновик':'Действующий план'}</span><span class="muted">${esc(dateRange)}</span></div><button type="button" onclick="window.print()">Печать / PDF</button></header>
  ${m.rows.length||!m.annual?`<section class="metrics" aria-label="Сводка"><article class="metric"><span>${m.openingLabel}</span><strong>${esc(rub(m.balanceNow))}</strong></article>
    <article class="metric primary"><span>К последнему спринту</span><strong>${esc(rub(m.endBalance))}</strong></article>
    <article class="metric"><span>Взносы по прогнозу</span><strong>${m.contributed?'+':''}${esc(rub(m.contributed))}</strong></article>
    <article class="metric"><span>Оплаты по прогнозу</span><strong>${m.paid?'−':''}${esc(rub(m.paid))}</strong></article></section>`:''}
  ${m.history.length?`<section class="metrics" style="margin-top:10px" aria-label="Факт"><article class="metric"><span>Взносы по факту</span><strong>+${esc(rub(m.actualContributed))}</strong></article><article class="metric"><span>Оплаты по факту</span><strong>−${esc(rub(m.actualPaid))}</strong></article></section>`:''}
  ${m.rows.length?savingsChart(m):''}
    ${m.rows.length||m.history.length?`<section class="section"><div class="section-title"><h2>Взносы и оплаты</h2><div class="legend"><span><i style="background:var(--positive)"></i>Взносы</span><span><i style="background:var(--negative)"></i>Списания</span>${m.annual?'<span>Штриховка — прогноз</span>':''}</div></div><div class="plot wide-chart ${m.annual?'annual-plot':''}">${flowChart(m)}</div><div class="plot compact-chart">${flowChart(m,true)}</div>
      ${m.warnings.length?'<p class="notice">По прогнозу не хватит средств для некоторых запланированных операций. Сверьте предупреждения в плане.</p>':''}</section>`:'<section class="section"><h2>Пока нет заполненных спринтов</h2><p class="muted">Заполните план в Budget, чтобы увидеть прогноз.</p></section>'}
    <section class="section"><h2>Запланированные будущие оплаты</h2>${m.payments.length?`<ul class="payment-list">${m.payments.map(p=>`<li><time datetime="${esc(p.date)}">${esc(chartLabel(p.date))}</time><span>${esc(p.title)}</span><b>−${esc(rub(p.amount))}${!p.paid?'<small>не учтено</small>':''}</b></li>`).join('')}</ul>`:'<p class="muted">Оплат из кубышек не запланировано.</p>'}</section>
  ${m.annual?annualTable(m):''}
  ${tables(m)}
  </main><script>
  const tabs=[...document.querySelectorAll('[role=tab]')];
  function select(tab){
    for(const t of tabs){
      const active=t===tab;
      t.setAttribute('aria-selected',active);
      t.tabIndex=active?0:-1;
      document.getElementById(t.getAttribute('aria-controls')).hidden=!active;
    }
  }
  for(const tab of tabs){
    tab.addEventListener('click',()=>select(tab));
    tab.addEventListener('keydown',e=>{
      const i=tabs.indexOf(tab), next={ArrowRight:(i+1)%tabs.length,ArrowLeft:(i+tabs.length-1)%tabs.length,Home:0,End:tabs.length-1}[e.key];
      if(next===undefined)return;
      e.preventDefault();select(tabs[next]);tabs[next].focus();
    });
  }
  </script></body></html>`;
}

export function openForecastReport(snapshot,theme,year=null) {
  const url=URL.createObjectURL(new Blob([forecastReportHtml(snapshot,theme,year)],{type:'text/html;charset=utf-8'}));
  const link=document.createElement('a');
  link.href=url;link.target='_blank';link.rel='noopener noreferrer';
  document.body.append(link);link.click();link.remove();
  // Give the new tab time to load; the document remains readable after
  // releasing the transient URL. Nothing is written to app storage.
  setTimeout(()=>URL.revokeObjectURL(url),60_000);
}
