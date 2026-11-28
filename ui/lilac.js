import { inlineHandlers, showBacklog, state, cats, configureViewHooks, $, esc, flash, fmtAbs, runSaveAction, saveMonthAmounts } from '../shared/core.js';
import { sumBy, used, money, calc, initPullToRefresh } from '../app.js?v=p2';
import { plannedTotalsFor, savingsThroughPeriod } from '../shared/domain.mjs';

export function installLilacView() {
/* Reference-led presentation. Storage, mutations and calculations remain native. */
const lilacIcons={
  home:'<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1Z"/>',
  check:'<rect x="4" y="4" width="16" height="16" rx="1"/><path d="m8 12 3 3 5-6"/>',
  grid:'<rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/>',
  chart:'<path d="M3 21h18M5 21V11h4v10m2 0V6h4v15m2 0V2h4v19"/>',
  back:'<path d="m14 5-7 7 7 7"/>',
  arrow:'<path d="M6 18 18 6M6 6h12v12"/>',
  calendar:'<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 2v6m10-6v6M3 11h18m-13 4h2m4 0h2m-8 3h2m4 0h2"/>',
  wallet:'<path d="M20 8V5a2 2 0 0 0-2-2H5a3 3 0 0 0 0 6h16v11H5a3 3 0 0 1-3-3V6m19 7h-6v4h6"/>',
  swap:'<path d="M8 4v16m-4-4 4 4 4-4M16 20V4m-4 4 4-4 4 4"/>',
};
const lilacSVG=name=>`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${lilacIcons[name]||lilacIcons.grid}</svg>`;
let lilacPage='home';
let lilacChartMode='entries';
const lilacLogin=document.querySelector('.login-box');
if(lilacLogin&&!lilacLogin.querySelector('.login-brand')){
  lilacLogin.querySelector('h2').insertAdjacentHTML('beforebegin','<span class="login-brand" aria-hidden="true">б.</span>');
}
const lilacTop=document.createElement('div');
lilacTop.className='lilac-only lilac-topbar';
lilacTop.innerHTML=`<button class="lilac-profile" onclick="lilacBack()" aria-label="Главная"><span>Р</span>${lilacSVG('back')}</button><div class="lilac-top-heading"><h1 class="lilac-page-title" tabindex="-1"></h1><button id="active-household" class="hidden" type="button"></button></div><div class="lilac-top-actions"></div>`;
$('app').prepend(lilacTop);
const lilacMonthNav=document.querySelector('.month-nav');
const lilacCalendar=document.querySelector('.cal-wrapper');
const lilacSprintButtons=[...lilacMonthNav.querySelectorAll('.nav-btn')];
const lilacSprintNav=document.createElement('div');
lilacSprintNav.className='lilac-only lilac-sprint-nav';
lilacSprintNav.innerHTML='<span>Спринт</span>';
$('cal-popup').prepend(lilacSprintNav);
const lilacMain=document.querySelector('main');
const lilacOverview=document.createElement('section');lilacOverview.className='lilac-only lilac-overview';
lilacOverview.innerHTML=`
  <div class="lilac-asset lilac-savings lilac-notch">
    <label class="lilac-asset-head" for="lilac-saved"><i>${lilacSVG('wallet')}</i><span>Накоплено</span></label>
    <small class="lilac-savings-caption">К концу спринта</small>
    <div class="lilac-savings-amount"><input class="edit-num" id="lilac-saved" type="number" inputmode="decimal" step="0.01" min="0"><span aria-hidden="true">₽</span></div>
  </div>
  <div class="lilac-shortcuts"><button onclick="lilacRoute('payments')">Обязательные платежи</button><button onclick="lilacRoute('planned')">Траты</button><button onclick="lilacRoute('backlog')">Будущие покупки</button></div>
  <div class="lilac-balance lilac-notch">
    <div class="lilac-balance-heading">
      <span>Бюджет спринта</span>
      <button class="lilac-round-link" aria-label="Распределение бюджета" onclick="lilacRoute('analytics')">${lilacSVG('arrow')}</button>
    </div>
    <div class="lilac-money-grid lilac-balance-values"><div><span>Свободно от плана</span><b id="lilac-free"></b></div></div><details class="lilac-balance-help"><summary>Как считается</summary><p>Из дохода вычитаются накопления за спринт, обязательства и выделенные на траты суммы с учётом перерасхода.</p></details>
  </div>
  <button class="lilac-asset lilac-mandatory lilac-notch" onclick="lilacRoute('payments')">
    <span class="lilac-asset-head"><i>${lilacSVG('wallet')}</i><span>Обязательные платежи <small id="lilac-mand-count"></small></span><span class="lilac-asset-arrow">${lilacSVG('arrow')}</span></span>
    <span class="lilac-asset-foot"><span><small>По плану</small><b id="lilac-mand"></b></span><span><small>Оплачено</small><b id="lilac-paid"></b></span><span><small>Осталось</small><b id="lilac-mand-left"></b></span></span>
  </button>
  <button class="lilac-asset lilac-expenses lilac-notch" onclick="lilacRoute('planned')">
    <span class="lilac-asset-head"><i>${lilacSVG('swap')}</i><span>Траты <small id="lilac-plan-count"></small></span><span class="lilac-chip" id="lilac-spent-share"></span><span class="lilac-asset-arrow">${lilacSVG('arrow')}</span></span>
    <span class="lilac-asset-foot"><span><small>Запланировано</small><b id="lilac-home-plan"></b></span><span><small>Потрачено</small><b id="lilac-spent"></b></span><span><small id="lilac-home-left-label"></small><b id="lilac-home-left"></b></span></span>
  </button>`;
lilacMain.prepend(lilacOverview);
// Move the actual editable inputs, including their original save handlers.
const budgetFields=document.querySelector('.budget-fields');
const editableFields=[...budgetFields.querySelectorAll('.budget-field:not(.forecast)')];
const lilacBalanceValues=lilacOverview.querySelector('.lilac-balance-values');
const totalSavingsInput=$('lilac-saved');
totalSavingsInput.addEventListener('blur',()=>runSaveAction(saveTotalSavings));
totalSavingsInput.addEventListener('keydown',event=>{if(event.key==='Enter')totalSavingsInput.blur();});
const lilacAnalytics=document.createElement('section');lilacAnalytics.className='lilac-only lilac-analytics';
lilacAnalytics.innerHTML=`<div class="lilac-money-grid lilac-stat-pills" id="lilac-stat-pills"><div><span>Остаток по факту</span><b id="lilac-total-remaining"></b></div></div><div class="lilac-plan-tiles" id="lilac-plan-tiles"></div><div class="lilac-chart-tabs"><button data-chart="entries" onclick="lilacSetChart('entries')" aria-pressed="true">По тратам</button><button data-chart="categories" onclick="lilacSetChart('categories')" aria-pressed="false">По категориям</button></div><div class="lilac-bars" id="lilac-bars" role="group" aria-label="План и факт трат"></div><div class="lilac-chart-legend"><span><i></i>В плане</span><span><i></i>Перерасход</span><span><i></i>Осталось</span></div>`;
lilacMain.append(lilacAnalytics);
const lilacBudgetStats=$('lilac-stat-pills');
const lilacAccount=document.createElement('section');lilacAccount.className='lilac-only lilac-account';
lilacAccount.innerHTML='<div class="lilac-account-action" data-account-action="refresh"><span>Обновить данные</span></div><div class="lilac-account-action" data-account-action="logout"><span>Выйти из аккаунта</span></div>';
lilacMain.append(lilacAccount);
const lilacOriginalHeaderActions=document.querySelector('.header-actions');
const lilacHeaderButtons=[...lilacOriginalHeaderActions.children];
for(const row of lilacAccount.querySelectorAll('.lilac-account-action'))row.addEventListener('click',event=>{if(!event.target.closest('button'))row.querySelector('button')?.click();});
const lilacNav=document.createElement('nav');lilacNav.className='lilac-only lilac-bottom-nav';lilacNav.setAttribute('aria-label','Разделы бюджета');
lilacNav.innerHTML=[['home','home','Главная'],['payments','check','Обязательные платежи','Платежи'],['planned','swap','Траты'],['backlog','grid','Будущие покупки','Покупки'],['analytics','chart','Аналитика']].map(([route,icon,title,short=title])=>`<button data-page="${route}" title="${title}" aria-label="${title}" onclick="lilacRoute('${route}')">${lilacSVG(icon)}<span>${short}</span></button>`).join('');
$('app').append(lilacNav);
document.querySelector('#budget-view>.section:nth-child(2)').dataset.lilacPanel='payments';
document.querySelector('#budget-view>.section:nth-child(4)').dataset.lilacPanel='planned';
document.querySelector('.backlog-header').closest('.section').dataset.lilacPanel='backlog';
const lilacSpendingChart=$('spending-disclosure');
const lilacBudgetChart=$('budget-disclosure');
const lilacBudgetHome=lilacBudgetChart.parentElement;
const lilacSpendingHome=lilacSpendingChart.parentElement;
const lilacSpendingSummary=lilacSpendingChart.querySelector('summary');
const lilacSpendingTitle=lilacSpendingSummary.textContent;

const scrollPositions = new Map();
function lilacRoute(page, fromHistory=false){
  if(!['home','payments','planned','analytics','backlog','account'].includes(page))page='home';
  if(document.documentElement.dataset.theme==='lilac'){
    const target=page==='analytics'?lilacBudgetStats:lilacBalanceValues;
    if(editableFields[0].parentElement!==target){
      if(editableFields.some(field=>field.contains(document.activeElement)))document.activeElement.blur();
      target.prepend(...editableFields);
    }
  }
  const changed=page!==lilacPage;
  if(changed)scrollPositions.set(lilacPage,window.scrollY);
  if(changed&&!fromHistory&&document.documentElement.dataset.theme==='lilac')history.pushState({...history.state,budgetPage:page},'');
  lilacPage=page;document.documentElement.dataset.lilacPage=page;
  const titles={home:'Бюджет',payments:'Обязательные платежи',planned:'Траты',analytics:'Аналитика',backlog:'Будущие покупки',account:'Аккаунт'};
  document.querySelector('.lilac-page-title').textContent=titles[page];
  document.querySelector('.lilac-profile').setAttribute('aria-label',page==='home'?'Аккаунт':'Главная');
  lilacNav.querySelectorAll('button').forEach(button=>{
    const active=button.dataset.page===page;
    button.setAttribute('aria-current',active?'page':'false');
  });
  if(page==='backlog')showBacklog();
  if(changed){
    lilacTop.querySelector('.lilac-page-title').focus({preventScroll:true});
    window.scrollTo(0,scrollPositions.get(page)||0);
  }
}
function lilacBack(){lilacRoute(lilacPage==='home'?'account':'home');}
function lilacTheme(theme){
  // Restore the same inputs to the other variants' existing layout.
  if(theme==='lilac'){
    lilacTop.querySelector('.lilac-top-actions').append(lilacCalendar);
    lilacSprintNav.prepend(lilacSprintButtons[0]);
    lilacSprintNav.append(lilacSprintButtons[1]);
    lilacRoute(lilacPage);
    lilacBudgetStats.before(lilacBudgetChart);
    lilacBudgetChart.open=true;
    document.querySelector('[data-lilac-panel=planned] .section-header').append(lilacSpendingChart);
    lilacSpendingSummary.textContent='Сводка';
    for(const button of lilacHeaderButtons)lilacAccount.querySelector(`[data-account-action="${button.classList.contains('refresh-btn')?'refresh':'logout'}"]`).append(button);
  }else{
    lilacMonthNav.append(lilacSprintButtons[0],lilacCalendar,lilacSprintButtons[1]);
    budgetFields.prepend(...editableFields);
    lilacBudgetHome.prepend(lilacBudgetChart);
    lilacBudgetHome.append(budgetFields);
    lilacSpendingHome.append(lilacSpendingChart);
    lilacSpendingSummary.textContent=lilacSpendingTitle;
    for(const button of lilacHeaderButtons)lilacOriginalHeaderActions.append(button);
  }
}
function lilacPercent(value,total){return total>0?Math.round(value/total*100):0;}
async function saveTotalSavings(){
  const period=state.allMonths.find(row=>row.id===state.monthId);
  if(!period)return;
  const total=savingsThroughPeriod(state.allMonths,period);
  const previous=Math.round((total-state.saved)*100)/100;
  const saved=Math.round((totalSavingsInput.valueAsNumber-previous)*100)/100;
  if(!Number.isFinite(saved)||saved<0||saved>1e12){
    totalSavingsInput.value=String(Math.round(total*100)/100);
    flash(saved<0?`В прошлых спринтах уже накоплено ${fmtAbs(previous)}`:'Введите допустимую сумму накоплений',true);
    return false;
  }
  if(saved===state.saved)return;
  const input=$('saved-inp');
  const draft=input.value;
  if(await saveMonthAmounts({saved})&&input.value===draft)input.value=saved||'';
}
function lilacRender(){
  const k=calc();
  const {totPlan,totActual,totRem}=plannedTotalsFor(state.entries);
  $('expense-fab').disabled=!state.monthId;
  $('expense-fab').title=state.monthId?'Добавить трату':'Сначала создайте бюджет спринта';
  const set=(id,value)=>$(id).textContent=value;
  set('lilac-free',money(k.free));
  if(document.activeElement!==totalSavingsInput)totalSavingsInput.value=String(Math.round(savingsThroughPeriod(state.allMonths,state)*100)/100);
  set('lilac-mand',money(k.mand));set('lilac-paid',money(k.mandPaid));set('lilac-mand-left',money(k.mand-k.mandPaid));
  set('lilac-home-plan',money(totPlan));set('lilac-spent',money(totActual));
  set('lilac-spent-share',`${lilacPercent(totActual,totPlan)}%`);
  set('lilac-mand-count',`${state.entries.filter(e=>e.type==='mandatory').length}`);
  set('lilac-plan-count',`${state.entries.filter(e=>e.type==='planned').length}`);
  set('lilac-home-left-label',totRem<0?'Перерасход':'Осталось по плану');
  set('lilac-home-left',money(Math.abs(totRem)));
  set('lilac-total-remaining',money(k.remaining));
  lilacRenderPlan(k,{totPlan,totActual,totRem});
  lilacRenderBars();
  document.documentElement.dataset.lilacEmpty=String(!state.monthId);
}
function lilacRenderPlan(k,{totPlan,totActual,totRem}){
  const rows=[
    {title:'Обязательные платежи',total:k.mand,done:k.mandPaid,left:k.mand-k.mandPaid,doneLabel:'Оплачено',color:'var(--viz-mandatory)'},
    {title:'Запланировано',total:totPlan,done:totActual,left:totRem,doneLabel:'Потрачено',color:'var(--viz-actual)'},
  ].map(row=>{
    const fill=row.total>0?Math.min(100,Math.max(0,lilacPercent(row.done,row.total))):row.done>0?100:0;
    const bar=`<span class="lilac-plan-track" aria-hidden="true"><i style="width:${fill}%;background:${row.color}"></i></span>`;
    return {...row,bar,leftLabel:row.left<0?'Перерасход':'Осталось по плану',leftValue:money(Math.abs(row.left))};
  });
  $('lilac-plan-tiles').innerHTML=rows.map(row=>`<div class="lilac-plan-tile"><div class="lilac-plan-total"><strong>${row.title}</strong><b>${money(row.total)}</b></div>${row.bar}<div class="lilac-plan-values"><span>${row.doneLabel} <b>${money(row.done)}</b></span><span>${row.leftLabel} <b>${row.leftValue}</b></span></div></div>`).join('');
}
function lilacSetChart(mode){lilacChartMode=mode;lilacRenderBars();}
function lilacRenderBars(){
  const entries=state.entries.filter(e=>e.type==='planned');
  const points=entries.map(row=>({...row,total:used(row),within:Math.min(row.actual,row.planned),over:Math.max(0,row.actual-row.planned),left:Math.max(0,row.planned-row.actual)}));
  const bars=lilacChartMode==='categories'?cats.map(category=>{
    const rows=points.filter(row=>row.category===category.id);
    const bar={name:category.name,category:category.id};
    for(const field of ['planned','actual','total','within','over','left'])bar[field]=sumBy(rows,row=>row[field]);
    return bar;
  }):points;
  const maximum=Math.max(1,...bars.map(row=>row.total));
  const chart=$('lilac-bars');
  chart.innerHTML=bars.length?bars.map(row=>{
    const segments=['actual','over','left'].map((segment,index)=>{
      const value=[row.within,row.over,row.left][index];
      return `<i class="lilac-bar-${segment}" style="width:${value/maximum*100}%"></i>`;
    }).join('');
    return `<button class="lilac-bar" type="button" data-category="${esc(row.category||'all')}"><span class="lilac-bar-name">${esc(row.name||'Без названия')}</span><span class="lilac-bar-values">План ${money(row.planned)} · Факт ${money(row.actual)}</span><span class="lilac-bar-track" aria-hidden="true">${segments}</span></button>`;
  }).join(''):'<p class="lilac-chart-empty">Добавьте траты, чтобы увидеть график</p>';
  chart.onclick=event=>{
    const bar=event.target.closest('button[data-category]');
    if(!bar)return;
    inlineHandlers.filterCat(bar.dataset.category);
    lilacRoute('planned');
  };
  document.querySelectorAll('[data-chart]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.chart===lilacChartMode)));
}

configureViewHooks({ summary: lilacRender, loaded: lilacRender, modal: active => {
  lilacTop.inert=active; lilacNav.inert=active; $('expense-fab').inert=active;
} });
window.addEventListener('popstate',event=>{
  if(document.documentElement.dataset.theme==='lilac')lilacRoute(event.state?.budgetPage||'home',true);
});
lilacRoute('home');
lilacTheme(document.documentElement.dataset.theme);
initPullToRefresh();

return { lilacRoute, lilacBack, lilacTheme, lilacSetChart };
}
