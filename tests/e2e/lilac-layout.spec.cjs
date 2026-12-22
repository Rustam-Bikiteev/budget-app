const { test, expect } = require('./fixtures.cjs');

const preview = '/design/preview.html?theme=lilac';

for (const width of [320, 390, 1440]) {
  test(`Lilac keeps the expense row on one line and focused controls visible at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(preview);

    const nav = page.locator('.lilac-bottom-nav');
    const addExpense = page.getByRole('button', { name: 'Добавить трату', exact: true });
    const shares = page.locator('#h-legend .chart-share');
    await expect(shares).toHaveCount(4);
    for (const share of await shares.all()) {
      await expect(share).toBeVisible();
      await expect(share).toHaveText(/\d%$/);
    }

    const fabBox = await addExpense.boundingBox();
    expect(fabBox.y).toBeGreaterThan(844 / 2);
    const navBox = await nav.boundingBox();
    if (width >= 1100) {
      expect(fabBox.x).toBeGreaterThanOrEqual(navBox.x);
      expect(fabBox.x + fabBox.width).toBeLessThanOrEqual(navBox.x + navBox.width);
      expect(fabBox.y + fabBox.height).toBeLessThanOrEqual(844);
    } else {
      expect(fabBox.y + fabBox.height).toBeLessThan(navBox.y);
      expect(fabBox.width).toBe(fabBox.height);
    }

    const expenseName = 'Оплата ремонта и дополнительных материалов для большой семейной комнаты';
    await page.evaluate(() => window.scrollTo(0, 0));
    await addExpense.click();
    await page.locator('#q-mode-new').click();
    await page.locator('#q-name').fill(expenseName);
    const mobile = width < 480;
    for (const [selector, value] of [['#q-sum', mobile ? '99999' : '99999999'], ['#q-actual', mobile ? '12345' : '12345678']]) {
      await page.locator(selector).click();
      await page.keyboard.type(value);
      await page.getByRole('button', { name: 'Сохранить сумму', exact: true }).click();
    }
    await page.getByRole('button', { name: 'Записать', exact: true }).click();
    const status = page.locator('#sync-dot.show');
    await expect(status).toBeVisible();
    expect((await status.textContent()).length).toBeLessThan(expenseName.length);
    const statusBox = await status.boundingBox();
    if (width >= 1100) expect(statusBox.y + statusBox.height).toBeLessThan(844 / 2);
    else expect(statusBox.y + statusBox.height).toBeLessThan((await nav.boundingBox()).y);

    await nav.getByRole('button', { name: 'Траты', exact: true }).click();
    const nameField = page.getByRole('textbox', { name: `Название: ${expenseName}`, exact: true });
    const row = page.locator('#planned-body .r-plan').filter({ has: nameField });
    const fullName = row.locator('.expense-name-display');
    const actions=await row.getByRole('button',{name:'Действия: '+expenseName}).boundingBox();
    expect(actions.width).toBeGreaterThanOrEqual(44);expect(actions.height).toBeGreaterThanOrEqual(44);
    await expect(fullName).toBeVisible();
    await expect(fullName).toHaveText(expenseName);
    await expect(nameField).toHaveAttribute('title', expenseName);
    await expect(row.locator('[data-f=planned]')).toHaveValue(mobile ? '99999' : '99999999');
    await expect(row.locator('[data-f=actual]')).toHaveValue(mobile ? '12345' : '12345678');
    await expect(row.locator('.rem')).toHaveText(mobile ? /87\s654/ : /87\s654\s321/);
    expect((await fullName.boundingBox()).width).toBeGreaterThanOrEqual(60);

    const layout = await row.evaluate(element => {
      const inputs = [...element.querySelectorAll('[data-f=planned], [data-f=actual]')];
      const remaining = element.querySelector('.rem');
      const name = element.querySelector('.expense-name-display');
      const center = field => {
        const { top, height } = field.getBoundingClientRect();
        return top + height / 2;
      };
      const oneLine = [...inputs, remaining].every(field => Math.abs(center(field) - center(name)) < 2);
      const inputsFit = inputs.every(input => {
        const style = getComputedStyle(input);
        const measure = document.createElement('span');
        measure.style.cssText = 'position:fixed;visibility:hidden;white-space:pre';
        measure.style.fontFamily = style.fontFamily;
        measure.style.fontSize = style.fontSize;
        measure.style.fontWeight = style.fontWeight;
        measure.style.fontVariantNumeric = style.fontVariantNumeric;
        measure.textContent = input.value;
        document.body.append(measure);
        const available = input.getBoundingClientRect().width - parseFloat(style.paddingLeft) -
          parseFloat(style.paddingRight) - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth);
        const width = measure.getBoundingClientRect().width;
        measure.remove();
        return width <= available + 0.5;
      });
      const horizontalCenter = field => {
        const { left, width } = field.getBoundingClientRect();
        return left + width / 2;
      };
      const cells = [...inputs, remaining];
      const headings = [...document.querySelectorAll('.expense-key > span')];
      const totals = [...document.querySelectorAll('#planned-foot .r')];
      return {
        headersAndTotalsAligned: (innerWidth > 480 ? [headings, totals] : [headings]).every(fields =>
          fields.length === cells.length && fields.every((field, i) =>
            Math.abs(horizontalCenter(field) - horizontalCenter(cells[i])) <= 1)),
        oneLine, inputsFit,
        remainingFits: remaining.scrollWidth <= remaining.clientWidth,
        aligned: [...inputs, remaining].every(field => getComputedStyle(field).textAlign === 'center'),
        pageFits: document.documentElement.scrollWidth <= innerWidth,
      };
    });
    expect(layout).toEqual({ headersAndTotalsAligned: true, oneLine: true, inputsFit: true, remainingFits: true, aligned: true, pageFits: true });
    await row.locator('.name-cell').click();
    await expect(nameField).toBeFocused();
    await expect(nameField).toHaveValue(expenseName);
    await row.locator('.cloud-category').focus();
    await page.keyboard.press('Tab');
    await expect(nameField).toBeFocused();
  });
}

function contrast(first, second) {
  const luminance = color => color.match(/\d+/g).slice(0, 3).map(Number).map(channel => {
    const srgb = channel / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  }).reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);
  const [light, dark] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}

test('Lilac category targets and calculator text stay distinguishable', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto(preview);
  await page.keyboard.press('Tab');
  const nav = page.locator('.lilac-bottom-nav');
  for (const button of [nav.locator('[aria-current=page]'), nav.locator('[data-page=planned]')]) {
    await button.focus();
    const colors = await button.evaluate(element => {
      const css = getComputedStyle(element);
      return { fg: css.outlineColor, bg: css.backgroundColor, width: parseFloat(css.outlineWidth) };
    });
    expect(colors.width).toBeGreaterThan(0);
    expect(contrast(colors.fg, colors.bg)).toBeGreaterThanOrEqual(3);
  }

  for (const [section, rowSelector] of [['Траты', '#planned-body'], ['Обязательные платежи', '#mandatory-body']]) {
    await nav.getByRole('button', { name: section, exact: true }).click();
    const box = await page.locator(`${rowSelector} .cloud-category`).first().boundingBox();
    expect(box.width).toBeGreaterThanOrEqual(24);
    expect(box.height).toBeGreaterThanOrEqual(24);
  }
  await nav.getByRole('button', { name: 'Траты', exact: true }).click();
  const labels = ['Рустам', 'Общие', 'Настя'];
  const paths = [];
  for (const label of labels) {
    const icon = page.locator('#cat-tabs').getByRole('button', { name: label, exact: true }).locator('img');
    await expect(icon).toBeVisible();
    paths.push(await icon.getAttribute('src'));
    await expect.poll(() => icon.evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
  }
  expect(new Set(paths).size).toBe(3);
  const target = page.locator('#planned-body .r-plan').filter({
    has: page.getByRole('textbox', { name: 'Название: Продукты', exact: true }),
  });
  const select = target.locator('.cloud-category');
  await expect(select).toHaveValue('shared');
  await select.selectOption('nastya');
  await expect(target.locator('.expense-category-picker img')).toHaveAttribute('src', paths[2]);
  await expect(select).toBeFocused();

  await nav.getByRole('button', { name: 'Обязательные платежи', exact: true }).click();
  await page.locator('#mandatory-body [data-f=planned]').first().click();
  const [foreground, background] = await page.locator('.pad-tab').evaluate(element => [
    getComputedStyle(element).color, getComputedStyle(element.parentElement).backgroundColor,
  ]);
  expect(contrast(foreground, background)).toBeGreaterThanOrEqual(4.5);
});

for (const theme of ['lilac', 'ember']) {
  test(`expense totals fit a narrow screen without overlap in ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 844 });
    await page.goto('/design/preview.html?theme=' + theme);
    await page.locator('.lilac-bottom-nav [data-page=planned]').click();
    // Two fictional entries in one filter stress the total, not the house data.
    await page.evaluate(async () => {
      await api.updateEntry(21, { planned: 620000, actual: 440000 });
      await api.updateEntry(25, { planned: 400000, actual: 274000 });
      await refreshData();
    });
    await page.getByRole('button', { name: 'Общие', exact: true }).click();
    const footer = page.locator('#planned-foot');
    await expect(footer.locator('.planned-total-caption')).toHaveText(['План', 'Факт', 'Осталось']);
    await expect(footer.locator('.planned-total-value')).toHaveText([/1\s*020\s*000 ₽/, /714\s*000 ₽/, /306\s*000 ₽/]);
    const geometry = await footer.evaluate(element => {
      const bound = element.getBoundingClientRect();
      const values = [...element.querySelectorAll('.planned-total-value')];
      const rects = values.map(value => {
        const range = document.createRange();
        range.selectNodeContents(value);
        return range.getBoundingClientRect();
      });
      return {
        compact: bound.height < 59,
        fits: rects.every((rect, i) => {
          const cell = values[i].getBoundingClientRect();
          return rect.left >= cell.left - 1 && rect.right <= cell.right + 1 && rect.right <= bound.right;
        }),
        separated: rects.slice(1).every((rect, i) => rect.left > rects[i].right),
      };
    });
    expect(geometry).toEqual({ compact: true, fits: true, separated: true });
  });
}
