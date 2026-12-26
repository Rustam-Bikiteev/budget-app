import { $, api, state, esc, catById, openModal, closeModal } from '../shared/core.js';
import { contextToken } from '../shared/period-state.mjs';
import { businessDate, periodRange, sprintSavings, roundedMoney } from '../shared/domain.mjs';
import { closedPeriods, spendingReport, recurringGap, purchaseImpact } from '../shared/insights.mjs';
import { bindAmountPad, closePad } from './amount-pad.mjs';

const fmt = new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2});
const dates = new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short',year:'numeric'});
const rub = value => fmt.format(value).replace('-','−')+' ₽';
const category = id => esc(catById(id)?.name || id || 'Без категории');
const expenseLabel = c => c.name ? `${esc(c.name)} · ${category(c.category)}` : category(c.category);
const line = (label, value, negative = value<0) => `<div class="insight-line"><span>${label}</span><b class="${negative?'loss':''}">${rub(value)}</b></div>`;
const range = period => dates.formatRange(period.start,period.end);

async function reportFor(period) {
  // Read the staged snapshot without publishing it into the active editor.
  const data = api.getSnapshot ? await api.getSnapshot(period) : await api.getMonth(period.id);
  const month = data.month ?? data.months?.find(m=>m.id===period.id);
  if (!month || !Array.isArray(data.entries)) throw new Error('missing_period');
  const detail = data.savingsDetail ?? sprintSavings(data.links);
  const report = spendingReport(month,data.entries,detail);
  return {...report,period,partial:data.links?.unavailable || !data.entries.length};
}

export function installInsights() {
  const overlay=document.createElement('div');
  overlay.id='insight-overlay';
  overlay.className='modal-overlay hidden';
  overlay.innerHTML=`<section role="dialog" aria-modal="true" aria-labelledby="insight-title">
    <div class="insight-head"><h2 id="insight-title"></h2><button type="button" aria-label="Закрыть">×</button></div>
    <div id="insight-body"></div></section>`;
  $('pad-overlay').before(overlay);
  const body=$('insight-body');
  const close=()=>closeModal(overlay);
  overlay.querySelector('button').onclick=close;
  overlay.onclick=e=>{if(e.target===overlay)close();};
  const tools=document.createElement('div');
  tools.className='insight-tools';
  tools.innerHTML='<button type="button">Проверить покупку</button><button type="button">Итоги спринта</button>';
  $('lilac-available-note').after(tools);
  const [check,history]=tools.children;
  const emptyHistory=history.cloneNode(true);
  emptyHistory.className='lilac-only insight-empty';
  $('empty-state').append(emptyHistory);

  function open(button) {
    $('insight-title').textContent=button.textContent;
    body.replaceChildren();
    openModal(overlay);
  }
  check.onclick=()=>{
    open(check);
    const period=periodRange(state.year,state.month,state.half);
    body.innerHTML=`<small>${range(period)} · Без записи</small>
      <label>Списать из плана<select><option value="">Вне плана</option></select></label>
      <button type="button" class="insight-amount" aria-label="Сумма покупки" aria-haspopup="dialog">Указать сумму</button>
      <div aria-live="polite"></div>`;
    const select=body.querySelector('select'), button=body.querySelector('button'), result=body.lastElementChild;
    const rows=state.entries.filter(e=>e.type==='planned');
    rows.forEach((e,i)=>select.add(new Option(e.name || 'Без названия',String(i))));
    function render() {
      const row=select.value===''?null:rows[Number(select.value)];
      const impact=purchaseImpact(state,Number(button.value),row?.id);
      if(!impact){result.textContent='Введите положительную сумму до 1 трлн ₽.';return;}
      if(state.sprintLinks?.unavailable){result.textContent='Данные кубышек неполны. Обновите бюджет для точного расчёта.';return;}
      const {before,after,covered}=impact;
      const now=businessDate(); now.setHours(0,0,0,0);
      const future=period.start>now, historical=period.end<now;
      const note=future?'Будущий спринт. Это прогноз, деньги ещё не поступили.':
        historical?'Завершённый спринт. Это условный расчёт.':
        after.remaining<0?'Недостаточно денег по факту.':
        after.free<0?'По плану будет дефицит.':'Покупка укладывается в план.';
      result.innerHTML=line('Свободно сейчас',before.free)+line('Уже выделено на покупку',covered)+
        line('Свободно после',after.free)+line(future||historical?'Расчётный остаток до':'На карте до',before.remaining)+line(future||historical?'Расчётный остаток после':'На карте после',after.remaining)+
        `<p class="${after.remaining<0||after.free<0?'loss':''}">${note}</p>`;
    }
    select.onchange=render;
    bindAmountPad(button,'Проверить покупку',()=>select.selectedOptions[0].textContent,value=>{
      button.value=value;
      button.textContent=rub(value);
      render();
    });
  };
  history.onclick=emptyHistory.onclick=async()=>{
    open(history);
    const periods=closedPeriods(state.allMonths);
    if (!periods.length) {body.textContent='Нет завершённых спринтов с данными.';return;}
    const token=contextToken, id=state.monthId;
    const target=document.createElement('div');
    body.append(target);
    const current=()=>token===contextToken && id===state.monthId && target.isConnected && !overlay.classList.contains('hidden');
    target.textContent='Считаем итоги…';
    try {
      const latest=await reportFor(periods[0]);
      if(!current())return;
      const {categories,plan,spent,mandActual,remaining,partial}=latest;
      target.innerHTML=`<small>${range(periods[0])}</small>`+
        line('Траты по плану',plan)+line('Потрачено',spent)+line('Факт минус план',roundedMoney(spent-plan),spent>plan)+
        line('Обязательные отдельно',mandActual)+(partial?'<p>Данные неполны. Остаток неизвестен.</p>':line('Остаток по факту',remaining))+
        (plan===0?'<p>Нет записанного плана трат для сравнения.</p>':'')+
        (categories.length?'<h3>Главные отклонения · план / факт</h3>':'')+
        categories.slice(0,3).map(c=>`<div class="insight-line"><span>${expenseLabel(c)}</span><b class="${c.delta>0?'loss':''}">${rub(c.plan)} / ${rub(c.actual)}</b></div>`).join('');
      if(periods.length<2)return;
      const compare=document.createElement('button');
      compare.className='insight-amount';
      compare.textContent='Сравнить спринты ('+periods.length+')';
      target.append(compare);
      compare.onclick=async()=>{
        compare.disabled=true;
        try {
          const reports=[latest,...await Promise.all(periods.slice(1).map(reportFor))];
          if(!current())return;
          const gap=recurringGap(reports);
          compare.outerHTML='<h3>Траты · план / факт</h3>'+reports.map(r=>`<div class="insight-line"><span>${range(r.period)}</span>
            <b>${r.partial?'Неполные данные':(r.plan?rub(r.plan):'Нет плана')+' / '+rub(r.spent)}</b></div>`).join('')+
            (gap?`<p>${expenseLabel(gap)} · перерасход в ${reports.length} спринтах подряд: ${gap.gaps.map(rub).join(', ')}. Рассмотрите прибавку к плану от ${rub(gap.amount)}.</p>`:'');
        } catch { if(current()){compare.textContent='Повторить сравнение';compare.disabled=false;} }
      };
    } catch {if(current())target.textContent='Не удалось загрузить итоги. Попробуйте ещё раз.';}
  };
  return ()=>{
    if(overlay.classList.contains('hidden'))return;
    if(!$('pad-overlay').classList.contains('hidden'))closePad();
    close();
    body.replaceChildren();
  };
}
