import { showBacklog, state, configureViewHooks, $, esc, flash, saveMonthAmounts, activeModal, closeConfirm } from '../shared/core.js';
import { money, bindAmountPad } from './amount-pad.mjs';
import { calc, initPullToRefresh, installAmountPads, onEscape } from '../app.js?v=23';
import { installCashback } from './cashback.mjs';
import { savingsCorrection, plannedTotalsFor, savingsThroughPeriod, periodRange } from '../shared/domain.mjs';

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
export function installLilacView({ persistPalette = false, renderSavings, renderSavingsIfLinked, onSummary, cashbackStore } = {}) {
installAmountPads();
/* Reference-led presentation. Storage, mutations and calculations remain native. */
const lilacIcons={
  home:'<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1Z"/>',
  check:'<rect x="4" y="4" width="16" height="16" rx="1"/><path d="m8 12 3 3 5-6"/>',
  grid:'<rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/>',
  back:'<path d="m14 5-7 7 7 7"/>',
  wallet:'<path d="M20 8V5a2 2 0 0 0-2-2H5a3 3 0 0 0 0 6h16v11H5a3 3 0 0 1-3-3V6m19 7h-6v4h6"/>',
  cashback:'<path d="M5 19 19 5"/><circle cx="7" cy="7" r="3"/><circle cx="17" cy="17" r="3"/>',
  swap:'<path d="M8 4v16m-4-4 4 4 4-4M16 20V4m-4 4 4-4 4 4"/>',
};
const lilacSVG=name=>`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${lilacIcons[name]||lilacIcons.grid}</svg>`;
let lilacPage='home';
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
const cashback=cashbackStore?installCashback({store:cashbackStore,root:lilacMain}):null;
const unifiedExpenses=!!cashback;
if(unifiedExpenses)document.documentElement.dataset.unifiedExpenses='true';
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
lilacAnalytics.innerHTML=`<div class="lilac-available" aria-live="polite" aria-atomic="true"><span id="lilac-available-label">Свободно до выплаты</span><b id="lilac-analytics-free"></b><small id="lilac-available-note"></small></div><div class="lilac-money-grid lilac-stat-pills" id="lilac-stat-pills"><div><span>Остаток по факту</span><b id="lilac-total-remaining"></b></div></div><div class="lilac-plan-tiles" id="lilac-plan-tiles"></div>`;
lilacMain.append(lilacAnalytics);
const lilacBudgetStats=$('lilac-stat-pills');
const carryLabel=document.createElement('small');carryLabel.className='sprint-carry-label';carryLabel.hidden=true;
$('income-inp').after(carryLabel);
const lilacAccount=document.createElement('section');lilacAccount.className='lilac-only lilac-account';
lilacAccount.innerHTML='<div class="profile-preferences"><div class="lilac-account-action" data-account-action="refresh"><span>Обновить данные</span></div><div class="lilac-account-action" data-account-action="logout"><span>Выйти из аккаунта</span></div></div>';
installAppearance(lilacAccount.querySelector('.profile-preferences'),persistPalette);
lilacMain.append(lilacAccount);
const lilacOriginalHeaderActions=document.querySelector('.header-actions');
const lilacHeaderButtons=[...lilacOriginalHeaderActions.children];
for(const row of lilacAccount.querySelectorAll('.lilac-account-action'))row.addEventListener('click',event=>{if(!event.target.closest('button'))row.querySelector('button')?.click();});
const lilacNav=document.createElement('nav');lilacNav.className='lilac-only lilac-bottom-nav';lilacNav.setAttribute('aria-label','Разделы бюджета');
const navItems=unifiedExpenses?[['home','home','Главная'],['planned','swap','Траты'],['savings','wallet','Накопления'],['cashback','cashback','Кэшбэк']]:[['home','home','Главная'],['payments','check','Обязательные платежи','Платежи'],['planned','swap','Траты'],['backlog','grid','Будущие покупки','Покупки'],['savings','wallet','Накопления']];
lilacNav.innerHTML=navItems.map(([route,icon,title,short=title])=>`<button data-page="${route}" title="${title}" aria-label="${title}" onclick="lilacRoute('${route}')">${lilacSVG(icon)}<span>${short}</span></button>`).join('');
$('app').append(lilacNav);
document.querySelector('#budget-view>.section:nth-child(2)').dataset.lilacPanel='payments';
document.querySelector('#budget-view>.section:nth-child(4)').dataset.lilacPanel='planned';
document.querySelector('.backlog-header').closest('.section').dataset.lilacPanel='backlog';
let showPayments=()=>{};
if(unifiedExpenses){
  const total=$('backlog-total');
  total.dataset.withCount='true';
  document.querySelector('.backlog-toggle').append(total);
  const panel=document.querySelector('[data-lilac-panel=payments]');
  const header=panel.querySelector('.section-header'), heading=header.querySelector('h2');
  const content=document.createElement('div');content.id='mandatory-content';content.classList.add('hidden');
  for(const child of [...panel.children])if(child!==header)content.append(child);
  panel.append(content);
  header.classList.add('payments-header');
  const button=document.createElement('button');button.type='button';button.className='payments-toggle';
  button.setAttribute('aria-label','Обязательные платежи');button.setAttribute('aria-controls',content.id);button.setAttribute('aria-describedby','mandatory-total');
  button.innerHTML='<span class="backlog-arrow" aria-hidden="true">▸</span><span>Обязательные платежи</span>';
  heading.replaceChildren(button);button.append($('mandatory-total'));
  const setOpen=open=>{
    content.classList.toggle('hidden',!open);
    button.setAttribute('aria-expanded',String(open));
    button.firstElementChild.textContent=open?'▾':'▸';
  };
  button.addEventListener('click',()=>setOpen(content.classList.contains('hidden')));
  showPayments=()=>setOpen(true);
  setOpen(false);
  $('q-mode-purchase').textContent='По плану';
  $('q-mode-new').textContent='Запланировать';
  $('q-mode-outside').dataset.enabled='true';
  const planned=document.querySelector('[data-lilac-panel=planned]');
  const actions=planned.querySelector('.add-row.split');
  actions.querySelector('.add-btn:not(.quick)').remove();
  planned.querySelector('#cat-tabs').before(actions);
}

const lilacSpendingChart=$('spending-disclosure');
const lilacBudgetChart=$('budget-disclosure');
const lilacBudgetHome=lilacBudgetChart.parentElement;
const lilacSpendingHome=lilacSpendingChart.parentElement;
const lilacSpendingSummary=$('h-spending-title');
const lilacSpendingTitle=lilacSpendingSummary.textContent;

const scrollPositions = new Map();
function lilacRoute(page, fromHistory=false, section=null){
  if(unifiedExpenses&&['payments','backlog'].includes(page)){
    section=page;page='planned';
  }
  if (!['home','payments','planned','savings','backlog','account',...(cashback?['cashback']:[])].includes(page)) page='home';
  const changed=page!==lilacPage;
  if(changed)scrollPositions.set(lilacPage,window.scrollY);
  if(changed&&!fromHistory&&document.documentElement.dataset.theme==='lilac')history.pushState({...history.state,budgetPage:page},'');
  if(lilacPage==='cashback'&&page!=='cashback')cashback?.close();
  lilacPage=page;document.documentElement.dataset.lilacPage=page;
  if(page==='cashback')cashback?.open();
  const titles={home:'Бюджет',payments:'Обязательные платежи',planned:'Траты',savings:'Накопления',backlog:'Будущие покупки',account:'Аккаунт',cashback:'Кэшбэк'};
  document.querySelector('.lilac-page-title').textContent=titles[page];
  document.querySelector('.lilac-profile').setAttribute('aria-label',page==='home'?'Аккаунт':'Главная');
  lilacNav.querySelectorAll('button').forEach(button=>{
    const active=button.dataset.page===page;
    button.setAttribute('aria-current',active?'page':'false');
  });
  if(page==='backlog'||section==='backlog')showBacklog();
  if(section==='payments')showPayments();
  if(page==='savings')lilacRenderSavings();
  if(changed){
    lilacTop.querySelector('.lilac-page-title').focus({preventScroll:true});
    window.scrollTo(0,scrollPositions.get(page)||0);
  }
  if(unifiedExpenses&&page==='planned'&&section){
    const target=document.querySelector('[data-lilac-panel='+section+']');
    requestAnimationFrame(()=>{if(lilacPage==='planned'&&target?.getClientRects().length)target.scrollIntoView({block:'start'});});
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
    if(unifiedExpenses)lilacSpendingChart.open=false;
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
  const openingBalance = savingsCorrection(period, target);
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
  if (renderSavings) { renderSavings(); return; }
  if (renderSavingsIfLinked?.()) return;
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
  const balance = k.free > 0 ? 'positive' : k.free < 0 ? 'negative' : 'zero';
  $('lilac-available-label').parentElement.dataset.balance = balance;
  set('lilac-available-label', k.free < 0 ? 'Не хватает до выплаты' : k.free > 0 ? 'Свободно до выплаты' : 'Всё распределено');
  set('lilac-analytics-free', (k.free < 0 ? '−' : k.free > 0 ? '+' : '') + savingsAmount.format(Math.abs(k.free)) + ' ₽');
  carryLabel.hidden=!(state.carry_in||state.carry_out);
  carryLabel.textContent=[state.carry_in?'Перенос +'+money(state.carry_in):'',state.carry_out?'Перенесено −'+money(state.carry_out):''].filter(Boolean).join(' · ');
  set('lilac-available-note', k.free < 0 ? 'Платежи, траты и взносы не покрыты полностью.' : k.free > 0 ? 'Можно потратить сверх текущего плана.' : 'На новые траты денег не осталось.');
  if (lilacPage === 'savings') lilacRenderSavings();
  set('lilac-total-remaining',money(k.remaining));
  lilacRenderPlan(k,{totPlan,totActual,totRem});
  document.documentElement.dataset.lilacEmpty=String(!state.monthId);
  onSummary?.();
}
function lilacRenderPlan(k,{totPlan,totActual,totRem}){
  const rows=[
    {title:'Обязательные платежи',opensExpenses:unifiedExpenses,section:'payments',total:k.mand,done:k.mandPaid,left:k.mand-k.mandPaid,doneLabel:'Оплачено',color:'var(--viz-mandatory)'},
    {title:'Запланировано',opensExpenses:true,section:'planned',total:totPlan,done:totActual,left:totRem,doneLabel:'Потрачено',color:'var(--viz-actual)'},
  ].map(row=>{
    const fill=row.total>0?Math.min(100,Math.max(0,lilacPercent(row.done,row.total))):row.done>0?100:0;
    const bar=`<span class="lilac-plan-track" aria-hidden="true"><i style="width:${fill}%;background:${row.color}"></i></span>`;
    return {...row,bar,leftLabel:row.left<0?'Перерасход':'Осталось по плану',leftValue:money(Math.abs(row.left))};
  });
  $('lilac-plan-tiles').innerHTML=rows.map(row=>{
    const tag=row.opensExpenses?'button':'div';
    const action=row.opensExpenses?(unifiedExpenses?` type="button" onclick="lilacRoute('planned',false,'${row.section}')"`:` type="button" onclick="lilacRoute('planned')"`):'';
    return `<${tag} class="lilac-plan-tile"${action}><span class="lilac-plan-total"><strong>${row.title}</strong><b>${money(row.total)}</b></span>${row.bar}<span class="lilac-plan-values"><span>${row.doneLabel} <b>${money(row.done)}</b></span><span>${row.leftLabel} <b>${row.leftValue}</b></span></span></${tag}>`;
  }).join('');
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

return { lilacRoute, lilacBack, lilacTheme };
}
