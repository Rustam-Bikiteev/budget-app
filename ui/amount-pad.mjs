import { $, state, fmtAbs, esc, activeModal, openModal, closeModal, saveEntry, saveBacklogEntry, runSaveAction, flash } from '../shared/core.js';
import { contextToken } from '../shared/period-state.mjs';
import * as finance from '../shared/domain.mjs';

const money = n => (n < 0 ? '−' : '') + fmtAbs(Math.round(n));

// «1200+800» — новая сумма; «+500» и «-300» в начале — к текущему значению. null — не разобрали.
function parseSum(str, cur) {
  const s = String(str).replace(/\s/g, '').replace(/,/g, '.').replace(/−/g, '-');
  if (s === '') return 0;
  if (!/^[+\-]?\d+(\.\d+)?([+\-]\d+(\.\d+)?)*$/.test(s)) return null;
  const total = s.match(/[+\-]?\d+(\.\d+)?/g).map(Number).reduce((a, b) => a + b, 0);
  const v = /^[+\-]/.test(s) ? cur + total : total;
  return finance.roundedMoney(v);
}

// ── калькулятор для сумм ───────────────────────────────────────────────────

function padAttrs() {
  return 'readonly inputmode="none" aria-haspopup="dialog" onclick="openPad(this, null, event)" onkeydown="if(event.key === &quot;Enter&quot; || event.key === &quot; &quot;) { event.preventDefault(); openPad(this, null, event); }"';
}

let pad = null;

function bindAmountPad(input, title, getLabel, commit) {
  const open = event => openPad(input, { title, label: getLabel(), commit }, event);
  input.addEventListener('click', open);
  if (input.tagName === 'BUTTON') return;
  input.addEventListener('keydown', event => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    open(event);
  });
}

const padItem = () => pad.kind === 'entry'
  ? state.entries.find(e => e.id === pad.id)
  : state.backlog.find(b => b.id === pad.id);
function padOld() {
  if (pad.editor) return pad.old;
  const item = padItem();
  if (item?.type === 'mandatory') return finance.paymentPlan(item);
  return item?.[pad.field] ?? 0;
}

// A read-only native text field is only a trigger, not a keyboard editor.
document.addEventListener('pointerdown', event => {
  if (event.pointerType === 'touch' && event.target.matches('input[readonly][aria-haspopup="dialog"]')) {
    event.preventDefault();
  }
});
// Safari may ignore the viewport's scale limit; suppress its in-app gesture.
document.addEventListener('gesturestart', event => {
  if (matchMedia('(pointer: coarse)').matches) event.preventDefault();
}, { passive: false });

function openPad(inp, editor, event) {
  if (inp.disabled) return;
  const touch = event?.pointerType === 'touch' ||
    (event?.type === 'click' && event.detail > 0 && matchMedia('(pointer: coarse)').matches);
  // Don't restore a touch-tapped text field when the calculator closes.
  // Keyboard activation still restores focus for navigation.
  if (touch) document.activeElement?.blur();
  else inp.focus({ preventScroll: true });
  if (editor) {
    pad = { editor, old: parseSum(inp.value, 0) ?? 0, expr: '' };
    renderPad();
    openModal($('pad-overlay'));
    return;
  }
  const row = inp.closest('.row');
  if (!row) return;
  const kind = row.dataset.eid ? 'entry' : 'backlog';
  const raw = row.dataset.eid || row.dataset.bid;
  const id = /^\d+$/.test(raw) ? Number(raw) : raw;
  pad = { kind, id, field: inp.dataset.f, expr: '' };
  renderPad();
  openModal($('pad-overlay'));
}

function closePad() { closeModal($('pad-overlay')); pad = null; }

// четверть суммы, округлённая до круглого: до 1000 — до сотен, до 10К — до 500, дальше — до тысяч
function roundNice(x) {
  const step = x < 1000 ? 100 : x < 10000 ? 500 : 1000;
  return Math.round(x / step) * step;
}
function quarterSteps(total) {
  if (!(total > 0)) return [];
  return [...new Set([1, 2, 3].map(k => roundNice(total * k / 4)))].filter(v => v > 0 && v < total);
}

function padChips() {
  if (pad.kind !== 'entry') return [];
  const it = padItem();
  if (!it) return [];
  const chips = [];
  if (pad.field === 'actual') {
    if (it.planned > it.actual) chips.push({ label: `Закрыть всё · ${money(it.planned)}`, expr: String(it.planned) });
    quarterSteps(it.planned).filter(v => v < it.planned - it.actual)
      .forEach(v => chips.push({ label: '+' + money(v), expr: '+' + v }));
  } else if (it.type === 'planned') {
    if (it.actual > 0 && it.actual !== it.planned) chips.push({ label: `= факт · ${money(it.actual)}`, expr: String(it.actual) });
    quarterSteps(it.planned).forEach(v => chips.push({ label: '+' + money(v), expr: '+' + v }));
  }
  return chips;
}

function renderPad() {
  const it = pad.editor ? null : padItem();
  if (!pad.editor && !it) { closePad(); return; }
  const old = padOld();
  const isPlan = pad.kind === 'entry' && it.type === 'planned';
  $('pad-title').textContent = pad.editor?.title || it?.name || 'Без названия';
  const fieldLabel = pad.editor?.label ?? (isPlan ? (pad.field === 'planned' ? 'План' : 'Факт')
    : pad.kind === 'backlog' ? 'Сумма' : 'Сумма платежа');
  $('pad-tabs').innerHTML = `<span class="pad-tab active">${esc(fieldLabel)}</span>`;
  const v = pad.expr === '' ? null : parseSum(pad.expr, old);
  $('pad-display').innerHTML = pad.expr === ''
    ? `<span class="pad-ph">${old ? fmtAbs(old) : '0 ₽'}</span>`
    : esc(pad.expr.replace(/([+\-])/g, ' $1 ').trim());
  $('pad-preview').textContent = pad.expr === '' ? (isPlan && pad.field === 'actual' ? '+ сумма — добавить покупку; сумма — новый итог' : '') : v === null ? ''
    : v < 0 ? ''
    : `было ${fmtAbs(old)} → станет ${fmtAbs(v)}`;
  const error = v < 0 ? 'Сумма не может быть меньше нуля.' : '';
  if ($('pad-error').textContent !== error) $('pad-error').textContent = error;
  $('pad-chips').innerHTML = padChips().map(c =>
    `<button type="button" class="pad-chip" onclick="padChip('${c.expr}')">${c.label}</button>`).join('');
  $('pad-ok').disabled = pad.expr !== '' && (v === null || v < 0);
}

function padChip(expr) { pad.expr = expr; renderPad(); }

function padKey(k) {
  if (!pad) return;
  if (navigator.vibrate) navigator.vibrate(5);
  let s = pad.expr;
  if (k === 'back') s = s.slice(0, -1);
  else if (k === 'clear') s = '';
  else if (k === '+' || k === '-') s = /[+\-]$/.test(s) ? s.slice(0, -1) + k : s + k;
  else if (s.length < 24) s += k;
  pad.expr = s;
  renderPad();
}

function padDone() {
  if (!pad) return;
  if (pad.expr === '') { closePad(); return; }
  const old = padOld();
  const v = parseSum(pad.expr, old);
  if (v === null || v < 0) return;
  const { kind, id, field, editor } = pad;
  if (editor) {
    closePad();
    return editor.commit(v);
  }
  const row = document.querySelector(`.row[data-${kind === 'entry' ? 'eid' : 'bid'}="${id}"]`);
  closePad();
  if (!row) return;
  row.querySelector(`[data-f=${field}]`).value = v;
  const monthId = state.monthId, context = contextToken;
  const write = kind === 'entry' ? saveEntry(id) : saveBacklogEntry(id);
  return write.then(result => {
    if (result === false || context !== contextToken || monthId !== state.monthId) return result;
    flash(`${money(old)} → ${money(v)}`);
  });
}

document.addEventListener('keydown', e => {
  if (!pad || e.defaultPrevented || activeModal() !== $('pad-overlay')) return;
  if (/^[0-9+.,-]$/.test(e.key) || e.key === 'Backspace') {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    padKey(e.key === 'Backspace' ? 'back' : e.key);
  }
  else if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') { e.preventDefault(); runSaveAction(() => padDone()); }
});

function resetPad() { pad = null; }

export { money, parseSum, padAttrs, bindAmountPad, openPad, closePad, padChip, padKey, padDone, resetPad };
