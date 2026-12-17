import { inlineHandlers, showBacklog, state, cats, configureViewHooks, $, esc, flash, saveMonthAmounts, activeModal, closeConfirm } from '../shared/core.js';
import { sumBy, used, money, calc, initPullToRefresh, bindAmountPad, installAmountPads, isFullySpent, sortClosedLast, onEscape } from '../app.js?v=19';
import { plannedTotalsFor, savingsThroughPeriod, periodRange } from '../shared/domain.mjs';

function installAppearance(account, persistPalette){
  const root=document.documentElement;
  const themeColor=document.querySelector('meta[name="theme-color"]');
  const storageKey='budget-appearance';
  const lightColor=themeColor?.content;
  const appearance=document.createElement('label');
  appearance.className='budget-appearance';
  appearance.innerHTML='<span>Тема оформления</span><select id="budget-appearance"><option value="light">Светлая</option><option value="ember">Вечер</option></select>';
  const select=appearance.querySelector('select');
  function apply(value){
    const evening=value==='ember';
    if(evening)root.dataset.palette='ember';
    else delete root.dataset.palette;
    select.value=evening?'ember':'light';
    if(themeColor)themeColor.content=evening?'#141210':lightColor;
  }
  let preference=root.dataset.palette;
  if(persistPalette){try{preference=localStorage.getItem(storageKey);}catch{}}
  apply(preference);
  select.addEventListener('change',()=>{
    apply(select.value);
    if(persistPalette){try{localStorage.setItem(storageKey,select.value);}catch{}}
  });
  account.prepend(appearance);
}
export function installLilacView({ persistPalette = false } = {}) {
installAmountPads();
/* Reference-led presentation. Storage, mutations and calculations remain native. */
const lilacIcons={
  home:'<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1Z"/>',
  check:'<rect x="4" y="4" width="16" height="16" rx="1"/><path d="m8 12 3 3 5-6"/>',
  grid:'<rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/>',
  back:'<path d="m14 5-7 7 7 7"/>',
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
const lilacSavings = document.createElement('section');
lilacSavings.className = 'lilac-only lilac-savings-page';
lilacSavings.innerHTML = `
  <div class="lilac-asset lilac-savings">
    <label class="lilac-asset-head" for="lilac-saved"><i>${lilacSVG('wallet')}</i><span>Всего накоплено</span></label>
    <div class="lilac-savings-amount">
      <input class="edit-num" id="lilac-saved" readonly inputmode="none" aria-haspopup="dialog">
      <span aria-hidden="true">₽</span>
    </div>
  </div>
  <h2 class="lilac-savings-heading">Отложено по спринтам</h2>
  <ul class="lilac-savings-history" id="lilac-savings-history"></ul>
  <p class="lilac-chart-empty" id="lilac-savings-empty">Пока нет спринтов</p>`;
lilacMain.append(lilacSavings);
const totalSavingsInput = $('lilac-saved');
bindAmountPad(totalSavingsInput, 'Всего накоплено', () => 'Общая сумма', saveTotalSavings);
const budgetFields = document.querySelector('.budget-fields');
const editableFields = [...budgetFields.querySelectorAll('.budget-field:not(.forecast)')];
const lilacAnalytics=document.createElement('section');lilacAnalytics.className='lilac-only lilac-analytics';
lilacAnalytics.innerHTML=`<div class="lilac-available"><span id="lilac-available-label">На новые траты до выплаты</span><b id="lilac-analytics-free"></b><small id="lilac-available-note"></small></div><div class="lilac-money-grid lilac-stat-pills" id="lilac-stat-pills"><div><span>Остаток по факту</span><b id="lilac-total-remaining"></b></div></div><div class="lilac-plan-tiles" id="lilac-plan-tiles"></div><div class="lilac-chart-tabs"><button data-chart="entries" onclick="lilacSetChart('entries')" aria-pressed="true">По тратам</button><button data-chart="categories" onclick="lilacSetChart('categories')" aria-pressed="false">По категориям</button></div><div class="lilac-chart-legend"><span><i></i>Факт</span><span><i></i>Перерасход</span><span><i></i>Осталось</span></div><div class="lilac-bars" id="lilac-bars" role="group" aria-label="План и факт трат"></div>`;
lilacMain.append(lilacAnalytics);
const lilacBudgetStats=$('lilac-stat-pills');
const lilacAccount=document.createElement('section');lilacAccount.className='lilac-only lilac-account';
lilacAccount.innerHTML='<div class="lilac-account-action" data-account-action="refresh"><span>Обновить данные</span></div><div class="lilac-account-action" data-account-action="logout"><span>Выйти из аккаунта</span></div>';
installAppearance(lilacAccount,persistPalette);
lilacMain.append(lilacAccount);
const lilacOriginalHeaderActions=document.querySelector('.header-actions');
const lilacHeaderButtons=[...lilacOriginalHeaderActions.children];
for(const row of lilacAccount.querySelectorAll('.lilac-account-action'))row.addEventListener('click',event=>{if(!event.target.closest('button'))row.querySelector('button')?.click();});
const lilacNav=document.createElement('nav');lilacNav.className='lilac-only lilac-bottom-nav';lilacNav.setAttribute('aria-label','Разделы бюджета');
lilacNav.innerHTML=[['home','home','Главная'],['payments','check','Обязательные платежи','Платежи'],['planned','swap','Траты'],['backlog','grid','Будущие покупки','Покупки'],['savings','wallet','Накопления']].map(([route,icon,title,short=title])=>`<button data-page="${route}" title="${title}" aria-label="${title}" onclick="lilacRoute('${route}')">${lilacSVG(icon)}<span>${short}</span></button>`).join('');
$('app').append(lilacNav);
document.querySelector('#budget-view>.section:nth-child(2)').dataset.lilacPanel='payments';
document.querySelector('#budget-view>.section:nth-child(4)').dataset.lilacPanel='planned';
document.querySelector('.backlog-header').closest('.section').dataset.lilacPanel='backlog';
const lilacSpendingChart=$('spending-disclosure');
const lilacBudgetChart=$('budget-disclosure');
const lilacBudgetHome=lilacBudgetChart.parentElement;
const lilacSpendingHome=lilacSpendingChart.parentElement;
const lilacSpendingSummary=$('h-spending-title');
const lilacSpendingTitle=lilacSpendingSummary.textContent;

const scrollPositions = new Map();
function lilacRoute(page, fromHistory=false){
  if (!['home','payments','planned','savings','backlog','account'].includes(page)) page='home';
  const changed=page!==lilacPage;
  if(changed)scrollPositions.set(lilacPage,window.scrollY);
  if(changed&&!fromHistory&&document.documentElement.dataset.theme==='lilac')history.pushState({...history.state,budgetPage:page},'');
  lilacPage=page;document.documentElement.dataset.lilacPage=page;
  const titles={home:'Бюджет',payments:'Обязательные платежи',planned:'Траты',savings:'Накопления',backlog:'Будущие покупки',account:'Аккаунт'};
  document.querySelector('.lilac-page-title').textContent=titles[page];
  document.querySelector('.lilac-profile').setAttribute('aria-label',page==='home'?'Аккаунт':'Главная');
  lilacNav.querySelectorAll('button').forEach(button=>{
    const active=button.dataset.page===page;
    button.setAttribute('aria-current',active?'page':'false');
  });
  if(page==='backlog')showBacklog();
  if(page==='savings')lilacRenderSavings();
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
    lilacBudgetStats.prepend(...editableFields);
    $('lilac-plan-tiles').after(lilacBudgetChart);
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
function savingsPeriods() {
  return [...state.allMonths].sort((a, b) => b.year - a.year || b.month - a.month || b.half - a.half);
}

async function saveTotalSavings(target) {
  const [period] = savingsPeriods();
  if (!period) return;
  const openingBalance = Math.round((target - period.saved) * 100) / 100;
  if (!Number.isFinite(openingBalance) || Math.abs(openingBalance) > 1e15) {
    flash('Введите допустимую сумму накоплений', true);
    return false;
  }
  const total = savingsThroughPeriod(state.allMonths, period);
  if (Math.round(target * 100) === Math.round(total * 100)) return;
  if (!Object.hasOwn(period, 'savings_opening_balance')) {
    flash('Правка накоплений доступна после обновления базы', true);
    return false;
  }
  await saveMonthAmounts({ savings_opening_balance: openingBalance }, period.id);
}

const savingsAmount = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
const savingsDate = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' });
function lilacRenderSavings() {
  const periods = savingsPeriods();
  totalSavingsInput.disabled = !periods.length;
  totalSavingsInput.value = savingsAmount.format(savingsThroughPeriod(periods, periods[0] || state));
  $('lilac-savings-empty').hidden = periods.length > 0;
  $('lilac-savings-history').innerHTML = periods.map(period => {
    const { start, end } = periodRange(period.year, period.month, period.half);
    const amount = savingsAmount.format(period.saved);
    return `<li class="lilac-plan-tile"><span>${esc(savingsDate.formatRange(start, end))}</span><b>${esc(amount)} ₽</b></li>`;
  }).join('');
}
function lilacRender(){
  const k=calc();
  const {totPlan,totActual,totRem}=plannedTotalsFor(state.entries);
  $('expense-fab').disabled=!state.monthId;
  $('expense-fab').title=state.monthId?'Добавить трату':'Сначала создайте бюджет спринта';
  const set=(id,value)=>$(id).textContent=value;
  set('lilac-available-label', k.free < 0 ? 'Не хватает на запланированное' : 'На новые траты до выплаты');
  set('lilac-analytics-free',money(Math.abs(k.free)));
  set('lilac-available-note', 'После отложенного, платежей и запланированных трат');
  if (lilacPage === 'savings') lilacRenderSavings();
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
  const rows=lilacChartMode==='categories'?cats.map(category=>{
    const rows=points.filter(row=>row.category===category.id);
    const bar={name:category.name,category:category.id};
    for(const field of ['planned','actual','total','within','over','left'])bar[field]=sumBy(rows,row=>row[field]);
    return bar;
  }):points;
  const bars=sortClosedLast(rows.map(row=>({...row,closed:isFullySpent(row)&&row.over===0&&row.left===0})),row=>row.closed);
  const chart=$('lilac-bars');
  chart.innerHTML=bars.length?bars.map(row=>{
    const total = row.total || 1;
    const segments=['actual','over','left'].map((segment,index)=>{
      const value=[row.within,row.over,row.left][index];
      return `<i class="lilac-bar-${segment}" style="width:${value/total*100}%"></i>`;
    }).join('');
    const target = lilacChartMode === 'entries' ? ` data-entry-id="${esc(String(row.id))}"` : '';
    return `<button class="lilac-bar${row.closed ? ' is-fully-spent' : ''}" type="button" data-category="${esc(row.category||'all')}"${target}><span class="lilac-bar-name">${esc(row.name||'Без названия')}</span><span class="lilac-bar-values">План ${money(row.planned)} · Факт ${money(row.actual)} · Осталось ${money(row.planned-row.actual)}</span><span class="lilac-bar-track" aria-hidden="true">${segments}</span></button>`;
  }).join(''):'<p class="lilac-chart-empty">Добавьте траты, чтобы увидеть график</p>';
  chart.onclick=event=>{
    const bar=event.target.closest('button[data-category]');
    if(!bar)return;
    inlineHandlers.filterCat(bar.dataset.category);
    lilacRoute('planned');
    if (bar.dataset.entryId === undefined) return;
    const row = [...$('planned-body').querySelectorAll('[data-eid]')]
      .find(entry => entry.dataset.eid === bar.dataset.entryId);
    if (!row) return;
    row.classList.add('chart-target');
    row.querySelector('[data-f=actual]').focus({ preventScroll: true });
    row.scrollIntoView({ block: 'center', behavior: 'instant' });
  };
  document.querySelectorAll('[data-chart]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.chart===lilacChartMode)));
}

function budgetDialogOpen() {
  const id = activeModal()?.id;
  return id === 'confirm-overlay' || id === 'pad-overlay' || id === 'sheet-overlay' || id === 'cover-overlay';
}

configureViewHooks({ summary: lilacRender, loaded: lilacRender, modal: active => {
  lilacTop.inert=active; lilacNav.inert=active; $('expense-fab').inert=active;
  if (document.documentElement.dataset.theme !== 'lilac') return;
  if (budgetDialogOpen() && !history.state?.budgetDialog) {
    history.pushState({ ...history.state, budgetPage: lilacPage, budgetDialog: true }, '');
  } else if (!active && history.state?.budgetDialog) {
    history.back();
  }
} });
window.addEventListener('popstate',event=>{
  if (document.documentElement.dataset.theme !== 'lilac' || event.state?.budgetFamilyChooser) return;
  if (budgetDialogOpen() && !event.state?.budgetDialog) {
    if (activeModal().id === 'confirm-overlay') closeConfirm();
    else onEscape();
    if (budgetDialogOpen() && !history.state?.budgetDialog) {
      history.pushState({ ...history.state, budgetPage: lilacPage, budgetDialog: true }, '');
    }
    return;
  }
  lilacRoute(event.state?.budgetPage||'home',true);
});
lilacRoute('home');
lilacTheme(document.documentElement.dataset.theme);
initPullToRefresh();

return { lilacRoute, lilacBack, lilacTheme, lilacSetChart };
}
