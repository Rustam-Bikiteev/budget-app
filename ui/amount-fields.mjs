import { bindAmountPad, closePad } from './amount-pad.mjs';

const rubles = new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2});
const esc = value => String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');

export function amountField(name, value, label) {
  return `<button type="button" class="pots-amount" data-amount="${name}" aria-label="${esc(label)}" aria-haspopup="dialog"></button>
    <input type="hidden" name="${name}" value="${value === '' ? '' : Number(value)}">`;
}

export function prepareAmounts(dialog, title) {
  const pad = document.getElementById('pad-overlay');
  const home = pad.parentElement;
  const form = dialog.querySelector('form');
  const bound=new WeakSet();
  const refresh = () => {
    for (const button of form.querySelectorAll('[data-amount]')) {
      const field = form.elements[button.dataset.amount];
      button.value = field.value;
      button.textContent = field.value ? rubles.format(Number(field.value)) + ' ₽' : '—';
      if(bound.has(button))continue;
      bound.add(button);
      button.addEventListener('click', () => dialog.append(pad));
      bindAmountPad(button, title, () => button.getAttribute('aria-label'), value => {
        field.value = value;
        refresh();
        field.dispatchEvent(new Event('input',{bubbles:true}));
      });
    }
  };
  dialog.onkeydown = event => {
    if (event.key === 'Escape' && pad.parentElement === dialog && !pad.classList.contains('hidden')) {
      event.preventDefault();
      event.stopPropagation();
      closePad();
    }
  };
  dialog.addEventListener('close', () => {
    if(pad.parentElement === dialog) { closePad(); home.append(pad); }
  }, {once:true});
  refresh();
  return refresh;
}

const goalDate = new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short',year:'numeric'});
export function goalCaption(goal) {
  if(goal.goal_mode==='payments')return 'По графику оплат'+(goal.target>0?' · цель '+rubles.format(goal.target)+' ₽':'');
  const title=goal.target>0?'Цель: '+rubles.format(goal.target)+' ₽':'';
  const date=goal.due?'до '+goalDate.format(new Date(goal.due+'T12:00:00')):'';
  return [title,date].filter(Boolean).join(' · ');
}

export function goalFields(goal) {
  return `<label>Название<input name="title" maxlength="60" required value="${esc(goal?.title??'')}"></label>
    <label>Как отслеживать цель<select name="goal_mode" aria-label="Тип цели">
      <option value="balance" ${goal?.goal_mode!=='payments'?'selected':''}>Накопить к сроку</option>
      <option value="payments" ${goal?.goal_mode==='payments'?'selected':''}>Накопить и потратить</option>
    </select></label>
    <small class="forecast-meta" data-goal-mode-note></small>
    <div class="pots-pair">
      <div class="pots-goal-field"><span data-goal-amount-caption>Целевая сумма</span>${amountField('target',goal?.target||'','Целевая сумма')}</div>
      <label>Срок<input type="date" name="due" value="${esc(goal?.due??'')}"></label>
    </div>
    ${goal&&(goal.target>0||goal.due)?'<button type="button" class="pots-quiet" data-clear-goal>Сбросить цель</button>':''}`;
}

export function bindGoalClear(form,refresh) {
  const mode=form.elements.goal_mode,caption=form.querySelector('[data-goal-amount-caption]'),note=form.querySelector('[data-goal-mode-note]');
  if(mode){
    const update=()=>{
      const payments=mode.value==='payments';
      caption.textContent=payments?'Общая сумма цели':'Целевая сумма';
      note.textContent=payments?'Оплаты из кубышки и остаток идут в общую цель. Сроки оплат проверяются отдельно.':'Проверяем остаток на дату цели.';
    };
    mode.addEventListener('change',update);update();
  }
  const clear=form.querySelector('[data-clear-goal]');
  if(clear)clear.onclick=()=>{
    form.elements.target.value='';
    form.elements.due.value='';
    refresh();
  };
}
