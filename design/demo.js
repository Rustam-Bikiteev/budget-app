import * as finance from '../shared/domain.mjs';
import * as core from '../shared/core.js';
import { closeCalendar, showBacklog, state, configureCore, $, flash, loadAll, loadCurrentMonth, renderAll, deleteEntry, closeConfirm, renderBacklog, entryToBacklog } from '../shared/core.js';
import * as cloudView from '../app.js?v=23';
import { openCover, closeCover, openQuick, closeQuick, renderWho, openPad, closePad } from '../app.js?v=23';
import { installLilacView } from '../ui/lilac.js?v=32';
import { registerInlineHandlers } from '../shared/inline-bridge.mjs';
import { createPots } from './pots-model.mjs';
import { installPotsView } from './pots-view.mjs?v=12';
import { createForecastApi, seedForecast } from './forecast-model.mjs';
import { annualHorizon } from '../shared/forecast.mjs?v=4';
import { createCashbackDemo } from './cashback-demo.mjs';
import { installCloseSprintPreview } from './close-sprint-preview.mjs';
/* In-memory implementation of the existing storage contract. No production API. */
const initialCategories = [
  {id:'me',name:'Рустам',color:'#95b3cb'},
  {id:'shared',name:'Общие',default:true,color:'#98c4aa'},
  {id:'nastya',name:'Настя',color:'#c49bd0'},
];
const demoPeriod = finance.initialPeriod(finance.businessDate(), 'cloud');
const demoCopy = value => structuredClone(value);
let demoID=100;
const demoMonths=[{id:1,...demoPeriod,income:165000,saved:34500,transferred:null,savings_opening_balance:null}];
const potsEnabled = new URLSearchParams(location.search).get('pots') === '1'
  || document.documentElement.hasAttribute('data-portable-pots');
const demoPots = potsEnabled ? createPots([
  {title:'Подушка',balance:23000,target:200000},
  {title:'Стоматология',balance:44500,target:150000,due:`${demoPeriod.year+1}-03-25`},
  {title:'Машина',balance:12000}, {title:'Подарки',balance:4500},
  {title:'Отпуск',balance:22000,target:120000},
  {title:'Ремонт',balance:5000}, {title:'ИКСИ',balance:0}, {title:'Ребёнок',balance:0},
]) : null;
if (demoPots) demoPots.setAllocations(1, demoPots.allocations(1).map((row, i) => ({
  ...row, plan:[15000,33600,2500,1500,0,0,0,0][i], actual:[15000,13500,4500,1500,0,0,0,0][i],
})));
if (demoPots) {
  demoMonths.push({id:2,...finance.shiftPeriod(demoPeriod,1),income:0,saved:0,transferred:null,savings_opening_balance:null});
  demoPots.copyPlan(1,2);
}
const demoEntries=[
  {id:11,month_id:1,type:'mandatory',category:'shared',name:'Ипотека',planned:28500,actual:28500},
  {id:12,month_id:1,type:'mandatory',category:'shared',name:'Коммунальные услуги',planned:4500,actual:0},
  {id:13,month_id:1,type:'mandatory',category:'me',name:'Подписки',planned:1800,actual:1800},
  {id:14,month_id:1,type:'mandatory',category:'shared',name:'Интернет и связь',planned:8000,actual:0},
  {id:21,month_id:1,type:'planned',category:'shared',name:'Продукты',planned:18000,actual:12450},
  {id:22,month_id:1,type:'planned',category:'me',name:'Кафе и рестораны',planned:6000,actual:2400},
  {id:23,month_id:1,type:'planned',category:'nastya',name:'Личные покупки',planned:12000,actual:4200},
  {id:24,month_id:1,type:'planned',category:'me',name:'Транспорт',planned:3500,actual:4100},
  {id:25,month_id:1,type:'planned',category:'shared',name:'Выходные вместе',planned:7000,actual:0},
];
const demoBacklog=[
  {id:31,category:'shared',name:'Кофемашина',planned:32000},
  {id:32,category:'me',name:'Беговые кроссовки',planned:14500},
  {id:33,category:'nastya',name:'Поездка на выходные',planned:20000},
];
function demoFind(list,id){const row=list.find(row=>row.id===id);if(!row)throw new Error('Тестовая запись не найдена');return row;}
function demoInsert(list,row){const added={id:++demoID,...demoCopy(row)};list.push(added);return demoCopy(added);}
function demoUpdate(list,id,patch){const row=demoFind(list,id);Object.assign(row,demoCopy(patch));return demoCopy(row);}
function demoDelete(list,id){const index=list.findIndex(row=>row.id===id);if(index!==-1)list.splice(index,1);}
const presentMonth = row => demoPots ? { ...row, saved: demoPots.summary(row.id).actual } : row;
const api={
  listMonths:async()=>demoCopy(demoMonths.map(presentMonth)),
  getMonth:async id=>({month:demoCopy(presentMonth(demoFind(demoMonths,id))),entries:demoCopy(demoEntries.filter(row=>row.month_id===id)),
    ...(demoPots ? {savingsDetail:demoPots.summary(id)} : {})}),
  createMonth:async(year,month,half,copyFromId)=>{
    if(demoMonths.some(row=>row.year===year&&row.month===month&&row.half===half))return {error:'exists'};
    const created=demoInsert(demoMonths,{year,month,half,income:0,saved:0,transferred:null,savings_opening_balance:null});
    if(copyFromId)demoEntries.filter(row=>row.month_id===copyFromId).forEach(row=>{
      demoInsert(demoEntries,{month_id:created.id,type:row.type,category:row.category,name:row.name,planned:row.planned,actual:0,is_reserve:row.is_reserve});
    });
    if (demoPots && copyFromId) demoPots.copyPlan(copyFromId, created.id);
    return created;
  },
  updateMonth:async(id,patch)=>demoUpdate(demoMonths,id,patch),
  createEntry:async row=>demoInsert(demoEntries,{actual:0,...row}),
  updateEntry:async(id,patch)=>{
    demoFind(demoEntries,id);
    if (demoPots?.isFunded(id) && Object.hasOwn(patch,'actual')) demoPots.adjustExpense(id, patch.actual);
    return demoUpdate(demoEntries,id,patch);
  },
  deleteEntry:async id=>{if (demoPots?.isFunded(id)) demoPots.adjustExpense(id,0);demoDelete(demoEntries,id);},
  entryToBacklog:async id=>{
    const row=demoFind(demoEntries,id);
    if (demoPots?.isFunded(id)) throw new Error('Сначала отмените оплату из кубышки.');
    const added=demoInsert(demoBacklog,{category:row.category,name:row.name,planned:row.planned});
    demoDelete(demoEntries,id);return added;
  },
  listBacklog:async()=>demoCopy(demoBacklog),
  createBacklog:async row=>demoInsert(demoBacklog,row),
  updateBacklog:async(id,patch)=>demoUpdate(demoBacklog,id,patch),
  deleteBacklog:async id=>demoDelete(demoBacklog,id),
  backlogToEntry:async(id,monthId)=>{
    const row=demoFind(demoBacklog,id);
    const added=demoInsert(demoEntries,{category:row.category,name:row.name,planned:row.planned,actual:0,type:'planned',month_id:monthId});
    demoDelete(demoBacklog,id);return added;
  },
};
if (demoPots) {
  function fundingRow(entry, goal, amount, period, title) {
    try { demoPots.debit({goal,period,entry,amount,title}); }
    catch (error) { error.code='POT_LIMIT'; throw error; }
  }
  const money = n => Math.round(n*100)/100;
  Object.assign(api, {
    listPots: demoPots.list,
    async payFromPot(id,goal,amount) {
      const row = demoFind(demoEntries,id);
      fundingRow(id,goal,amount,row.month_id,row.name);
      row.actual = money(row.actual + amount);
    },
    async quickExpense({month_id,source,amount,id,category,name}) {
      const ex = id ? demoFind(demoEntries,id) : null;
      if (source.startsWith('pot-')) fundingRow(id ?? demoID+1,Number(source.slice(4)),amount,month_id,ex?.name ?? name);
      if (ex) { ex.planned = money(finance.used(ex) + amount); ex.actual=money(ex.actual+amount); }
      else demoInsert(demoEntries,{month_id,type:'planned',category,name,planned:amount,actual:amount,is_reserve:false});
    },
    async coverFromPot(id,goal) {
      const row=demoFind(demoEntries,id);
      const balance=demoPots.list().find(p=>p.id===goal)?.balance ?? 0;
      const amount=money(Math.min(Math.max(0,row.actual-row.planned),balance));
      if (!amount) throw new Error('В этой кубышке нет денег.');
      fundingRow(id,goal,amount,row.month_id,row.name);
      row.planned=money(row.planned+amount);
    },
  });
}
let forecastRequest;
if (demoPots) {
  const annualMode=new URLSearchParams(location.search).get('annual')??(document.documentElement.hasAttribute('data-portable-annual')?'1':null);
  const annual=annualMode==='1'||annualMode==='partial';
  const seed = seedForecast(demoPeriod,demoPots.list(),annual&&annualMode!=='partial'?annualHorizon(demoPeriod):6);
  const monthFor = s=>demoMonths.find(p=>p.year===s.year&&p.month===s.month&&p.half===s.half);
  const related = month => month ? demoEntries.filter(row=>row.month_id===month.id) : [];
  const planStamp = ()=>JSON.stringify(seed.map(s=>{
    const p=monthFor(s);
    return p ? [p.id,p.income,p.forecastIncome,demoPots.allocations(p.id),related(p)] : null;
  }));
  function applyPlan(plan) {
    // Preflight every sprint before mutating any of them. Existing real rows
    // are not overwritten; forecast entries allocate only the difference.
    const writes=plan.map(s=>{
      const month=monthFor(s), entries=related(month);
      const amounts=[
        { key:'housing',type:'mandatory',name:'Остаток плана обязательных платежей',amount:s.mandatory.amount },
        { key:'life',type:'planned',name:'Остаток плана на жизнь',amount:s.living.amount },
      ].map(category=>{
        const used=entries.filter(e=>e.type===category.type&&!e.forecastKey).reduce((sum,e)=>sum+Math.max(e.planned,e.actual),0);
        const row=entries.find(e=>e.forecastKey===category.key);
        const amount=Math.round((category.amount-used)*100)/100;
        if(amount<0 || (row?.actual??0)>amount) throw Object.assign(new Error(
          'На один из спринтов уже записаны траты выше черновика. Ничего не применено.'),{status:409});
        return {...category,amount,row};
      });
      return {s,month,amounts};
    });
    for(const {s,month,amounts} of writes){
      const p=month??demoInsert(demoMonths,{year:s.year,month:s.month,half:s.half,income:0,saved:0,transferred:null,savings_opening_balance:null});
      demoFind(demoMonths,p.id).forecastIncome=s.income.reduce((sum,row)=>sum+row.amount,0);
      for(const row of amounts){
        if(row.row) row.row.planned=row.amount;
        else if(row.amount) demoInsert(demoEntries,{month_id:p.id,type:row.type,category:'shared',name:row.name,planned:row.amount,actual:0,forecastKey:row.key});
      }
      const contributions=new Map(s.contributions.map(x=>[x.id,x.amount]));
      demoPots.setAllocations(p.id,demoPots.allocations(p.id).map(x=>({...x,plan:contributions.get(x.id)??0})));
    }
  }
  applyPlan(seed);
  const rolled=new URLSearchParams(location.search).get('rolling')==='1'||
    document.documentElement.hasAttribute('data-portable-rolling');
  const template=half=>({income:[165000,half===1?49000:45000],mandatory:34000,living:100000,
    contributions:demoPots.list().filter(p=>p.title==='Подушка').map(p=>({id:p.id,amount:15000}))});
  forecastRequest=createForecastApi({seed,pots:demoPots.list,paymentActuals:demoPots.paymentActuals,planStamp,onApply:applyPlan,
    ...(annual?{after:demoPeriod,calendar:{history:[]},halves:{1:template(1),2:template(2)}}:rolled?{after:finance.shiftPeriod(demoPeriod,1),halves:{1:template(1),2:template(2)}}:{})});
}
function init(){return loadAll();}
async function refreshData(){await init();flash('Тестовый бюджет обновлён');}
function doLogout(){$('app').classList.add('hidden');$('login-overlay').classList.remove('hidden');$('login-email').focus();}
async function doLogin(event){event.preventDefault();$('login-overlay').classList.add('hidden');$('app').classList.remove('hidden');await init();}

// Only chart colors are remapped. Values and calculations use app.js unchanged.
cloudView.setChartPalette((ring,parts)=>{
  if(document.documentElement.dataset.theme==='lilac')return parts;
  const colors=ring==='h-ring'?['var(--chart-1)','var(--chart-2)','var(--chart-3)','var(--chart-4)']:['var(--chart-3)','var(--chart-2)'];
  return parts.map((part,index)=>({...part,color:colors[index]}));
});
function demoTheme(theme){
  if(!['coral','lime','lilac','pastel'].includes(theme))return;
  document.documentElement.dataset.theme=theme;
  lilacHandlers.lilacTheme(theme);
  if(state.monthId){renderAll();renderBacklog();}
  if(!$('sheet-overlay').classList.contains('hidden'))renderWho();
}
function demoCloseScreens(){
  closeConfirm();closeQuick();closeCover();closePad();
  closeCalendar();
  $('login-overlay').classList.add('hidden');$('app').classList.remove('hidden');
}
async function demoScreen(screen){
  demoCloseScreens();
  if(!state.monthId&&!['empty','login'].includes(screen)){Object.assign(state,demoPeriod);await loadCurrentMonth();}
  if(document.documentElement.dataset.theme==='lilac'){
    lilacHandlers.lilacRoute(['payments','planned','savings','backlog'].includes(screen)?screen:'home');
    if(['payments','planned','analytics','savings'].includes(screen))return;
    if(screen==='parameters'){$('lilac-budget-editor').open=true;return;}
  }
  if(screen==='login'){doLogout();return;}
  if(document.documentElement.dataset.theme!=='lilac'&&['payments','planned','analytics','parameters'].includes(screen)){
    const targets={payments:'[data-lilac-panel=payments]',planned:'[data-lilac-panel=planned]',analytics:'#spending-disclosure',parameters:'#budget-disclosure'};
    const target=document.querySelector(targets[screen]);if(target.tagName==='DETAILS')target.open=true;
    target.scrollIntoView({behavior:'smooth',block:'start'});return;
  }
  if(screen==='empty'){
    Object.assign(state,demoPeriod);
    do {
      if(state.half===1)state.half=2;
      else{state.half=1;state.month++;if(state.month>12){state.month=1;state.year++;}}
    } while(state.allMonths.some(row=>row.year===state.year&&row.month===state.month&&row.half===state.half));
    await loadCurrentMonth();window.scrollTo(0,0);return;
  }
  if(!state.monthId){Object.assign(state,demoPeriod);await loadCurrentMonth();}
  if(screen==='quick'){openQuick();return;}
  if(screen==='pad'){
    const input=document.querySelector('#planned-body [data-f=actual]')||document.querySelector('#mandatory-body [data-f=planned]');
    if(input)openPad(input);return;
  }
  if(screen==='cover'){
    const row=state.entries.find(row=>row.type==='planned'&&row.actual>row.planned);
    if(row)openCover(row.id);else flash('Перерасхода нет. Увеличьте факт любой траты.');return;
  }
  if(screen==='confirm'){
    const row=state.entries.find(row=>row.type==='planned');
    if(row)deleteEntry(row.id);return;
  }
  if(screen==='calendar'){$('month-label').click();return;}
  if(screen==='backlog'){
    showBacklog();
    document.querySelector('.backlog-header').scrollIntoView({behavior:'smooth',block:'start'});return;
  }
  window.scrollTo({top:0,behavior:'smooth'});
}
window.addEventListener('message',event=>{
  if(event.origin!==location.origin||event.source!==window.parent)return;
  if(event.data?.type==='theme')demoTheme(event.data.theme);
  if(event.data?.type==='screen')demoScreen(event.data.screen).catch(error=>flash(error.message,true));
});
configureCore({ storage: api, categories: initialCategories, reload: init, escape: cloudView.onEscape, refresh: refreshData, logout: doLogout, mode: 'cloud' });
cloudView.installCloudView();
let potsView, refreshCloseSprint;
const closeSprintEnabled=new URLSearchParams(location.search).get('close')==='1'||document.documentElement.hasAttribute('data-portable-close-sprint');
const cashbackStore=new URLSearchParams(location.search).get('cashback')==='1'||document.documentElement.hasAttribute('data-portable-cashback')?createCashbackDemo():null;
const lilacHandlers = installLilacView(demoPots ? { cashbackStore,
  renderSavings: () => potsView?.render(), onSummary: () => { potsView?.summary(); refreshCloseSprint?.(); },
} : {cashbackStore,onSummary:()=>refreshCloseSprint?.()});
if(closeSprintEnabled)refreshCloseSprint=installCloseSprintPreview(initialCategories);
potsView = demoPots ? installPotsView({ model:demoPots, forecastRequest, state, loadCurrentMonth, loadAll, route:lilacHandlers.lilacRoute, flash }) : null;
registerInlineHandlers({ ...core.inlineHandlers, ...cloudView.cloudInlineHandlers, ...lilacHandlers, state: core.state, api, refreshData, doLogout, doLogin });
$('app').classList.remove('hidden');
if(cashbackStore)document.title='Бюджет · Кэшбэк · Демо';
init().then(async()=>{
  const screen=new URLSearchParams(location.search).get('screen');
  if(screen==='cashback'&&cashbackStore)lilacHandlers.lilacRoute('cashback');
  else if(screen)await demoScreen(screen);
  if (window.parent !== window) window.parent.postMessage({type:'ready'},location.origin);
}).catch(error=>flash(error.message,true));
