const { test, expect } = require('./fixtures.cjs');
test.setTimeout(120000);
test.beforeEach(async({page})=>{await page.clock.setFixedTime(new Date('2026-12-24T12:00:00Z'));});

async function enterAmount(page,label,number) {
  await page.getByRole('button',{name:label,exact:true}).click();
  await expect(page.locator('#pad-overlay')).toBeVisible();
  for(const key of String(number)) await page.locator('#pad-overlay').getByRole('button',{name:key,exact:true}).click();
  await page.locator('#pad-ok').click();
  await expect(page.locator('#pad-overlay')).toBeHidden();
}

for (const [theme,width] of [['ember',320],['lilac',390],['ember',1440]]) {
  test(`Кубышки: цели, спринт, расход и сверка (${theme} ${width}px)`, async ({page})=>{
    const errors=[];
    page.on('pageerror', e=>errors.push(e.message));
    await page.setViewportSize({width,height:850});
    await page.goto('/design/preview.html?pots=1&theme='+theme);
    await page.locator('#pots-home').click();
    await page.locator('.forecast-goal-disclosure>summary').click();
    const currentSummary=page.locator('#demo-current-pots .forecast-summary-current');
    await expect(currentSummary.locator('.forecast-metric span')).toHaveText(['Доход спринта','Обязательные','На жизнь','Взносы','Свободно']);
    await expect(currentSummary.locator('.forecast-metric b')).toHaveText(['165 000 ₽','42 800 ₽','46 500 ₽','52 600 ₽','23 100 ₽']);

    const card=name=>page.getByRole('button',{name:'Открыть кубышку: '+name});
    await expect(card('Машина').locator('progress')).toHaveCount(0);
    await expect(card('Стоматология')).toContainText(/58\s000/);
    await expect(card('Стоматология').locator('progress')).toHaveCount(1);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await card('Машина').click();
    await expect(page.getByText('Движения',{exact:false})).toHaveCount(0);
    await page.getByRole('button',{name:'Настройки',exact:true}).click();
    await enterAmount(page,'Фактический остаток',17000);
    await enterAmount(page,'Целевая сумма',35000);
    await page.locator('dialog input[type=date]').fill('2027-09-10');
    await page.getByRole('button',{name:'Сохранить',exact:true}).click();
    await expect(card('Машина')).toContainText(/17\s000/);
    await expect(card('Машина').locator('progress')).toHaveCount(1);
    await page.locator('.pots-sprint summary').click();
    const table=page.getByRole('table',{name:'Взносы в спринте'});
    const gift=table.getByRole('row').filter({hasText:'Подарки'});
    await expect(gift.getByRole('img',{name:'Взнос внесён'})).toBeVisible();
    if(theme==='ember') {
      for(const cell of [table.locator('thead th').first(),gift.locator('td').first()]){
        const color=await cell.evaluate(e=>getComputedStyle(e).backgroundColor);
        expect(color).toBe('rgba(0, 0, 0, 0)');
      }
    }
    await page.getByRole('button',{name:'Изменить план',exact:true}).click();
    const act=page.getByRole('button',{name:'Факт: Стоматология',exact:true});
    await enterAmount(page,'План: Стоматология',15000);
    await expect(act).toHaveText(/13\s500/);
    await page.getByRole('button',{name:'Заполнить по плану'}).click();
    await expect(act).toHaveText(/15\s000/);
    await expect(page.getByRole('button',{name:'Факт: Машина',exact:true})).toHaveText(/4\s500/);
    await enterAmount(page,'Факт: Стоматология',13500);
    await page.getByRole('button',{name:'Сохранить',exact:true}).click();
    await expect(card('Стоматология')).toContainText(/58\s000/);
    const future=page.locator('.forecast-periods>details').first();
    await future.locator('summary').click();
    const predicted=future.locator('[data-balance="2"]');
    await expect(predicted).toBeVisible();
    const previous=Number((await predicted.innerText()).replace(/[^0-9]/g,''));
    await table.getByRole('button',{name:'Внести: Стоматология'}).click();
    await enterAmount(page,'Сумма взноса',1500);
    await page.getByRole('button',{name:'Внести',exact:true}).click();
    await expect(card('Стоматология')).toContainText(/59\s500/);
    await expect.poll(async()=>Number((await predicted.innerText()).replace(/[^0-9]/g,''))).toBe(previous+1500);
    await expect(table.getByRole('row').filter({hasText:'Стоматология'}).getByRole('img',{name:'Взнос внесён'})).toBeVisible();
    await page.locator('.lilac-bottom-nav [data-page=home]').click();
    const before=await page.locator('#lilac-total-remaining').innerText();
    await page.getByRole('button',{name:'Добавить трату',exact:true}).click();
    await page.getByRole('button',{name:'Новая строка',exact:true}).click();
    await page.locator('#q-name').fill('Приём у врача');
    await page.locator('#q-offplan').check();
    await page.locator('#q-source').selectOption('pot-2');
    // The full app uses its numeric keypad. Setting the field dispatches the same input update.
    await page.locator('#q-sum').evaluate(el=>{el.value='33100';el.dispatchEvent(new Event('input',{bubbles:true}));});
    await page.locator('#q-save').click();
    await expect(page.locator('#sheet-overlay')).toHaveClass(/hidden/);
    await expect(page.locator('#h-income')).toContainText(/198\s100.*33\s100.*из накоплений/);
    await expect(page.locator('#lilac-total-remaining')).toHaveText(before);
    await page.locator('#pots-home').click();
    await expect(card('Стоматология')).toContainText(/26\s400/);
    await page.locator('.lilac-bottom-nav [data-page=planned]').click();
    await expect(page.getByText('Приём у врача',{exact:true})).toHaveCount(1);
    await page.getByRole('button',{name:'Действия: Приём у врача',exact:true}).click();
    await page.getByRole('button',{name:'Удалить: Приём у врача',exact:true}).click();
    await page.locator('#confirm-ok').click();
    await page.locator('.lilac-bottom-nav [data-page=savings]').click();
    await expect(card('Стоматология')).toContainText(/59\s500/);
    expect(errors).toEqual([]);
  });
}

test('demo uses the business date at the sprint boundary',async({page})=>{
  await page.clock.setFixedTime(new Date('2026-12-24T22:30:00Z'));
  await page.goto('/design/preview.html?pots=1&theme=ember');
  await page.locator('#pots-home').click();
  await page.locator('.forecast-goal-disclosure>summary').click();
  await page.locator('.pots-sprint>summary').click();
  const gift=page.getByRole('table',{name:'Взносы в спринте'}).getByRole('row').filter({hasText:'Подарки'});
  await expect(gift.getByRole('img',{name:'Взнос внесён'})).toBeVisible();
  await expect(page.locator('.forecast-periods>details').first().locator('summary')).toContainText('10–24 янв.');
});
