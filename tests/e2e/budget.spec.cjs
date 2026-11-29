const { test, expect } = require('./fixtures.cjs');

async function setAmount(page, field, expression) {
  await expect(field).toHaveAttribute('inputmode', 'none');
  await field.click();
  await expect(page.locator('#pad-overlay')).toBeVisible();
  await page.keyboard.type(expression);
  await page.getByRole('button', { name: 'Сохранить сумму' }).click();
  await expect(page.locator('#pad-overlay')).toBeHidden();
}

test('cloud UI: new period, expense edit, cover overspend, move purchase', async ({ page }) => {
  await page.goto('/design/preview.html?theme=lilac');
  await expect(page.locator('#lilac-analytics-free')).not.toBeEmpty();
  await page.locator('#month-label').click();
  await page.getByRole('button', { name: 'Следующий спринт', exact: true }).click();
  await expect(page.locator('#empty-state')).toBeVisible();
  await page.locator('#copy-cb').uncheck();
  await page.getByRole('button', { name: 'Создать бюджет', exact: true }).click();
  await expect(page.locator('#empty-state')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Добавить трату', exact: true })).toBeEnabled();
  const nav = page.locator('.lilac-bottom-nav');
  const stats = page.locator('#lilac-stat-pills');
  const income = stats.getByRole('textbox', { name: 'Доход', exact: true });
  const saved = stats.getByRole('textbox', { name: 'Отложено', exact: true });
  await setAmount(page, income, '10000');
  await setAmount(page, saved, '2000');
  await expect(stats.locator('#lilac-total-remaining')).toHaveText(/8\s*000/);
  await expect(page.locator('#h-ring')).toHaveAttribute('aria-label', /Отложено: 2\s*000/);

  // The family total and newest-first history are independent of the selected sprint.
  await page.locator('#month-label').click();
  await page.getByRole('button', { name: 'Предыдущий спринт', exact: true }).click();
  await expect(income).toHaveValue('165000');
  await page.keyboard.press('Escape');
  await nav.getByRole('button', { name: 'Накопления', exact: true }).click();
  const totalSavings = page.getByRole('textbox', { name: 'Всего накоплено', exact: true });
  const history = page.locator('#lilac-savings-history li');
  await expect(totalSavings).toHaveValue(/36\s500/);
  await expect(history).toHaveCount(2);
  await expect(history.first()).toContainText(/2\s*000 ₽/);
  await expect(history.last()).toContainText(/34\s*500 ₽/);
  await setAmount(page, totalSavings, '34000');
  await expect(totalSavings).toHaveValue(/34\s000/);
  await expect(history.first()).toContainText(/2\s*000 ₽/);
  await setAmount(page, totalSavings, '+2500');
  await expect(totalSavings).toHaveValue(/36\s500/);
  await nav.getByRole('button', { name: 'Главная', exact: true }).click();
  await page.locator('#month-label').click();
  await page.getByRole('button', { name: 'Следующий спринт', exact: true }).click();
  await expect(saved).toHaveValue('2000');
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Добавить трату', exact: true }).click();
  await page.locator('#q-who').getByRole('button', { name: 'Настя', exact: true }).click();
  await page.locator('#q-name').fill('Тестовая покупка');
  await setAmount(page, page.locator('#q-sum'), '1000');
  await setAmount(page, page.locator('#q-actual'), '800');
  await page.getByRole('button', { name: 'Записать', exact: true }).click();
  await expect(page.locator('#sheet-overlay')).toBeHidden();
  await page.locator('.lilac-bottom-nav').getByRole('button', { name: 'Траты', exact: true }).click();
  const row = page.locator('#planned-body .row').filter({ has: page.getByRole('textbox', { name: 'Название: Тестовая покупка', exact: true }) });
  await expect(row.locator('.cloud-category')).toHaveValue('nastya');
  await expect(row.locator('[data-f=planned]')).toHaveValue('1000');
  await expect(row.locator('[data-f=actual]')).toHaveValue('800');
  await setAmount(page, row.locator('[data-f=actual]'), '1500');
  const card = row.locator('..');
  await expect(card).not.toHaveClass(/is-fully-spent/);
  await expect(row.locator('.rem')).toBeEnabled();
  await row.locator('.rem').click();
  await page.getByRole('button', { name: /Из отложенных/ }).click();
  await expect(row.locator('[data-f=planned]')).toHaveValue('1500');
  await expect(row.locator('[data-f=actual]')).toHaveValue('1500');
  await expect(page.locator('#saved-inp')).toHaveValue('1500');
  await expect(row.locator('.rem')).toBeDisabled();
  await expect(card).toHaveClass(/is-fully-spent/);
  await expect(card).toHaveCSS('background-color', 'rgb(244, 244, 245)');
  await expect(row.locator('[data-f=name]')).toHaveCSS('color', 'rgb(110, 110, 118)');
  await expect(row.locator('[data-f=actual]')).toHaveCSS('color', 'rgb(110, 110, 118)');

  await nav.getByRole('button', { name: 'Главная', exact: true }).click();
  const closedChart = page.getByRole('button', { name: /Тестовая покупка План.*Осталось/ });
  await expect(closedChart).toHaveClass(/is-fully-spent/);
  await expect(closedChart.locator('.lilac-bar-values')).toHaveCSS('color', 'rgb(110, 110, 118)');
  await nav.getByRole('button', { name: 'Траты', exact: true }).click();

  await row.getByRole('button', { name: 'В будущие покупки: Тестовая покупка', exact: true }).click();
  await expect(page.locator('#confirm-overlay')).toBeVisible();
  await page.locator('#confirm-ok').click();
  await expect(row).toHaveCount(0);
  await page.locator('.lilac-bottom-nav').getByRole('button', { name: 'Будущие покупки', exact: true }).click();
  await page.getByRole('button', { name: 'В спринт: Тестовая покупка', exact: true }).click();
  await expect(page.getByRole('button', { name: 'В спринт: Тестовая покупка', exact: true })).toHaveCount(0);
  await page.locator('.lilac-bottom-nav').getByRole('button', { name: 'Траты', exact: true }).click();
  await expect(row.locator('[data-f=planned]')).toHaveValue('1500');
  // The confirmation explains that backlog has no actual amount.
  await expect(row.locator('[data-f=actual]')).toHaveValue('');
  await expect(card).not.toHaveClass(/is-fully-spent/);
  await page.locator('.lilac-bottom-nav').getByRole('button', { name: 'Накопления', exact: true }).click();
  await expect(totalSavings).toHaveValue(/36\s000/);
});

function readStore(page, name) {
  return page.evaluate(store => new Promise((resolve, reject) => {
    const opening = indexedDB.open('budget-free');
    opening.onerror = () => reject(opening.error);
    opening.onsuccess = () => {
      const db = opening.result;
      const tx = db.transaction(store, 'readonly');
      const reading = tx.objectStore(store).getAll();
      tx.oncomplete = () => { db.close(); resolve(reading.result); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    };
  }), name);
}

test('cloud: clear plan labels, discoverable editor and failed entry save can retry', async ({ page }, testInfo) => {
  await page.goto('/design/preview.html?theme=lilac');
  await expect(page.locator('.lilac-overview')).toHaveCount(0);
  await expect(page.locator('#budget-disclosure')).toBeVisible();
  await expect(page.locator('#lilac-stat-pills #income-inp')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Аналитика', exact: true })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('cloud-home-desktop.png'), fullPage: true });
  await page.setViewportSize({ width: 320, height: 760 });
  await expect(page.locator('.lilac-bottom-nav').getByRole('button', { name: 'Будущие покупки', exact: true })).toBeVisible();
  await expect(page.locator('.lilac-bottom-nav').getByRole('button', { name: 'Накопления', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const homeEnd = await page.locator('main').evaluate(main => ({
    content: main.getBoundingClientRect().bottom,
    quickAdd: document.querySelector('#expense-fab').getBoundingClientRect().top,
    scrolled: scrollY > 0,
  }));
  expect(homeEnd.quickAdd - homeEnd.content).toBeGreaterThanOrEqual(0);
  if (homeEnd.scrolled) expect(homeEnd.quickAdd - homeEnd.content).toBeLessThanOrEqual(12);
  await page.screenshot({ path: testInfo.outputPath('cloud-home-mobile.png'), fullPage: true });
  await page.locator('.lilac-bottom-nav').getByRole('button', { name: 'Будущие покупки', exact: true }).click();
  await expect(page.locator('.lilac-page-title')).toHaveText('Будущие покупки');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('cloud-future-purchases-mobile.png'), fullPage: true });
  await page.locator('.lilac-bottom-nav').getByRole('button', { name: 'Главная', exact: true }).click();
  await expect(page.locator('#budget-disclosure')).toBeVisible();
  await expect(page.locator('#h-legend')).toBeVisible();
  await expect(page.locator('#lilac-stat-pills').getByText('Остаток по факту', { exact: true })).toBeVisible();
  await expect(page.locator('#lilac-total-remaining')).toHaveText(/77\s*050/);
  await expect(page.locator('#h-free')).toHaveText(/77\s*050/);
  await expect(page.locator('#lilac-stat-pills #income-inp')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(page.locator('#lilac-total-remaining')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  const amounts = await page.locator('#lilac-stat-pills :is(input,b)').evaluateAll(nodes => nodes.map(node => {
    const { y, height } = node.getBoundingClientRect();
    return { y, height };
  }));
  expect(amounts).toEqual([amounts[0], amounts[0], amounts[0], amounts[0]]);
  await expect(page.locator('#budget-disclosure + #lilac-stat-pills')).toBeVisible();
  const metricStyles = await page.locator('#lilac-stat-pills :is(input,b)').evaluateAll(amounts =>
    amounts.map(amount => {
      const style = getComputedStyle(amount);
      return [style.fontFamily, style.fontSize, style.fontWeight, style.color, style.fontVariantNumeric];
    }));
  expect(metricStyles).toHaveLength(4);
  expect(metricStyles.every(style => JSON.stringify(style) === JSON.stringify(metricStyles[0]))).toBe(true);
  const tiles = page.locator('#lilac-plan-tiles .lilac-plan-tile');
  await expect(tiles.first()).toContainText(/42\s*800.*30\s*300.*12\s*500/);
  await expect(tiles.last()).toContainText(/46\s*500.*23\s*150.*23\s*350/);
  const widths = await page.locator('.lilac-analytics .lilac-plan-track i').evaluateAll(elements => elements.map(element => element.style.width));
  expect(widths).toEqual(['71%', '50%']);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const chartGeometry = await page.locator('.lilac-analytics .budget-chart').evaluate(chart => {
    const ring = chart.querySelector('.budget-donut').getBoundingClientRect();
    const legend = chart.querySelector('#h-legend').getBoundingClientRect();
    const value = chart.querySelector('.hero-val').getBoundingClientRect();
    return {
      square: Math.abs(ring.width - ring.height) < 1,
      separated: ring.left >= legend.right,
      valueInside: value.left >= ring.left && value.right <= ring.right,
      width: ring.width,
    };
  });
  expect(chartGeometry).toEqual({ square: true, separated: true, valueInside: true, width: expect.any(Number) });
  expect(chartGeometry.width).toBeGreaterThanOrEqual(130);
  await page.screenshot({ path: testInfo.outputPath('cloud-analytics-mobile.png'), fullPage: true });
  await page.locator('.lilac-bottom-nav').getByRole('button', { name: 'Траты', exact: true }).click();
  await expect(page.getByText('Как вводить суммы', { exact: true })).toHaveCount(0);
  await expect(page.locator('#planned-body .rem:not(:disabled)').first()).toBeVisible();
  await expect(page.locator('#planned-body .cover-action-label')).toHaveCount(0);
  const actual = page.locator('#planned-body [data-f=actual]').first();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await expect(page.locator('.lilac-bottom-nav')).toHaveCSS('bottom', '8px');
  await expect(page.locator('#expense-fab')).toHaveCSS('bottom', '98px');
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(actual).toHaveCSS('min-height', '44px');
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 760 });
    const widths = await page.locator('#planned-body .r-plan').first().evaluate(row => {
      const name = row.querySelector('[data-f=name]');
      const amounts = [...row.querySelectorAll('[data-f=planned], [data-f=actual]')];
      const fields = [name, ...amounts];
      const original = fields.map(field => field.value);
      const measure = field => {
        const style = getComputedStyle(field);
        const text = document.createElement('span');
        text.style.cssText = 'position:absolute;visibility:hidden;white-space:pre';
        text.style.fontFamily = style.fontFamily;
        text.style.fontSize = style.fontSize;
        text.style.fontWeight = style.fontWeight;
        text.style.fontVariantNumeric = style.fontVariantNumeric;
        text.textContent = field.value;
        document.body.append(text);
        const available = field.getBoundingClientRect().width - parseFloat(style.borderLeftWidth) -
          parseFloat(style.borderRightWidth) - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        const fits = text.getBoundingClientRect().width <= available;
        text.remove();
        return { fits, width: field.clientWidth, align: style.textAlign };
      };
      name.value = 'Длинное название запланированной покупки';
      amounts.forEach(field => { field.value = '10000'; });
      const short = fields.map(measure);
      amounts.forEach(field => { field.value = '12345678'; });
      const long = fields.map(measure);
      const contained = row.lastElementChild.getBoundingClientRect().right <= row.getBoundingClientRect().right;
      fields.forEach((field, index) => { field.value = original[index]; });
      const [nameBox, planBox, actualBox] = fields.map(field => field.getBoundingClientRect());
      const oneLine = Math.abs(nameBox.top - planBox.top) < 1 && Math.abs(planBox.top - actualBox.top) < 1;
      return { short, long, contained, oneLine };
    });
    expect(widths.short.slice(1)).toMatchObject([{ fits: true, align: 'left' }, { fits: true, align: 'left' }]);
    expect(widths.long.slice(1)).toMatchObject([{ fits: true }, { fits: true }]);
    widths.long.slice(1).forEach((field, i) => expect(field.width).toBe(widths.short[i + 1].width));
    expect(widths.long[0].width).toBe(widths.short[0].width);
    expect(widths.long[0].fits).toBe(false);
    expect(widths.contained).toBe(true);
    expect(widths.oneLine).toBe(true);
    expect(widths.short[1].width).toBe(widths.short[2].width);
  }
  await page.setViewportSize({ width: 320, height: 760 });
  const remove = page.getByRole('button', { name: 'Удалить: Продукты', exact: true });
  await expect(remove).toHaveCSS('min-height', '44px');
  await remove.click();
  const dialog = page.getByRole('dialog', { name: /Удалить/ });
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveCSS('overflow-y', 'auto');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('cloud-confirm-320.png') });
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(remove).toBeFocused();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.locator('#planned-foot')).toHaveText(/46\s*500[\s\S]*23\s*150[\s\S]*23\s*350/);
  await controlNextWrite(page, 'updateEntry');
  const name = page.getByRole('textbox', { name: 'Название: Продукты', exact: true });
  await name.fill('Продукты после правки');
  await name.press('Tab');
  await expect(page.locator('#save-status')).toHaveText('Сохраняется');
  await expect(page.locator('#save-status')).toHaveCSS('background-color', 'rgb(238, 237, 240)');
  await page.evaluate(() => window.rejectWrite());
  await expect(page.locator('#save-status')).toHaveText('Не удалось сохранить');
  await expect(page.locator('#save-status')).toHaveCSS('background-color', 'rgb(156, 48, 74)');
  await expect(name).toHaveValue('Продукты после правки');
  await page.screenshot({ path: testInfo.outputPath('cloud-save-error.png'), fullPage: true });
  await name.focus();
  await name.press('Tab');
  await expect(page.locator('#save-status')).toHaveText('Сохранено');
  expect(await page.evaluate(() => state.entries.find(row => row.id === 21).name)).toBe('Продукты после правки');
});

// A deferred rejection exercises the real inline handler without a network or disk fault.
// The retry calls the original in-memory/IndexedDB adapter.
async function controlNextWrite(page, method) {
  await page.evaluate(method => {
    const original = api[method];
    api[method] = (...args) => {
      api[method] = original;
      return new Promise((resolve, reject) => {
        window.rejectWrite = () => reject(new Error('Test storage rejection'));
      });
    };
  }, method);
}


test('home opens the matching expense category and browser Back returns home', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 760 });
  await page.goto('/design/preview.html?theme=lilac');
  const cafe = page.getByRole('button', { name: /Кафе и рестораны.*План/ });
  await expect(cafe).toContainText(/План 6\s*000 ₽ · Факт 2\s*400 ₽ · Осталось 3\s*600 ₽/);
  await expect(page.locator('.lilac-chart-legend + #lilac-bars')).toBeVisible();
  await expect(cafe.locator('.lilac-bar-actual')).toHaveAttribute('style', 'width:40%');
  await expect(cafe.locator('.lilac-bar-left')).toHaveAttribute('style', 'width:60%');
  await page.getByRole('button', { name: 'По категориям' }).click();
  const category = page.locator('.lilac-bar').first();
  await expect(category).toContainText(/План .*Факт/);
  const name = await category.locator('.lilac-bar-name').textContent();
  await category.click();
  await expect(page.locator('#cat-tabs .cat-tab.active')).toHaveText(name);
  await page.goBack();
  await expect(page.locator('.lilac-page-title')).toHaveText('Бюджет');
});

test('the same calculator opens for amounts on narrow screens', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 320, height: 760 });
  await page.goto('/design/preview.html?theme=lilac');
  await expect(page.locator('input[type=number],input[inputmode=decimal],input[inputmode=tel]')).toHaveCount(0);
  const nav = page.locator('.lilac-bottom-nav');
  for (const [tab, selector] of [
    ['Обязательные платежи', '#mandatory-body [data-f=planned]'],
    ['Траты', '#planned-body [data-f=planned]'],
    ['Будущие покупки', '#backlog-body [data-f=planned]'],
  ]) {
    await nav.getByRole('button', { name: tab, exact: true }).click();
    const field = page.locator(selector).first();
    await field.focus();
    await field.press('Enter');
    await expect(page.locator('#pad-overlay')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(field).toBeFocused();
  }
  await nav.getByRole('button', { name: 'Накопления', exact: true }).click();
  await expect(page.locator('#lilac-savings-history li')).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const savingsLabel = nav.getByRole('button', { name: 'Накопления' });
  expect(await savingsLabel.evaluate(button => {
    const { left, right } = button.querySelector('span').getBoundingClientRect();
    const bounds = button.getBoundingClientRect();
    return left >= bounds.left && right <= bounds.right;
  })).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('cloud-savings-mobile.png'), fullPage: true });
  await page.getByRole('textbox', { name: 'Всего накоплено' }).click();
  const pad = page.locator('#pad-overlay');
  for (const name of ['+', '1', 'Десятичная запятая', '5']) {
    await pad.getByRole('button', { name, exact: true }).click();
  }
  await pad.getByRole('button', { name: 'Сохранить сумму' }).click();
  await expect(page.locator('#lilac-saved')).toHaveValue(/34\s501,5/);
  await expect(page.locator('#lilac-savings-history li')).toContainText(/34\s*500 ₽/);
});
