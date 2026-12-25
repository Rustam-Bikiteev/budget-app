const { test, expect } = require('./fixtures.cjs');

for (const mobile of [false, true]) {
  test.describe(mobile ? 'mobile spending' : 'desktop spending', () => {
    test.use(mobile ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }
      : { viewport: { width: 1280, height: 800 } });
    test('category totals agree and the plan summary opens expenses', async ({ page }) => {
      await page.goto('/design/preview.html?theme=lilac');
      const nav = page.locator('.lilac-bottom-nav');
      const spending = page.locator('#spending-disclosure');
      const scope = page.locator('#h-spending-scope');
      const ring = page.locator('#h-spending-ring');
      const free = page.locator('#lilac-analytics-free');
      const choose = locator => mobile ? locator.tap() : locator.click();

      await expect(free).toHaveText(/40\s*600 ₽/);
      await choose(nav.getByRole('button', { name: 'Траты', exact: true }));
      if (!await ring.isVisible()) await choose(spending.locator('summary'));
      await expect(scope).toHaveText('Все категории');
      await expect(ring).toHaveAttribute('aria-label', /Потрачено: 23\s*150 ₽/);
      const tabs = page.locator('#cat-tabs');
      await choose(tabs.getByRole('button', { name: 'Рустам', exact: true }));
      await expect(scope).toHaveText('Рустам');
      await expect(page.locator('#planned-total')).toContainText(/потрачено 6\s*500 ₽/);
      await expect(ring).toHaveAttribute('aria-label', /Потрачено: 6\s*500 ₽/);
      await expect(page.locator('#h-left')).toHaveText(/3\s*600 ₽/);
      await choose(tabs.getByRole('button', { name: 'Все', exact: true }));
      await expect(scope).toHaveText('Все категории');
      await expect(ring).toHaveAttribute('aria-label', /Потрачено: 23\s*150 ₽/);
      await choose(nav.getByRole('button', { name: 'Главная', exact: true }));
      await expect(free).toHaveText(/40\s*600 ₽/);

      const plan = page.getByRole('button', { name: /Запланировано.*46\s*500/ });
      await expect(plan.locator('.lilac-plan-track')).toBeVisible();
      if (mobile) await plan.tap();
      else await plan.press('Enter');
      await expect(page.locator('.lilac-page-title')).toHaveText('Траты');
      await expect(ring).toHaveAttribute('aria-label', /Потрачено: 23\s*150 ₽/);
    });
  });
}

async function setAmount(page, field, expression) {
  await expect(field).toHaveAttribute('inputmode', 'none');
  await field.click();
  await expect(page.locator('#pad-overlay')).toBeVisible();
  await page.keyboard.type(expression);
  await page.getByRole('button', { name: 'Сохранить сумму' }).click();
  await expect(page.locator('#pad-overlay')).toBeHidden();
}

for (const theme of ['ember', 'lilac']) {
  test(`free balance indicates surplus, deficit and zero (${theme})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/design/preview.html?theme=${theme}`);
    const card = page.locator('.lilac-available');
    const income = page.getByRole('textbox', { name: 'Доход', exact: true });
    const colorSchemes = new Set();
    for (const [amount, balance, label, value] of [
      ['133800', 'positive', 'Свободно до выплаты', '+9 400 ₽'],
      ['115000', 'negative', 'Не хватает до выплаты', '−9 400 ₽'],
      ['124400', 'zero', 'Всё распределено', '0 ₽'],
    ]) {
      await page.setViewportSize({ width: 1440, height: 900 });
      await setAmount(page, income, amount);
      await expect(card).toHaveAttribute('data-balance', balance);
      await expect(card.locator('#lilac-available-label')).toHaveText(label);
      await expect(card.locator('#lilac-analytics-free')).toHaveText(value);
      colorSchemes.add(await card.evaluate(el => getComputedStyle(el).background));
      await card.screenshot({path:testInfo.outputPath(`desktop-${balance}.png`)});
      await page.setViewportSize({ width: 320, height: 740 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await card.screenshot({path:testInfo.outputPath(`mobile-${balance}.png`)});
    }
    expect(colorSchemes.size).toBe(3);
  });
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
  await page.locator('#q-mode-new').click();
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

  await row.getByRole('button', { name: 'Действия: Тестовая покупка', exact: true }).click();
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

test('closed expenses follow open ones with and without filters', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/design/preview.html?theme=lilac');
  const nav = page.locator('.lilac-bottom-nav');
  const rowNames = page.locator('#planned-body .expense-name-display');
  const [groceries, cafe, personal, transport, weekend] = [
    'Продукты', 'Кафе и рестораны', 'Личные покупки', 'Транспорт', 'Выходные вместе',
  ];
  const actual = name => page.getByRole('textbox', { name: `Факт: ${name}`, exact: true });

  await nav.getByRole('button', { name: 'Траты', exact: true }).click();
  await expect(rowNames).toHaveText([cafe, transport, groceries, weekend, personal]);

  await setAmount(page, actual(groceries), '18000');
  await expect(rowNames).toHaveText([cafe, transport, weekend, personal, groceries]);
  await expect(actual(groceries)).toBeFocused();
  await page.getByRole('button', { name: 'Общие', exact: true }).click();
  await expect(rowNames).toHaveText([weekend, groceries]);
  await setAmount(page, actual(weekend), '7000');
  await expect(rowNames).toHaveText([groceries, weekend]);
  await setAmount(page, actual(weekend), '7500');
  await expect(rowNames).toHaveText([weekend, groceries]);
  await page.getByRole('button', { name: 'Все', exact: true }).click();
  await expect(rowNames).toHaveText([cafe, transport, weekend, personal, groceries]);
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
    nav: document.querySelector('.lilac-bottom-nav').getBoundingClientRect().top,
  }));
  expect(homeEnd.nav).toBeGreaterThanOrEqual(homeEnd.content);
  await expect(page.locator('#expense-fab')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('cloud-home-mobile.png'), fullPage: true });
  await page.locator('.lilac-bottom-nav').getByRole('button', { name: 'Будущие покупки', exact: true }).click();
  await expect(page.locator('.lilac-page-title')).toHaveText('Будущие покупки');
  const purchases = page.locator('.backlog-toggle');
  await expect(purchases).toHaveAttribute('aria-expanded', 'true');
  await purchases.press('Space');
  await expect(purchases).toBeFocused();
  await expect(page.locator('#backlog-content')).toBeHidden();
  await purchases.press('Enter');
  await expect(page.locator('#backlog-content')).toBeVisible();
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
  expect(amounts).toEqual([amounts[0], amounts[0], amounts[0]]);
  await expect(page.locator('.lilac-available + #lilac-stat-pills + #lilac-plan-tiles + #budget-disclosure')).toBeVisible();
  await expect(page.locator('#lilac-analytics-free')).toHaveText(/40\s*600/);
  await expect(page.locator('#h-legend .chart-share').first()).toBeVisible();
  const metricStyles = await page.locator('#lilac-stat-pills :is(input,b)').evaluateAll(amounts =>
    amounts.map(amount => {
      const style = getComputedStyle(amount);
      return [style.fontFamily, style.fontSize, style.fontWeight, style.color, style.fontVariantNumeric];
    }));
  expect(metricStyles).toHaveLength(3);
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
  await expect(page.locator('#expense-fab')).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(actual).toHaveCSS('min-height', '44px');
  await page.setViewportSize({ width: 320, height: 760 });
  await page.getByRole('button', { name: 'Действия: Продукты', exact: true }).click();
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
  await expect(name.locator('..').locator('.expense-name-display')).toHaveText('Продукты после правки');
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


test('home omits per-expense charts and Back returns from expenses', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 760 });
  for (const theme of ['lilac', 'ember']) {
    await page.goto('/design/preview.html?theme=' + theme);
    await expect(page.locator('#lilac-bars')).toHaveCount(0);
    await expect(page.locator('#lilac-analytics-free')).toHaveText(/40\s*600 ₽/);
    await expect(page.locator('#lilac-total-remaining')).toHaveText(/77\s*050 ₽/);
    await page.getByRole('button', { name: /Запланировано.*46\s*500/ }).click();
    await expect(page.locator('#planned-body .expense-name-display').first()).toBeVisible();
    await page.goBack();
    await expect(page.locator('.lilac-page-title')).toHaveText('Бюджет');
  }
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
  for (const name of ['+', '1', '000']) {
    await pad.getByRole('button', { name, exact: true }).click();
  }
  await pad.getByRole('button', { name: 'Сохранить сумму' }).click();
  await expect(page.locator('#lilac-saved')).toHaveValue(/35\s500/);
  await expect(page.locator('#lilac-savings-history li')).toContainText(/34\s*500 ₽/);
});

test('quick expense validates amounts and Back preserves a pending draft', async ({ page }) => {
  await page.goto('/design/preview.html?theme=lilac');
  const fab = page.getByRole('button', { name: 'Добавить трату', exact: true });
  const status = page.locator('#save-status');
  const save = page.getByRole('button', { name: 'Записать', exact: true });
  const sheet = page.getByRole('dialog', { name: 'Новая трата', exact: true });
  await expect(status).toBeEmpty();
  await fab.click();
  await page.locator('#q-mode-new').click();
  await page.getByLabel('Вне плана').check();
  await save.click();
  await expect(page.locator('#q-error')).toHaveText('Введите сумму больше 0.');
  await expect(page.locator('#q-sum')).toBeFocused();
  await expect(status).toHaveText('Не удалось сохранить');

  const name = page.locator('#q-name');
  await name.fill('Проверка повтора');
  await setAmount(page, page.locator('#q-sum'), '200');
  await controlNextWrite(page, 'createEntry');
  await save.click();
  await expect(status).toHaveText('Сохраняется');
  await page.goBack();
  await expect(sheet).toBeVisible();
  await expect(page.locator('.lilac-page-title')).toHaveText('Бюджет');
  await page.evaluate(() => window.rejectWrite());
  await expect(page.locator('#q-error')).toContainText('Попробуй ещё раз');
  await expect(name).toHaveValue('Проверка повтора');
  await expect(save).toBeFocused();
  await save.press('Enter');
  await expect(sheet).toBeHidden();
  await expect(status).toHaveText('Сохранено');
  expect(await page.evaluate(() => state.entries.filter(row => row.name === 'Проверка повтора').length)).toBe(1);
});

test('spending keeps row amounts without bars and can cover an overrun', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const theme of ['lilac', 'ember']) {
    await page.goto('/design/preview.html?theme=' + theme);
    await setAmount(page, page.locator('#saved-inp'), '100');
    await page.locator('.lilac-bottom-nav').getByRole('button', { name: 'Траты', exact: true }).click();
    const rows = page.locator('#planned-body');
    const overrun = page.getByRole('button', { name: /Остаток: Транспорт/ });
    await expect(rows.locator('.entry-progress')).toHaveCount(0);
    await expect(page.getByRole('textbox', { name: 'План: Транспорт' })).toHaveValue('3500');
    await expect(page.getByRole('textbox', { name: 'Факт: Транспорт' })).toHaveValue('4100');
    await expect(overrun).toHaveText(/−600/);
    await expect(overrun).toHaveClass(/neg/);
    await overrun.click();
    const cover = page.getByRole('button', { name: /Из отложенных/ });
    await expect(cover).toContainText(/Спишется 100 ₽.*останется отложено 0 ₽.*остаток перерасхода 500 ₽/);
    await cover.click();
    await expect(overrun).toHaveText(/−500/);
    await expect(rows.locator('.entry-progress')).toHaveCount(0);
  }
});

test.describe('touch amount entry without zoom or sticky focus', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test('tap opens calculator without focusing amount; keyboard still restores focus', async ({ page }) => {
    await page.goto('/design/preview.html?theme=ember');
    await expect(page.locator('meta[name=viewport]')).toHaveAttribute('content', /maximum-scale=1, user-scalable=no/);
    await page.locator('.lilac-bottom-nav [data-page=planned]').tap();
    const touch=await page.evaluate(()=>({
      action:getComputedStyle(document.documentElement).touchAction,
      gestureBlocked:!document.dispatchEvent(new Event('gesturestart',{cancelable:true})),
      scale:visualViewport.scale
    }));
    expect(touch).toEqual({action:'pan-x pan-y',gestureBlocked:true,scale:1});
    const field=page.locator('#planned-body [data-f=actual]').first();
    await expect(field).toBeVisible();
    await field.evaluate(el=>{
      window.amountFocusCount=0;
      el.addEventListener('focus',()=>window.amountFocusCount++);
    });
    await field.tap();
    await expect(page.locator('#pad-overlay')).toBeVisible();
    await expect(field).not.toBeFocused();
    expect(await page.evaluate(()=>window.amountFocusCount)).toBe(0);
    await page.getByRole('button',{name:'Закрыть ввод суммы'}).tap();
    await expect(field).not.toBeFocused();
    await expect(field).toHaveCSS('outline-style','none');
    await field.tap();
    await page.getByRole('button',{name:'+',exact:true}).tap();
    await page.getByRole('button',{name:'1',exact:true}).tap();
    await page.getByRole('button',{name:'Сохранить сумму'}).tap();
    await expect(page.locator('#pad-overlay')).toBeHidden();
    await expect(field).not.toBeFocused();
    expect(await page.evaluate(()=>visualViewport.scale)).toBe(1);

    // Touchscreen devices with a physical keyboard keep keyboard focus.
    await field.focus();
    await field.press('Enter');
    await expect(page.locator('#pad-overlay')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(field).toBeFocused();
    await expect(field).toHaveCSS('outline-style','none');

    await page.getByRole('button',{name:'Добавить трату',exact:true}).tap();
    await page.locator('#q-mode-new').tap();
    const name=page.locator('#q-name');
    expect(await name.evaluate(el=>parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
    const sum=page.locator('#q-sum');
    await sum.tap();
    await expect(page.locator('#pad-overlay')).toBeVisible();
    await page.getByRole('button',{name:'2',exact:true}).tap();
    await page.getByRole('button',{name:'Сохранить сумму'}).tap();
    await expect(sum).toHaveValue('2');
    await expect(sum).not.toBeFocused();
    expect(await page.evaluate(()=>visualViewport.scale)).toBe(1);
  });
});
