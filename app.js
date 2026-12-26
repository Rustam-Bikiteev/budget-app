import * as finance from './shared/domain.mjs';
import { showBacklog, refreshData, doLogout, state, cats, api, $, fmtAbs, esc, num, upsert, idArg, isEditing, flash, catById, catColor, defaultCat, renderAll, activeModal, openModal, closeModal, openConfirm, renderBacklogTotal, setView, renderSummary, renderMandatoryTotal, renderMandatory, renderTabs, plannedTotals, remInfo, renderPlannedTotals, renderPlanned, patchPlannedRow, saveEntry, renderBacklog, saveBacklogEntry, localEntryToBacklog, saveMonthAmounts } from './shared/core.js';

// Cloud view: explicit implementation of the shared controller view port.
const MON_GEN = ['января','февраля','марта','апреля','мая','июня',
                 'июля','августа','сентября','октября','ноября','декабря'];
const MON_SHORT = ['янв','фев','мар','апр','мая','июн','июл','авг','сен','окт','ноя','дек'];

function periodTitle(y, m, h) {
  const yr = y === finance.businessDate().getFullYear() ? '' : ' ' + y;
  if (h === 1) return `10 – 24 ${MON_GEN[m - 1]}${yr}`;
  return `25 ${MON_SHORT[m - 1]} – 9 ${MON_SHORT[m % 12]}${yr}`;
}

// сколько дней спринта осталось, считая сегодня; null — спринт не текущий
function daysLeft() { return finance.periodDaysLeft(state, finance.businessDate()); }

function periodSub() {
  const { start, end } = periodRange(state.year, state.month, state.half);
  const now = finance.businessDate(); now.setHours(0, 0, 0, 0);
  const d = daysLeft();
  if (d !== null) return `спринт · ещё ${d} дн.`;
  return now < start ? 'спринт · впереди' : 'спринт · прошёл';
}

function setPeriodLabel() {
  const { year, month, half } = state;
  $('month-label-text').textContent = periodTitle(year, month, half);
  $('period-sub').textContent = periodSub();
  if (!state.monthId) $('empty-title').textContent = `Спринт ${periodTitle(year, month, half)} не создан`;
}

// ── helpers ──────────────────────────────────────────────────────────────────

const { sumBy, used, isReserve, reserveLeft, isPaid, periodRange } = finance;
const money = n => (n < 0 ? '−' : '') + fmtAbs(Math.round(n));

function catSort(list) {
  return finance.sortCategories(list, cats);
}

// «1200+800» — новая сумма; «+500» и «-300» в начале — к текущему значению. null — не разобрали.
function parseSum(str, cur) {
  const s = String(str).replace(/\s/g, '').replace(/,/g, '.').replace(/−/g, '-');
  if (s === '') return 0;
  if (!/^[+\-]?\d+(\.\d+)?([+\-]\d+(\.\d+)?)*$/.test(s)) return null;
  const total = s.match(/[+\-]?\d+(\.\d+)?/g).map(Number).reduce((a, b) => a + b, 0);
  const v = /^[+\-]/.test(s) ? cur + total : total;
  return Math.round(v * 100) / 100;
}

function catDot(cat, handler, name) {
  return `<select class="cloud-category" style="--cat:${catColor(cat)}" title="${esc(catById(cat)?.name || 'Категория')}" aria-label="Категория: ${esc(name || 'Без названия')}" onchange="runSaveAction(() => ${handler})">
    ${cats.map(c => `<option value="${esc(c.id)}" ${c.id === cat ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
  </select>`;
}
const expenseCategoryImages = { 'рустам': 'rustam', 'настя': 'nastya', 'общие': 'shared' };
function expenseCategoryIcon(category) {
  const name = category?.name.trim() || '';
  const key = name.toLowerCase();
  if (Object.hasOwn(expenseCategoryImages, key)) {
    const src = new URL("./ui/category-icons/" + expenseCategoryImages[key] + ".png", import.meta.url);
    return `<img class="expense-category-icon" alt="" src="${esc(src.href)}">`;
  }
  const [initial = '?'] = name;
  return '<span class="expense-category-icon expense-category-initial" aria-hidden="true">' + esc(initial.toLocaleUpperCase('ru-RU')) + '</span>';
}

function rowActions(id, backlog, name, disabled = '') {
  const label = esc(name || 'Без названия');
  const buttons = `<button type="button" class="mini-btn back" aria-label="${backlog ? 'В спринт' : 'В будущие покупки'}: ${label}" title="${backlog ? 'В спринт' : 'В будущие покупки'}"
      onclick="runSaveAction(() => ${backlog ? 'moveBacklogEntry' : 'entryToBacklog'}(${id}))" ${disabled}>${backlog ? '↑' : 'В будущие покупки'}</button>
    <button type="button" class="mini-btn del" aria-label="Удалить: ${label}" title="Удалить"
      onclick="${backlog ? 'deleteBacklogEntry' : 'deleteEntry'}(${id})">${backlog ? '×' : 'Удалить'}</button>`;
  return backlog ? buttons : `<details class="expense-actions" name="expense-actions"><summary role="button" aria-label="Действия: ${label}">⋯</summary>
    <div class="expense-actions-menu">${buttons}</div></details>`;
}

function followCategoryRow(kind, id) {
  const row = [...document.querySelectorAll(`.row[data-${kind}]`)].find(el => el.dataset[kind] === String(id));
  if (!row) return;
  row.querySelector('.cloud-category')?.focus({ preventScroll: true });
  row.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'center' });
  row.classList.add('category-moved');
}

// ── расчёт ───────────────────────────────────────────────────────────────────

function calc() {
  return finance.cloudSummary(state);
}

// ── круговая сводка ──────────────────────────────────────────────────────────

function budgetBreakdown(k) {
  return [
    { label: 'Оплаченные платежи', value: k.mandActual, color: 'var(--viz-mandatory)' },
    { label: 'Потрачено', value: k.spent, color: 'var(--viz-actual)' },
    { label: 'Отложено', value: state.saved, color: 'var(--viz-saved)' },
    { label: 'Остаток по факту', value: k.remaining, color: 'var(--viz-left)' },
  ];
}

function cloudRenderSummary() {
  const k = calc();
  const parts = budgetBreakdown(k);
  const { remaining } = k;

  const funding = state.savingsDetail?.funding ?? 0;
  $('h-income').textContent = money(state.income + funding) + (funding ? ` (${money(funding)} из накоплений)` : '');
  $('h-free').textContent = money(remaining);
  $('h-free').classList.toggle('neg', remaining < 0);
  $('h-free-label').textContent = remaining < 0 ? 'Дефицит' : 'Остаток по факту';
  $('h-forecast').textContent = money(state.saved + Math.max(k.free, 0));

  renderBudgetChart('h-ring', 'h-legend', parts,
    `Распределение бюджета${remaining < 0 ? `. Дефицит: ${money(-remaining)}` : ''}`);

  cloudRenderSpendingSummary();
}

function cloudRenderSpendingSummary() {
  const { filtered, totPlan, totActual, totRem } = cloudPlannedTotals();
  const allocated = sumBy(filtered, used);
  const over = allocated - totPlan;
  const left = allocated - totActual;
  const scope = catById(state.catFilter)?.name ?? 'Все категории';
  $('h-spending-scope').textContent = scope;
  $('h-left').textContent = money(left);
  $('h-spending-explanation').textContent = `По плану: ${money(totPlan)} − ${money(totActual)} = ${money(totRem)}. Перерасход по отдельным тратам: ${money(over)}. Остаток выделенного — сумма остатков по тратам, где план ещё не исчерпан.`;
  renderBudgetChart('h-spending-ring', 'h-spending-legend', [
    { label: 'Потрачено', value: totActual, color: 'var(--viz-actual)' },
    { label: 'Остаток выделенных средств', value: left, color: 'var(--viz-left)' },
  ], `Выделено на траты с учётом перерасхода · ${scope}`);
}

function chartShare(value, total) {
  const percent = total > 0 ? value / total * 100 : 0;
  return percent.toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + '%';
}

let chartPalette = (ringId, parts) => parts;
function setChartPalette(map) { chartPalette = map; }
function renderBudgetChart(ringId, legendId, parts, label) {
  parts = chartPalette(ringId, parts);
  const total = sumBy(parts, p => Math.max(0, p.value));
  const showShares = ringId === 'h-ring';
  const chartIncome = state.income + (state.savingsDetail?.funding ?? 0);
  let angle = 0;
  const ringShares = [];
  const visible = parts.filter(p => p.value > 0);
  const stops = visible.map(p => {
    const start = angle;
    angle += p.value / total * 360;
    const gap = visible.length > 1 ? Math.min(1.5, (angle - start) / 4) : 0;
    if (showShares && angle - start >= 30) {
      const midpoint = (start + (angle - start - gap) / 2) * Math.PI / 180;
      const x = 50 + 42 * Math.sin(midpoint);
      const y = 50 - 42 * Math.cos(midpoint);
      ringShares.push(`<span class="budget-ring-share" aria-hidden="true" style="left:${x}%;top:${y}%;background:${p.color}">${chartShare(p.value, chartIncome)}</span>`);
    }
    return `${p.color} ${start}deg ${angle - gap}deg, var(--surface) ${angle - gap}deg ${angle}deg`;
  });
  const ring = $(ringId);
  if (showShares) ring.innerHTML = ringShares.join('');
  ring.style.background = total > 0 ? `conic-gradient(${stops.join(',')})` : 'var(--border)';
  ring.setAttribute('aria-label', `${label}. ${parts.map(p => `${p.label}: ${money(p.value)}${showShares ? `, ${chartShare(p.value, chartIncome)}` : ''}`).join('. ')}`);
  $(legendId).innerHTML =
    parts.map(p => `<div><dt><i aria-hidden="true" style="background:${p.color}"></i>${p.label}</dt><dd>${money(p.value)}${showShares ? `<small class="chart-share">${chartShare(p.value, chartIncome)}</small>` : ''}</dd></div>`).join('');
}

// ── обязательные ─────────────────────────────────────────────────────────────

function cloudRenderMandatoryTotal() {
  const rows = state.entries.filter(e => e.type === 'mandatory');
  const k = calc();
  $('mandatory-total').textContent = rows.length
    ? `оплачено ${money(k.mandPaid)} · впереди ${money(k.mand - k.mandPaid)}` : '';
  return rows;
}

function paymentPlan(entry) { return isReserve(entry) ? reserveLeft(entry) : entry.planned; }

function cloudRenderMandatory() {
  const rows = catSort(renderMandatoryTotal());
  $('mandatory-body').innerHTML = rows.map(e => {
    const id = idArg(e.id);
    return `
    <div class="row-wrap">
      <div class="row r-mand ${isPaid(e) ? 'is-paid' : ''}" data-eid="${e.id}">
        <label class="paid" title="Оплачено"><input aria-label="Оплачено: ${esc(e.name || 'Без названия')}" type="checkbox" ${isPaid(e) ? 'checked' : ''} onchange="runSaveAction(() => setPaid(${id},this.checked))"></label>
        ${catDot(e.category, `cycleEntryCat(${id},this.value)`, e.name)}
        <div class="name-cell">
          <input class="ci" aria-label="Название: ${esc(e.name || 'Без названия')}" data-f="name" value="${esc(e.name)}" placeholder="Название"
            onblur="runSaveAction(() => saveEntry(${id}))" onkeydown="enterBlur(event)">
        </div>
        <input class="ci r" ${padAttrs()} aria-label="План: ${esc(e.name || 'Без названия')}" data-f="planned" value="${paymentPlan(e) || ''}" placeholder="0">
        <button class="mini-btn del" aria-label="Удалить: ${esc(e.name || 'Без названия')}" onclick="deleteEntry(${id})">×</button>
      </div>
    </div>`;
  }).join('');
}

async function writeEntryPatch(eid, patch) {
  const monthId = state.monthId, context = cloudContext;
  const current = state.entries.find(row => row.id === eid);
  if (!current) return false;
  const saved = await api.updateEntry(eid, patch, current.revision);
  if (context !== cloudContext || state.monthId !== monthId) return; // confirmed in another period
  const entry = state.entries.find(row => row.id === eid);
  if (!entry) return false;
  if (Number(saved?.revision) < Number(entry.revision)) return false;
  upsert(state.entries, { ...entry, ...patch, ...saved });
  return true;
}

async function setPaid(eid, paid) {
  const idx = state.entries.findIndex(e => e.id === eid);
  if (idx === -1) return;
  const cur = state.entries[idx];
  const planned = paymentPlan(cur);
  const actual = paid ? planned : 0;
  const patch = isReserve(cur) ? { planned, actual, is_reserve: false } : { actual };
  const applied = await writeEntryPatch(eid, patch);
  if (!applied) return applied;
  renderSummary();
  renderMandatory();
  flash(paid ? 'Оплачено' : 'Отметка снята');
}

// ── траты спринта ────────────────────────────────────────────────────────────

function cloudRenderTabs() {
  const tabs = [{ id: 'all', name: 'Все', color: 'var(--text)' },
    ...cats];
  $('cat-tabs').innerHTML = '<span class="lbl">Фильтр трат:</span>' + tabs.map(c => `
    <button type="button" aria-pressed="${state.catFilter === c.id}" class="cat-tab ${state.catFilter === c.id ? 'active' : ''}" style="--cat:${c.color}"
      onclick="filterCat('${c.id}')">${c.id === 'all' ? '' : expenseCategoryIcon(c)}${esc(c.name)}</button>`).join('');
}

function cloudPlannedTotals() {
  return finance.plannedTotalsFor(state.entries, state.catFilter, cats);
}

function cloudRemInfo(e) {
  const rem = e.planned - e.actual;
  return {
    // у траты вне плана весь факт — перерасход: красным, чтобы можно было покрыть
    cls: rem > 0 ? 'pos' : rem < 0 ? 'neg' : 'zero',
    text: e.planned > 0 || e.actual > 0 ? money(rem) : '—',
  };
}
const isFullySpent = e => e.planned > 0 && e.actual === e.planned;
const offPlan = e => e.planned === 0 && e.actual > 0;

function cloudRenderPlannedTotals() {
  const { filtered, totPlan, totActual, totRem } = plannedTotals();
  $('planned-total').textContent = filtered.length ? `потрачено ${money(totActual)} · план ${money(totPlan)}` : '';
  $('planned-foot').innerHTML = filtered.length > 1 ? `
    <div></div><div>Итого (${filtered.length})</div>
    <div class="r"><small class="planned-total-caption">План</small><span class="planned-total-value">${money(totPlan)}</span></div>
    <div class="r"><small class="planned-total-caption">Факт</small><span class="planned-total-value">${money(totActual)}</span></div>
    <div class="r ${totRem >= 0 ? 'pos' : 'neg'}"><small class="planned-total-caption">Осталось</small><span class="planned-total-value">${money(totRem)}</span></div><div></div>` : '';
  $('planned-foot').classList.toggle('hidden', filtered.length < 2);
}

function sortClosedLast(rows, isClosed) {
  return rows.sort((a, b) => Number(isClosed(a)) - Number(isClosed(b)));
}

function cloudRenderPlanned() {
  const { filtered } = plannedTotals();
  $('planned-body').innerHTML = sortClosedLast(filtered, isFullySpent).map(e => {
    const r = remInfo(e);
    const id = idArg(e.id);
    return `
    <div class="row-wrap${isFullySpent(e) ? ' is-fully-spent' : ''}">
      <div class="row r-plan" data-eid="${e.id}">
        <span class="expense-category-picker">${expenseCategoryIcon(catById(e.category))}${catDot(e.category, `cycleEntryCat(${id},this.value)`, e.name)}</span>
        <label class="name-cell">
          <input class="ci" aria-label="Название: ${esc(e.name || 'Без названия')}" title="${esc(e.name)}" data-f="name" value="${esc(e.name)}" placeholder="Название"
            oninput="this.nextElementSibling.textContent = this.value" onblur="runSaveAction(() => saveEntry(${id}))" onkeydown="enterBlur(event)">
          <span class="expense-name-display" aria-hidden="true">${esc(e.name || 'Без названия')}</span>
          <span class="badge ${offPlan(e) ? '' : 'hidden'}">вне плана</span>
        </label>
        <input class="ci r" ${padAttrs()} aria-label="План: ${esc(e.name || 'Без названия')}" data-f="planned" value="${e.planned || ''}" placeholder="0">
        <input class="ci r" ${padAttrs()} aria-label="Факт: ${esc(e.name || 'Без названия')}" data-f="actual" value="${e.actual || ''}" placeholder="0">
        <button type="button" class="rem ${r.cls}" title="Осталось: ${r.text}" aria-label="Остаток: ${esc(e.name || 'Без названия')}. ${esc(r.text)}${e.actual > e.planned ? '. Покрыть перерасход' : ''}" ${e.actual > e.planned ? '' : 'disabled'} onclick="openCover(${id})">${r.text}</button>
        ${rowActions(id, false, e.name)}
      </div>
    </div>`;
  }).join('');
  renderPlannedTotals();
  cloudRenderSpendingSummary();
}

function cloudPatchPlannedRow(eid) {
  const e = state.entries.find(x => x.id === eid);
  const row = document.querySelector(`.row[data-eid="${eid}"]`);
  if (!e || !row) return;
  const r = remInfo(e);
  const rem = row.querySelector('.rem');
  rem.className = `rem ${r.cls}`;
  rem.textContent = r.text;
  const name = row.querySelector('[data-f=name]');
  const title = e.name || 'Без названия';
  name.title = title;
  name.setAttribute('aria-label', 'Название: ' + title);
  row.querySelector('.expense-name-display').textContent = title;
  rem.title = `Осталось: ${r.text}`;
  rem.disabled = e.actual <= e.planned;
  rem.setAttribute('aria-label', `Остаток: ${e.name || 'Без названия'}. ${r.text}${rem.disabled ? '' : '. Покрыть перерасход'}`);
  row.querySelector('.expense-actions summary')?.setAttribute('aria-label','Действия: '+title);
  row.querySelector('.expense-actions .back')?.setAttribute('aria-label','В будущие покупки: '+title);
  row.querySelector('.expense-actions .del')?.setAttribute('aria-label','Удалить: '+title);
  row.querySelector('.badge').classList.toggle('hidden', !offPlan(e));
  const card = row.parentElement;
  const closed = isFullySpent(e);
  const orderChanged = card.classList.contains('is-fully-spent') !== closed;
  card.classList.toggle('is-fully-spent', closed);
  if (orderChanged) repositionPlannedCard(card);
  renderPlannedTotals();
}

function repositionPlannedCard(card) {
  const list = card.parentElement;
  const cardsById = new Map(Array.from(list.children, wrapper => [wrapper.firstElementChild.dataset.eid, wrapper]));
  // Use the rendered status of other cards, which may have saves in progress.
  const cards = plannedTotals().filtered.map(entry => cardsById.get(String(entry.id))).filter(Boolean);
  sortClosedLast(cards, wrapper => wrapper.classList.contains('is-fully-spent'));
  const before = cards[cards.indexOf(card) + 1] ?? null;
  if (card.nextElementSibling === before) return;
  const focused = document.activeElement;
  list.insertBefore(card, before);
  if (card.contains(focused)) focused.focus({ preventScroll: true });
}

async function cloudSaveEntry(eid) {
  const row = document.querySelector(`.row[data-eid="${eid}"]`);
  const idx = state.entries.findIndex(e => e.id === eid);
  if (!row || idx === -1) return;
  const cur = state.entries[idx];
  const patch = {
    name: row.querySelector('[data-f=name]').value,
    planned: num(row.querySelector('[data-f=planned]').value),
  };
  const factInp = row.querySelector('[data-f=actual]');
  const raw = factInp ? factInp.value : '';
  if (factInp) {
    const v = parseSum(raw, cur.actual);
    if (v === null) { factInp.classList.add('bad'); flash('Не понял сумму: ' + raw, true); return false; }
    factInp.classList.remove('bad');
    patch.actual = v;
  } else if (isReserve(cur)) {
    if (patch.name === cur.name && patch.planned === paymentPlan(cur)) return;
    Object.assign(patch, { actual: 0, is_reserve: false });
  } else if (isPaid(cur)) {
    patch.actual = patch.planned;   // оплаченный платёж остаётся оплаченным при правке суммы
  }
  if (Object.keys(patch).every(k => cur[k] === patch[k])) {
    if (factInp) factInp.value = cur.actual || '';
    return;
  }
  const applied = await writeEntryPatch(eid, patch);
  if (!applied) return applied;
  if (factInp && factInp.value === raw) {
    factInp.value = patch.actual || '';
  }
  renderSummary();
  if (cur.type !== 'mandatory') patchPlannedRow(eid);
  else if (isReserve(cur)) renderMandatory();
  else renderMandatoryTotal();
}

async function cycleEntryCat(eid, category) {
  const e = state.entries.find(x => x.id === eid);
  if (!e) return;
  const applied = await writeEntryPatch(eid, { category });
  if (!applied) return applied;
  if (e.type === 'planned' && state.catFilter !== 'all' && state.catFilter !== category) {
    state.catFilter = 'all';
    renderTabs();
  }
  renderAll();
  followCategoryRow('eid', eid);
  flash('Категория: ' + catById(category).name);
}

async function cloudAddEntry(type) {
  if (!state.monthId) return;
  const cat = (state.catFilter !== 'all' && type === 'planned') ? state.catFilter : defaultCat();
  const monthId = state.monthId, context = cloudContext;
  const entry = await api.createEntry({
    month_id: monthId, type, category: cat, name: '', planned: 0, actual: 0,
  });
  if (context !== cloudContext || state.monthId !== monthId) return;
  upsert(state.entries, entry);
  if (type === 'mandatory') renderMandatory(); else renderPlanned();
  const input = document.querySelector(`.row[data-eid="${entry.id}"] [data-f=name]`);
  if (input) input.focus();
}

// у будущих покупок нет факта: потраченное по строке при переносе пропадёт — спрашиваем
function cloudEntryToBacklog(eid) {
  const e = state.entries.find(x => x.id === eid);
  if (!e || !e.actual) return localEntryToBacklog(eid);
  openConfirm('Перенести в будущие покупки?',
    `По «${e.name || 'строке'}» уже потрачено ${money(e.actual)}. В списке будущих покупок факта нет, эта сумма пропадёт из спринта.`,
    'Перенести', () => localEntryToBacklog(eid));
};

// ── перерасход: покрыть из отложенных ─────────────────────
// План строки растёт до факта, источник уменьшается на ту же сумму. Перерасход до этого
// съедал «Свободно», теперь его оплачивает источник, и «Свободно» возвращается.
// Если в источнике меньше перерасхода, берём сколько есть.

let coverId = null;

function coverSources() {
  if (api.listPots) return api.listPots().map(pot => ({ id: 'pot-' + pot.id, title: pot.title, avail: pot.balance, empty: 'В кубышке нет денег' }));
  if (state.sprintLinks?.funding?.pots?.length) return []; // old aggregate source is frozen after cutover
  return [
    { id: 'saved', title: 'Из отложенных', avail: state.saved,
      empty: 'отложенных нет' },
  ];
}

function openCover(eid) {
  const e = state.entries.find(x => x.id === eid);
  if (!e || e.actual <= e.planned) return;
  if(state.sprintLinks?.funding?.pots?.length){
    const button=$('linked-pot-funding')?.querySelector('button');
    if(!button||button.parentElement.hidden){flash('Нет доступного покрытия из кубышек.',true);return;}
    button.dataset.entry=e.id;
    button.dataset.amount=Math.round((e.actual-e.planned)*100)/100;
    button.click();
    return;
  }
  coverId = eid;
  const over = e.actual - e.planned;
  $('cover-title').textContent = offPlan(e) ? `Вне плана ${money(over)}` : `Перерасход ${money(over)}`;
  $('cover-text').textContent = offPlan(e)
    ? `«${e.name || 'Строка'}»: потрачено ${money(e.actual)} без плана.`
    : `«${e.name || 'Строка'}»: план ${money(e.planned)}, факт ${money(e.actual)}.`;
  $('cover-opts').innerHTML = coverSources().map(s => {
    const amt = Math.min(over, s.avail);
    const sub = amt <= 0 ? s.empty
      : `Спишется ${money(amt)} · останется отложено ${money(s.avail - amt)} · остаток перерасхода ${money(over - amt)}`;
    return `<button type="button" class="cover-opt" ${amt <= 0 ? 'disabled' : ''} onclick="runSaveAction(() => coverFrom('${s.id}'))">
      <b>${esc(s.title)}</b><span>${sub}</span></button>`;
  }).join('');
  openModal($('cover-overlay'));
}

function closeCover() { closeModal($('cover-overlay')); coverId = null; }

async function coverFrom(src) {
  if (src.startsWith('pot-') && api.coverFromPot) {
    await api.coverFromPot(coverId, Number(src.slice(4)));
    closeCover();
    await refreshData();
    return;
  }
  if (src !== 'saved') return;
  const e = state.entries.find(x => x.id === coverId);
  if (!e) return;
  const monthId = state.monthId, context = cloudContext;
  if (api.coverOverrun) {
    await api.coverOverrun({ month_id: monthId, id: e.id, source: src });
    if (context !== cloudContext) return;
    if (coverId === e.id) closeCover();
    try { await refreshData(); } catch { flash('Записано. Не удалось перечитать данные. Обновите вручную.', true); }
    return;
  }
  closeCover();
  const s = coverSources().find(x => x.id === src);
  const amt = Math.min(e.actual - e.planned, s.avail);
  if (amt <= 0) return;

  const planned = e.planned + amt;
  const saved = state.saved - amt;
  await api.updateEntry(e.id, { planned });
  await api.updateMonth(monthId, { saved });
  if (context !== cloudContext) return;
  const row = state.allMonths.find(m => m.id === monthId);
  if (row) upsert(state.allMonths, { ...row, saved });
  if (state.monthId !== monthId) return;
  const entry = state.entries.find(row => row.id === e.id);
  if (entry) entry.planned = planned;
  state.saved = saved;
  $('saved-inp').value = saved || '';
  renderAll();
  flash(`${e.name || 'Строка'}: +${money(amt)} к плану из отложенных`);
}

// ── потратил вне плана ───────────────────────────────────────────────────────

let quickCat = null;
let quickPurchase = false;
let purchaseAttempt = null;
let quickMonthId = null;
let quickSaving = false;
let quickBlocked = false;
let cloudContext = 0;
function resetCloudContext() {
  cloudContext++;
  quickCat = quickMonthId = coverId = pad = purchaseAttempt = null;
  quickPurchase = false;
  quickSaving = quickBlocked = false;
  $('q-error').textContent = '';
  for (const id of ['q-name', 'q-sum', 'q-actual']) $(id).value = '';
}

function quickSources() {
  return [{ id: 'free', title: 'Из свободных', avail: Math.max(0, calc().free) }, ...coverSources()];
}

function populatePotSources() {
  const field = $('q-purchase-pot');
  if (!field || !api.listPots) return;
  field.innerHTML = '<option value="">Из бюджета спринта</option>' + api.listPots().map(p =>
    `<option value="${p.id}">${esc(p.title)} · ${money(p.balance)}</option>`).join('');
  field.value = '';
}

function purchaseEntry() {
  return state.entries.find(entry => entry.type === 'planned' && entry.planned > 0
    && String(entry.id) === $('q-entry').value);
}

function setQuickMode(purchase) {
  if (quickSaving) return;
  quickPurchase = !!purchaseAttempt || (purchase && !$('q-mode-purchase').disabled);
  clearQuickError();
  updateQuickSource();
  (quickPurchase ? $('q-entry') : $('q-name')).focus();
}

function updateQuickSource() {
  if ($('q-purchase-fields')) {
    $('q-new-entry').classList.toggle('hidden', quickPurchase);
    $('q-purchase-fields').classList.toggle('hidden', !quickPurchase);
    $('q-mode-purchase').setAttribute('aria-pressed', String(quickPurchase));
    $('q-mode-new').setAttribute('aria-pressed', String(!quickPurchase));
    $('q-mode-new').disabled = !!purchaseAttempt;
  }
  if (quickPurchase) {
    const entry = purchaseEntry();
    const amount = parseSum($('q-purchase-sum').value, 0);
    const left = entry ? Math.round((entry.planned - entry.actual - (amount || 0)) * 100) / 100 : 0;
    const label = left < 0 ? 'перерасход' : amount > 0 ? 'останется' : 'осталось';
    $('q-purchase-preview').textContent = purchaseAttempt ? 'Повтор подтвердит ту же покупку, не запишет её дважды.'
      : entry ? `${entry.name || 'Без названия'}${amount > 0 ? ' → +' + fmtAbs(amount) : ''} → ${label} ${fmtAbs(Math.abs(left))}` : '';
    $('q-entry').disabled = $('q-purchase-sum').disabled = quickSaving || !!purchaseAttempt;
    const potField = $('q-purchase-pot');
    const chosenPot = potField?.value && api.listPots?.().find(p => String(p.id) === potField.value);
    const shortage = chosenPot && amount > chosenPot.balance;
    if (potField) potField.disabled = quickSaving || !!purchaseAttempt;
    if (shortage && !purchaseAttempt) $('q-purchase-preview').textContent = 'Не хватает в кубышке: ' + money(amount - chosenPot.balance);
    $('q-save').disabled = quickSaving || (!purchaseAttempt && (!entry || !(amount > 0) || shortage));
    return;
  }
  const outsidePlan = $('q-offplan').checked;
  $('q-source-fields').classList.toggle('hidden', !outsidePlan);
  $('q-actual-field').classList.toggle('hidden', outsidePlan);
  $('q-sum-label').textContent = outsidePlan ? 'Сумма, ₽' : 'План, ₽';
  const source = quickSources().find(s => s.id === $('q-source').value);
  const amount = parseSum($('q-sum').value, 0);
  const shortage = source && amount > 0 ? Math.max(0, amount - source.avail) : 0;
  $('q-source-note').textContent = outsidePlan && shortage
    ? source.id === 'free' ? `Не хватает ${money(shortage)}: появится дефицит.` : `Не хватает ${money(shortage)}. Выбери другой источник.`
    : '';
  $('q-save').disabled = quickSaving || quickBlocked || (outsidePlan && (!source || (source.id !== 'free' && shortage > 0)));
}

function openQuick(outsidePlan = false, preferPurchase = false) {
  if (!state.monthId || quickSaving) return;
  quickMonthId = state.monthId;
  quickCat = state.catFilter !== 'all' ? state.catFilter : defaultCat();
  $('q-sum').value = '';
  $('q-actual').value = '';
  $('q-offplan').checked = outsidePlan;
  $('q-name').value = '';
  if (!quickBlocked) clearQuickError();
  $('q-source').innerHTML = quickSources().map(s =>
    `<option value="${s.id}" ${s.id !== 'free' && s.avail <= 0 ? 'disabled' : ''}>${esc(s.title)} · ${money(s.avail)}</option>`
  ).join('');
  $('q-source').value = 'free';
  populatePotSources();
  const entries = state.entries.filter(entry => entry.type === 'planned' && entry.planned > 0);
  const target = $('q-entry');
  if (purchaseAttempt && purchaseAttempt.monthId !== state.monthId) purchaseAttempt = null;
  target.innerHTML = '<option value="">Выберите трату</option>' + entries.map(entry =>
    `<option value="${esc(String(entry.id))}">${esc(entry.name || 'Без названия')} · ${esc(catById(entry.category)?.name || 'Без категории')} · план ${money(entry.planned)}</option>`
  ).join('');
  target.value = purchaseAttempt ? String(purchaseAttempt.id) : '';
  $('q-purchase-sum').value = purchaseAttempt?.amount || '';
  $('q-mode-purchase').disabled = !purchaseAttempt && !entries.length;
  quickPurchase = !!purchaseAttempt || (preferPurchase && entries.length > 0);
  updateQuickSource();
  renderWho();
  openModal($('sheet-overlay'));
  (purchaseAttempt ? $('q-save') : quickPurchase ? $('q-entry') : $('q-name')).focus();
}

function closeQuick() { if (!quickSaving) closeModal($('sheet-overlay')); }

function initPullToRefresh() {
  const indicator = $('pull-refresh');
  const label = $('pull-refresh-text');
  const threshold = 72;
  let start = null;
  let distance = 0;
  let refreshing = false;
  const reset = () => {
    start = null;
    distance = 0;
    delete indicator.dataset.state;
    indicator.style.removeProperty('--pull');
    label.textContent = '';
  };
  document.addEventListener('touchstart', event => {
    if (refreshing) return;
    reset();
    if (window.scrollY > 0 || event.touches.length !== 1 || activeModal() || isEditing()
      || $('app').classList.contains('hidden') || $('refresh-btn').disabled
      || event.target.closest('input,select,textarea,button,a,summary,[contenteditable]')) return;
    start = { x: event.touches[0].clientX, y: event.touches[0].clientY };
    distance = 0;
  }, { passive: true });
  document.addEventListener('touchmove', event => {
    if (!start || refreshing) return;
    if (event.touches.length !== 1 || activeModal() || window.scrollY > 0) { reset(); return; }
    const dx = event.touches[0].clientX - start.x;
    const dy = event.touches[0].clientY - start.y;
    if (dy < 0 || Math.abs(dx) > Math.abs(dy)) { reset(); return; }
    if (dy <= 8) return;
    if (event.cancelable) event.preventDefault();
    distance = Math.min(100, dy * .55);
    indicator.style.setProperty('--pull', `${distance}px`);
    indicator.dataset.state = distance >= threshold ? 'ready' : 'pulling';
    label.textContent = distance >= threshold ? 'Отпустите, чтобы обновить' : 'Потяните для обновления';
  }, { passive: false });
  document.addEventListener('touchcancel', () => { if (!refreshing) reset(); }, { passive: true });
  document.addEventListener('touchend', async event => {
    if (!start || refreshing) return;
    if (event.touches.length || activeModal() || isEditing() || window.scrollY > 0) { reset(); return; }
    start = null;
    if (distance < threshold) { reset(); return; }
    refreshing = true;
    indicator.dataset.state = 'refreshing';
    label.textContent = 'Обновляю…';
    try { await refreshData(); }
    catch { flash('Не удалось обновить. Потяните ещё раз.'); }
    finally { refreshing = false; reset(); }
  }, { passive: true });
}

function pickQuickCategory(category) {
  quickCat = category;
  for (const button of $('q-who').querySelectorAll('button')) {
    const active = button.dataset.category === category;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  }
}

function renderWho() {
  $('q-who').innerHTML = cats.map(c => `
    <button type="button" data-category="${esc(c.id)}" aria-pressed="${quickCat === c.id}" class="cat-tab ${quickCat === c.id ? 'active' : ''}" style="--cat:${c.color}"
      onclick="pickQuickCategory('${c.id}')">${esc(c.name)}</button>`).join('');
}

function quickAmountError(id, message) {
  $(id).setAttribute('aria-invalid', 'true');
  $('q-error').textContent = message;
  $(id).focus();
  return false;
}

function clearQuickError() {
  $('q-error').textContent = '';
  for (const id of ['q-sum', 'q-actual']) $(id).removeAttribute('aria-invalid');
}

async function savePurchase() {
  const context = cloudContext, monthId = quickMonthId;
  const entry = purchaseEntry();
  const amount = parseSum($('q-purchase-sum').value, 0);
  const selectedPot = $('q-purchase-pot')?.value;
  const pot = selectedPot && api.listPots?.().find(p => String(p.id) === selectedPot);
  if (!purchaseAttempt && (!entry || !(amount > 0) || (pot && amount > pot.balance))) return false;
  const attempt = purchaseAttempt ||= {
    id: entry.id, monthId, amount, revision: entry.revision,
    actual: Math.round((entry.actual + amount) * 100) / 100,
  };
  quickSaving = true;
  clearQuickError();
  $('quick-title').focus();
  updateQuickSource();
  try {
    if (selectedPot && api.payFromPot) await api.payFromPot(attempt.id, Number(selectedPot), attempt.amount);
    else await api.updateEntry(attempt.id, { actual: attempt.actual }, attempt.revision);
    if (context !== cloudContext) return false;
    purchaseAttempt = null;
    quickSaving = false;
    closeQuick();
    try { await refreshData(); } catch { flash('Покупка записана. Обновите данные вручную.', true); }
  } catch (error) {
    if (context !== cloudContext) return false;
    // Keep the exact absolute amount and revision for an idempotent retry
    // when the response was lost. Never rebase an uncertain purchase.
    if (error.code && !String(error.code).startsWith('PGRST')) {
      purchaseAttempt = null;
      if (['40001', 'PT409'].includes(error.code)) {
        try {
          await refreshData();
          if (context !== cloudContext) return false;
          $('q-error').textContent = 'Трата изменилась. Проверьте новый остаток и подтвердите покупку ещё раз.';
        } catch { $('q-error').textContent = error.message; }
      } else $('q-error').textContent = error.message;
    } else {
      $('q-error').textContent = 'Сохранение не подтверждено. Повторите запись той же покупки.';
    }
    return false;
  } finally {
    if (context === cloudContext) {
      quickSaving = false;
      updateQuickSource();
      if (!$('sheet-overlay').classList.contains('hidden') && !$('q-save').disabled) $('q-save').focus();
    }
  }
}

async function saveQuick(ev) {
  ev.preventDefault();
  if (quickSaving || quickBlocked) return;
  if (!quickMonthId || state.monthId !== quickMonthId) { closeQuick(); return; }
  if (quickPurchase) return savePurchase();
  const outsidePlan = $('q-offplan').checked;
  const v = parseSum($('q-sum').value, 0);
  const actual = outsidePlan ? v : parseSum($('q-actual').value, 0);
  clearQuickError();
  if (v === null || v < 0 || (v === 0 && actual === 0)) return quickAmountError('q-sum',
    outsidePlan ? 'Введите сумму больше 0.' : 'Укажите сумму плана или факта больше 0.');
  if (actual === null || actual < 0) return quickAmountError('q-actual', 'Введите корректную сумму факта.');
  const source = outsidePlan ? quickSources().find(s => s.id === $('q-source').value) : { id: 'free' };
  if (!source || (source.id !== 'free' && source.avail < v)) { updateQuickSource(); return; }
  const monthId = quickMonthId;
  $('quick-title').focus();
  const name = $('q-name').value.trim() || 'Без названия';
  const ex = outsidePlan && state.entries.find(e => e.type === 'planned' && e.category === quickCat
    && e.name.trim().toLowerCase() === name.toLowerCase());
  const category = quickCat;
  const patch = outsidePlan ? { planned: (ex ? used(ex) : 0) + v, actual: (ex ? ex.actual : 0) + v } : { planned: v, actual };
  if (api.quickExpense) {
    const context = cloudContext;
    quickSaving = true; updateQuickSource();
    try {
      if (outsidePlan) await api.quickExpense({ month_id: monthId, source: source.id, amount: v, ...(ex ? { id: ex.id } : { category, name }) });
      else await api.createEntry({ month_id: monthId, type: 'planned', category, name, planned: v, actual, is_reserve: false });
      if (context !== cloudContext) return false;
      quickSaving = false; closeQuick();
      try { await refreshData(); } catch { flash('Записано. Не удалось перечитать данные. Обновите вручную.', true); }
      return;
    } catch (error) { if (context === cloudContext) $('q-error').textContent = error.message || 'Не удалось записать расход. Повторите попытку.'; return false; }
    finally {
      if (context === cloudContext) {
        quickSaving = false; updateQuickSource();
        if (!$('sheet-overlay').classList.contains('hidden') && !$('q-save').disabled) $('q-save').focus();
      }
    }
  }
  const before = state.saved;
  const after = before - v;
  const writeSource = value => api.updateMonth(monthId, { saved: value });
  const applySource = (value = after) => {
    const row = state.allMonths.find(m => m.id === monthId);
    if (row) upsert(state.allMonths, { ...row, saved: value });
    if (state.monthId === monthId) { state.saved = value; $('saved-inp').value = value || ''; }
  };
  const controls = [...$('sheet-overlay').querySelectorAll('input, select, button')];
  quickSaving = true;
  controls.forEach(el => { el.disabled = true; });
  $('q-error').textContent = '';
  let debited = false;
  let saved = false;
  let entry;
  try {
    if (source.id !== 'free') { await writeSource(after); debited = true; }
    if (ex) {
      await api.updateEntry(ex.id, patch);
      entry = { ...ex, ...patch };
    } else {
      entry = await api.createEntry({ month_id: monthId, type: 'planned', category, name, ...patch });
    }
    saved = true;
  } catch {
    let message = 'Не удалось записать расход. Попробуй ещё раз.';
    if (debited) {
      try { await writeSource(before); applySource(before); }
      catch {
        applySource();
        quickBlocked = true;
        message = 'Расход не записан, но источник уменьшен. Проверь бюджет и обнови страницу перед повтором.';
      }
    }
    if (state.monthId === monthId) renderAll();
    $('q-error').textContent = message;
  } finally {
    quickSaving = false;
    controls.forEach(el => { el.disabled = false; });
    updateQuickSource();
  }
  if (!saved) {
    ($('q-save').disabled ? $('q-error') : $('q-save')).focus();
    return false;
  }
  if (saved) {
    if (debited) applySource();
    if (state.monthId === monthId) { upsert(state.entries, entry); renderAll(); }
    closeQuick();
    flash(outsidePlan ? `Расход ${money(v)} записан` : 'Трата записана');
  }
}

function onEscape() {
  const active = activeModal();
  if (active === $('pad-overlay')) closePad();
  else if (active === $('sheet-overlay')) closeQuick();
  else if (active === $('cover-overlay')) closeCover();
}

// ── будущие покупки ───────────────────────────────────────────────────────────────────

function cloudRenderBacklog() {
  renderBacklogTotal();
  $('backlog-body').innerHTML = catSort(state.backlog).map(b => {
    const id = idArg(b.id);
    const dis = !state.monthId ? 'disabled' : '';
    return `
    <div class="row-wrap">
      <div class="row r-back" data-bid="${b.id}">
        ${catDot(b.category, `cycleBacklogCat(${id},this.value)`, b.name)}
        <input class="ci" aria-label="Название: ${esc(b.name || 'Без названия')}" data-f="name" value="${esc(b.name)}" placeholder="Название"
          onblur="runSaveAction(() => saveBacklogEntry(${id}))" onkeydown="enterBlur(event)">
        <input class="ci r" ${padAttrs()} aria-label="План: ${esc(b.name || 'Без названия')}" data-f="planned" value="${b.planned || ''}" placeholder="0">
        ${rowActions(id, true, b.name, dis)}
      </div>
    </div>`;
  }).join('');
}

async function cloudSaveBacklogEntry(bid) {
  const row = document.querySelector(`.row[data-bid="${bid}"]`);
  const item = state.backlog.find(b => b.id === bid);
  if (!row || !item) return;
  const patch = {
    name: row.querySelector('[data-f=name]').value,
    planned: num(row.querySelector('[data-f=planned]').value),
  };
  if (patch.name === item.name && patch.planned === item.planned) return;
  await api.updateBacklog(bid, patch);
  Object.assign(item, patch);
  renderBacklogTotal();
}

async function cycleBacklogCat(bid, category) {
  const item = state.backlog.find(b => b.id === bid);
  if (!item) return;
  await api.updateBacklog(bid, { category });
  item.category = category;
  renderBacklog();
  followCategoryRow('bid', bid);
}

async function cloudAddBacklogEntry() {
  const item = await api.createBacklog({ category: defaultCat(), name: '', planned: 0 });
  upsert(state.backlog, item);
  showBacklog();
  renderBacklog();
  const input = document.querySelector(`.row[data-bid="${item.id}"] [data-f=name]`);
  if (input) input.focus();
}

// ── выход с подтверждением ───────────────────────────────────────────────────

function confirmLogout() {
  openConfirm('Выйти из аккаунта?', 'Чтобы зайти снова, понадобятся почта и пароль.', 'Выйти', doLogout);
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

function installAmountPads() {
  for (const [key, title] of [['income', 'Доход'], ['saved', 'Отложено']]) {
    const input = $(key + '-inp');
    bindAmountPad(input, title, () => 'Сумма спринта', async value => {
      input.value = value || '';
      await saveMonthAmounts({ [key]: value });
    });
  }
  for (const [id, labelId] of [['q-sum', 'q-sum-label'], ['q-actual', 'q-actual-label'], ['q-purchase-sum', 'q-purchase-label']]) {
    const input = $(id);
    bindAmountPad(input, 'Новая трата', () => $(labelId).textContent, value => {
      input.value = value || '';
      updateQuickSource();
    });
  }
}

const padItem = () => pad.kind === 'entry'
  ? state.entries.find(e => e.id === pad.id)
  : state.backlog.find(b => b.id === pad.id);
function padOld() {
  if (pad.editor) return pad.old;
  const item = padItem();
  if (item?.type === 'mandatory') return paymentPlan(item);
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
  $('pad-preview').textContent = pad.expr === '' || v === null ? ''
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
  const monthId = state.monthId, context = cloudContext;
  const write = kind === 'entry' ? saveEntry(id) : saveBacklogEntry(id);
  return write.then(result => {
    if (result === false || context !== cloudContext || monthId !== state.monthId) return result;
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

function installCloudView() { setView({ renderSummary: cloudRenderSummary, renderMandatoryTotal: cloudRenderMandatoryTotal, renderMandatory: cloudRenderMandatory, renderTabs: cloudRenderTabs, plannedTotals: cloudPlannedTotals, remInfo: cloudRemInfo, renderPlannedTotals: cloudRenderPlannedTotals, renderPlanned: cloudRenderPlanned, patchPlannedRow: cloudPatchPlannedRow, saveEntry: cloudSaveEntry, addEntry: cloudAddEntry, renderBacklog: cloudRenderBacklog, saveBacklogEntry: cloudSaveBacklogEntry, addBacklogEntry: cloudAddBacklogEntry, entryToBacklog: cloudEntryToBacklog, periodChanged: setPeriodLabel, contextChanged: resetCloudContext }); }
const cloudInlineHandlers = { setPaid, cycleEntryCat, cycleBacklogCat, openCover, closeCover, coverFrom, openQuick, closeQuick, setQuickMode, updateQuickSource, saveQuick, confirmLogout, openPad, closePad, padKey, padDone, padChip, pickQuickCategory };

export { cloudInlineHandlers, setChartPalette, sumBy, used, installCloudView, money, calc, budgetBreakdown, chartShare, openCover, closeCover, openQuick, closeQuick, initPullToRefresh, renderWho, onEscape, openPad, closePad, bindAmountPad, installAmountPads, isFullySpent, sortClosedLast };
