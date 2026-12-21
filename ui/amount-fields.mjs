import { bindAmountPad, closePad } from '../app.js?v=22';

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
  const refresh = () => {
    for (const button of form.querySelectorAll('[data-amount]')) {
      const field = form.elements[button.dataset.amount];
      button.value = field.value;
      button.textContent = field.value ? rubles.format(Number(field.value)) + ' ₽' : '—';
    }
  };
  for (const button of form.querySelectorAll('[data-amount]')) {
    button.addEventListener('click', () => dialog.append(pad));
    bindAmountPad(button, title, () => button.getAttribute('aria-label'), value => {
      const field = form.elements[button.dataset.amount];
      field.value = value;
      refresh();
      field.dispatchEvent(new Event('input',{bubbles:true}));
    });
  }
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
  const title=goal.target>0?'Цель: '+rubles.format(goal.target)+' ₽':'';
  const date=goal.due?'до '+goalDate.format(new Date(goal.due+'T12:00:00')):'';
  return [title,date].filter(Boolean).join(' · ');
}

export function goalFields(goal) {
  return `<label>Название<input name="title" maxlength="60" required value="${esc(goal?.title??'')}"></label>
    <div class="pots-pair">
      <div class="pots-goal-field"><span>Целевая сумма</span>${amountField('target',goal?.target||'','Целевая сумма')}</div>
      <label>Срок<input type="date" name="due" value="${esc(goal?.due??'')}"></label>
    </div>
    ${goal&&(goal.target>0||goal.due)?'<button type="button" class="pots-quiet" data-clear-goal>Сбросить цель</button>':''}`;
}

export function bindGoalClear(form,refresh) {
  const clear=form.querySelector('[data-clear-goal]');
  if(clear)clear.onclick=()=>{
    form.elements.target.value='';
    form.elements.due.value='';
    refresh();
  };
}
