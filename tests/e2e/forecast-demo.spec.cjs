const {test,expect}=require('./fixtures.cjs');
test.setTimeout(120000);
test.beforeEach(async({page})=>{await page.clock.setFixedTime(new Date('2026-12-24T12:00:00Z'));});
for(const [theme,width] of [['ember',320],['lilac',390],['ember',1440]]) {
  test(`one six-sprint draft applies only plan, ${theme} ${width}px`,async({page})=>{
    await page.setViewportSize({width,height:820});
    await page.goto('/design/preview.html?pots=1&theme='+theme);
    await page.locator('#pots-home').click();
    const before=await page.locator('#pots-total').innerText();
    await expect(page.locator('.forecast-periods')).toBeVisible();
    const periods=page.locator('.forecast-periods>details');
    const headline=page.locator('#pots-total');
    await expect(page.getByRole('button',{name:'К кубышкам',exact:true})).toHaveCount(0);
    await expect(page.getByRole('button',{name:'План вперёд',exact:true})).toHaveCount(0);
    await expect(headline).toHaveText(before);
    await expect(page.locator('.forecast-goal-disclosure')).not.toHaveAttribute('open','');
    await page.locator('.forecast-goal-disclosure>summary').click();
    const vacation=page.getByRole('button',{name:'Открыть кубышку: Отпуск'});
    const last=periods.last();
    const predicted=last.locator('[data-balance="5"]');
    await expect(periods).toHaveCount(6);
    await expect(periods.locator('.forecast-body')).toHaveCount(0);
    await expect(vacation).toContainText(/22\s000/);
    await expect(vacation.locator('progress')).toBeVisible();
    await expect(last.locator('.forecast-period-total')).toBeHidden();
    await expect(predicted).toBeHidden();
    await last.locator('summary').click();
    await expect(last.locator('.forecast-period-total')).toBeVisible();
    await expect(predicted).toHaveText(/82\s000/);
    const edges=await last.evaluate(card=>{
      const right=el=>el.getBoundingClientRect().right;
      const amounts=[...card.querySelectorAll('.forecast-metric b')].map(el=>{const {left,right,top,bottom}=el.getBoundingClientRect();return {left,right,top,bottom};});
      const balances=[...card.querySelectorAll('[data-balance]')].map(right);
      const moves=[...card.querySelectorAll('[data-movements] button')].map(right);
      return {amounts,balances,moves};
    });
    // Metric tiles have two responsive rows: narrow screens put income/free
    // first; wide screens put income/payments/living first. Keep each row's
    // amounts aligned and non-overlapping instead of testing the old right-aligned table.
    const metricRows=width<=480?[[0,4],[1,2,3]]:[[0,1,2],[3,4]];
    for(const indices of metricRows){
      const row=indices.map(i=>edges.amounts[i]);
      expect(row.every(a=>Math.abs(a.bottom-row[0].bottom)<1)).toBe(true);
      expect(row.every((a,i)=>i===0||a.left>=row[i-1].right)).toBe(true);
    }
    expect(edges.amounts[metricRows[1][0]].top).toBeGreaterThan(edges.amounts[metricRows[0][0]].bottom);
    expect(edges.balances.every(v=>Math.abs(v-edges.balances[0])<1)).toBe(true);
    expect(edges.moves.every(v=>Math.abs(v-edges.moves[0])<1)).toBe(true);

    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await periods.first().locator('summary').click();
    const first=periods.first();
    await expect(first.locator('[data-balance="5"]')).toHaveText(/32\s000/);
    const laterContribution=await last.getByRole('button',{name:'Взнос: Отпуск'}).innerText();
    await first.getByRole('button',{name:'Редактировать: На жизнь'}).click();
    await expect(page.locator('#pad-overlay')).toBeVisible();
    await expect(first.locator('.forecast-ledger')).toBeVisible();
    await page.keyboard.type('-10000');
    await page.locator('#pad-ok').click();
    await expect(page.locator('.forecast-badge')).toHaveText('Черновик');
    await first.getByRole('button',{name:'Взнос: Отпуск',exact:true}).click();
    await page.keyboard.type('20000');
    await page.locator('#pad-ok').click();
    await expect(first.locator('[data-balance="5"]')).toHaveText(/42\s000/);
    await expect(last.getByRole('button',{name:'Взнос: Отпуск'})).toHaveText(laterContribution,{useInnerText:true});
    await expect(vacation).toContainText(/22\s000/);
    await expect(vacation.locator('progress')).toBeVisible();
    await expect(predicted).toHaveText(/92\s000/);
    await last.locator('summary').click();
    await expect(last.locator('.forecast-body')).toHaveCount(0);
    await expect(predicted).toBeHidden();
    await expect(page.locator('#pots-total')).toHaveText(before);
    await expect(page.locator('.forecast-periods')).toBeVisible();
    await expect(page.locator('.forecast-badge')).toHaveText('Черновик');
    await page.getByRole('button',{name:'Применить план',exact:true}).click();
    await page.getByRole('dialog',{name:'Применить прогноз?'}).getByRole('button',{name:'Применить',exact:true}).click();
    await expect(page.locator('.forecast-badge')).toHaveText('Действующий план');
    await expect(headline).toHaveText(before);
    const future=await page.evaluate(async ()=>(await window.api.listMonths()).filter(p=>p.forecastIncome));
    expect(future).toHaveLength(6);
    expect(future.every(p=>p.saved===0&&p.income===0)).toBe(true);
    await expect(page.locator('#pots-total')).toHaveText(before);
  });
}


test('edit per-pot expenses with several dates in one sprint and save draft',async({page})=>{
  await page.setViewportSize({width:320,height:820});
  await page.goto('/design/preview.html?pots=1&theme=ember');
  await page.locator('#pots-home').click();
  await expect(page.locator('.forecast-periods')).toBeVisible();
  const first=page.locator('.forecast-periods>details').first();
  await first.locator('summary').click();
  await first.getByRole('button',{name:'Оплата из кубышки',exact:true}).click();
  const editor=first.locator('.forecast-payment-editor');
  await editor.getByRole('combobox',{name:'Кубышка для оплаты'}).selectOption({label:'Стоматология'});
  await editor.getByRole('button',{name:'+ Оплата',exact:true}).click();
  await page.keyboard.type('3000');
  await page.locator('#pad-ok').click();
  await expect(first.getByRole('button',{name:'Траты: Стоматология',exact:true})).toHaveText(/3\s000/);
  const firstDate=editor.locator('input[type=date]').first();
  const early=await firstDate.getAttribute('min');
  await firstDate.fill(early);
  await expect(firstDate).toHaveValue(early);
  await expect(editor.getByRole('button',{name:'+ Оплата',exact:true})).toBeEnabled();
  await editor.getByRole('button',{name:'+ Оплата',exact:true}).click();
  await page.keyboard.type('4000');
  await page.locator('#pad-ok').click();
  await expect(first.getByRole('button',{name:'Траты: Стоматология',exact:true})).toHaveText(/7\s000/);
  await editor.getByRole('combobox',{name:'Кубышка для оплаты'}).selectOption({label:'Отпуск'});
  await editor.getByRole('button',{name:'+ Оплата',exact:true}).click();
  await page.keyboard.type('2000');
  await page.locator('#pad-ok').click();
  await expect(first.getByRole('button',{name:'Траты: Отпуск',exact:true})).toHaveText(/2\s000/);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await first.getByRole('button',{name:'Траты: Стоматология',exact:true}).click();
  await expect(editor.locator('[data-pay-key]')).toHaveCount(2);
  await expect(editor.locator('input[type=date]').first()).toHaveValue(early);
  await editor.getByRole('button',{name:'Удалить оплату: Стоматология'}).last().click();
  await expect(first.getByRole('button',{name:'Траты: Стоматология',exact:true})).toHaveText(/3\s000/);
});

test('single savings page shows total once and forecast range',async({page})=>{
  await page.goto('/design/preview.html?pots=1&theme=ember');
  await page.locator('#pots-home').click();
  await expect(page.locator('.forecast-periods')).toBeVisible();
  for(const width of [320,700,1440]){
    await page.setViewportSize({width,height:820});
    await expect(page.locator('#pots-total')).toBeVisible();
    await expect(page.locator('.forecast-range')).toBeVisible();
    await expect(page.getByText('Накоплено сейчас',{exact:true})).toHaveCount(0);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
});

test('forecast shows an existing balance, and an unfunded pot only in its planned sprint',async({page})=>{
  await page.goto('/design/preview.html?pots=1&theme=ember');
  await page.evaluate(async()=>{
    const {installForecastView}=await import('/ui/forecast-view.mjs?v=17');
    const {emptyForecast,forecast}=await import('/shared/forecast.mjs');
    const goals=[{id:1,title:'Без цели',balance:0,target:0},{id:2,title:'Зубы',balance:29700,target:0},
      {id:3,title:'Подушка',balance:44000,target:44000}];
    const active=emptyForecast({year:2026,month:12,half:1},goals,[{start:'2026-12-25',amount:52600}]);
    const panel=document.createElement('section');
    document.body.append(panel);
    document.querySelector('#app').hidden=true;
    const view=installForecastView({panel,request:async()=>Response.json({active,result:forecast(active,goals)}),
      flash:message=>{throw new Error(message);}});
    await view.open();
  });
  const periods=page.locator('.forecast-periods>details');
  await periods.nth(0).locator('summary').click();
  await periods.nth(1).locator('summary').click();
  const ledger=periods.nth(0).locator('.forecast-ledger');
  await expect(ledger).toContainText(/\+52\s600/);
  await expect(ledger.locator('[data-balance="1"]')).toHaveText('—');
  expect(await ledger.evaluate(el=>[...el.children].slice(0,3).map(x=>x.getBoundingClientRect().bottom)))
    .toEqual(await ledger.evaluate(el=>Array(3).fill(el.children[0].getBoundingClientRect().bottom)));
  await expect(periods.nth(1).locator('.forecast-ledger').getByText('Без цели',{exact:true})).toHaveCount(0);
});

test('forecast movements show planned deposits and pot payments, including skipped amounts',async({page})=>{
  await page.setViewportSize({width:320,height:820});
  await page.goto('/design/preview.html?pots=1&theme=ember');
  await page.evaluate(async()=>{
    const {installForecastView}=await import('/ui/forecast-view.mjs?v=17');
    const {emptyForecast,forecast}=await import('/shared/forecast.mjs');
    const goals=[{id:2,title:'Зубы',balance:20000,target:100000},{id:3,title:'Подушка',balance:44000,target:200000}];
    const active=emptyForecast({year:2026,month:12,half:1},goals);
    const first=active[0], second=active[1];
    first.income[0].amount=10000;
    first.contributions=[{id:2,amount:6000},{id:3,amount:1000}];
    first.payment={id:2,date:first.start,amount:3000};
    second.contributions=[{id:2,amount:5000}]; // only 3000 left in cash
    second.payment={id:2,date:second.start,amount:30000}; // only 23000 in the pot
    const panel=document.createElement('section');
    document.body.append(panel);
    document.querySelector('#app').hidden=true;
    const view=installForecastView({panel,request:async()=>Response.json({active,result:forecast(active,goals)}),
      flash:message=>{throw new Error(message);}});
    await view.open();
  });
  const periods=page.locator('.forecast-periods>details');
  const first=periods.nth(0), second=periods.nth(1);
  await first.locator('summary').click();
  await second.locator('summary').click();
  const movements=first.locator('[data-movements="2"]');
  await expect(first).toContainText('Движение');
  await expect(first.locator('[data-balance="2"]')).toHaveText(/23\s000/);
  await expect(movements.locator('[data-movement="contribution"]')).toHaveText(/\+6\s000/);
  await expect(movements.locator('[data-movement="payment"]')).toHaveText(/−3\s000/);
  await expect(first.locator('[data-movements="3"] [data-movement="payment"]')).toHaveCount(0);
  await expect(second.locator('[data-balance="2"]')).toHaveText(/23\s000/);
  await expect(second.locator('[data-movements="2"] [data-movement="contribution"]')).toContainText('не учтено');
  await expect(second.locator('[data-movements="2"] [data-movement="payment"]')).toContainText('не учтено');
  await expect(second.locator('dl')).toHaveCount(0);
  await expect(first.locator('.forecast-summary')).toContainText(/Свободно3\s000/);
  await expect(second.locator('.forecast-summary')).toContainText(/Дефицит-5\s000/);
  await expect(second.getByText('Остаток по прогнозу',{exact:true})).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('two repeat templates can be saved without editing the saved forecast',async({page})=>{
  await page.setViewportSize({width:390,height:820});
  await page.goto('/design/preview.html?pots=1&theme=ember');
  await page.locator('#pots-home').click();
  await expect(page.locator('.forecast-periods')).toBeVisible();
  const period=page.locator('.forecast-periods>details').last();
  await period.locator('summary').click();
  const forecast=period.locator('.forecast-period-total');
  const before=await forecast.innerText();
  for(const [half,amount] of [['10-го','49000'],['25-го','45000']]){
    await page.locator('.forecast-templates summary').click();
    await page.getByRole('button',{name:'С '+half,exact:true}).click();
    const modal=page.getByRole('dialog',{name:'Шаблон с '+half});
    await modal.getByRole('button',{name:'Второе поступление',exact:true}).click();
    await page.keyboard.type(amount);
    await page.locator('#pad-ok').click();
    await modal.getByRole('button',{name:'Сохранить шаблон'}).click();
    await expect(modal).toBeHidden();
    await expect(forecast).toHaveText(before);
    await expect(page.locator('.forecast-badge')).toHaveText('Действующий план');
  }
  await page.locator('.forecast-templates summary').click();
  await expect(page.getByRole('button',{name:'С 10-го ✓'})).toBeVisible();
  await expect(page.getByRole('button',{name:'С 25-го ✓'})).toBeVisible();
});

test('one finished sprint brings in just one unconfirmed row from a template',async({page})=>{
  await page.goto('/design/preview.html?pots=1&theme=ember&rolling=1');
  await page.locator('#pots-home').click();
  await expect(page.locator('.forecast-periods')).toBeVisible();
  const badge=page.locator('.forecast-badge');
  const periods=page.locator('.forecast-periods>details');
  await expect(badge).toHaveText('Черновик');
  await expect(periods).toHaveCount(6);
  await expect(periods.getByText('Из шаблона',{exact:true})).toHaveCount(1);
  await expect(periods.last().getByText('Из шаблона',{exact:true})).toBeVisible();
  expect(await page.evaluate(async ()=>(await window.api.listMonths()).filter(p=>p.forecastIncome).length)).toBe(6);
  await page.getByRole('button',{name:'Применить план',exact:true}).click();
  await page.getByRole('dialog',{name:'Применить прогноз?'}).getByRole('button',{name:'Применить',exact:true}).click();
  await expect(badge).toHaveText('Действующий план');
  await expect(periods.getByText('Из шаблона',{exact:true})).toHaveCount(0);
  const rows=await page.evaluate(async ()=>(await window.api.listMonths()).filter(p=>p.forecastIncome));
  expect(rows).toHaveLength(7);
  expect(rows.every(p=>p.income===0&&p.saved===0)).toBe(true);
});

test('current pot settings work on the same page as the forecast',async({page})=>{
  await page.setViewportSize({width:1024,height:820});
  await page.goto('/design/preview.html?pots=1&theme=ember');
  await page.locator('#pots-home').click();
  await expect(page.locator('.forecast-periods')).toBeVisible();
  await page.locator('.forecast-goal-disclosure>summary').click();
  const motor=page.getByRole('button',{name:'Открыть кубышку: Машина'});
  await expect(motor.locator('progress')).toHaveCount(0);
  await motor.click();
  await page.getByRole('button',{name:'Настройки',exact:true}).click();
  const settings=page.getByRole('dialog',{name:'Машина'});
  const rect=await settings.boundingBox();
  expect(Math.abs(rect.x+rect.width/2-512)).toBeLessThan(3);
  await settings.getByRole('button',{name:'Целевая сумма',exact:true}).click();
  await page.keyboard.type('90000');
  await page.locator('#pad-ok').click();
  await settings.getByLabel('Срок').fill('2027-10-10');
  await settings.getByRole('button',{name:'Сохранить',exact:true}).click();
  await expect(settings).toBeHidden();
  await expect(motor).toContainText(/Цель: 90\s000/);
  await expect(motor.locator('progress')).toHaveCount(1);
  await expect(page.locator('.forecast-periods')).toBeVisible();
  await motor.click();
  await page.getByRole('button',{name:'Настройки',exact:true}).click();
  await expect(settings.getByLabel('Срок')).toHaveValue('2027-10-10');
  await settings.getByRole('button',{name:'Сбросить цель',exact:true}).click();
  await settings.getByLabel('Срок').fill('2027-11-10');
  await settings.getByRole('button',{name:'Сохранить',exact:true}).click();
  await expect(motor).toContainText(/до 10 нояб/);
  await expect(motor.locator('progress')).toHaveCount(0);
  await motor.click();
  await page.getByRole('button',{name:'Настройки',exact:true}).click();
  await settings.getByRole('button',{name:'Сбросить цель'}).click();
  await settings.getByRole('button',{name:'Сохранить',exact:true}).click();
  await expect(motor.locator('.pots-card-meta')).toHaveCount(0);
  await expect(motor.locator('progress')).toHaveCount(0);
  await expect(page.locator('.forecast-badge')).toHaveText('Действующий план');
});

test('forecast report opens a self-contained HTML tab, with no change to the plan',async({page,context})=>{
  await page.setViewportSize({width:390,height:820});
  await page.goto('/design/preview.html?pots=1&theme=ember');
  await page.locator('#pots-home').click();
  const before=await page.locator('#pots-total').innerText();
  await expect(page.locator('.forecast-periods')).toBeVisible();
  const [report]=await Promise.all([
    context.waitForEvent('page'),
    page.getByRole('button',{name:/График накоплений и оплат/}).click()
  ]);
  await report.waitForLoadState();
  await expect(report.locator('h1')).toHaveText('Прогноз накоплений');
  await expect(report.locator('html')).toHaveAttribute('data-theme','ember');
  expect(report.url()).toMatch(/^blob:/);
  await expect(report.getByRole('img',{name:'Прогноз общей суммы накоплений по спринтам'})).toBeVisible();
  const all=report.getByRole('tab',{name:'Все',exact:true});
  const tooth=report.getByRole('tab',{name:'Стоматология',exact:true});
  await expect(all).toHaveAttribute('aria-selected','true');
  await tooth.click();
  await expect(tooth).toHaveAttribute('aria-selected','true');
  await expect(report.getByRole('img',{name:'Прогноз накоплений: Стоматология'})).toBeVisible();
  await expect(report.getByRole('tabpanel')).toHaveCount(1);
  await expect(report.getByRole('img',{name:'Прогноз общей суммы накоплений по спринтам'})).toHaveCount(0);
  await tooth.press('Home');
  await expect(all).toHaveAttribute('aria-selected','true');
  await expect(report.getByRole('img',{name:'Прогноз общей суммы накоплений по спринтам'})).toBeVisible();
  await expect(report.getByRole('img',{name:'Взносы вверх, оплаты вниз по спринтам'})).toBeVisible();
  await expect(report.getByRole('heading',{name:'Запланированные будущие оплаты'})).toBeVisible();
  await expect(report.locator('.metric').first().locator('strong')).toHaveText(before);
  await report.getByText('Подробные суммы по спринтам',{exact:true}).click();
  await expect(report.getByRole('table')).toBeVisible();
  await report.setViewportSize({width:320,height:820});
  expect(await report.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  expect(await report.locator('.compact-chart:visible').evaluateAll(nodes=>nodes.every(el=>el.scrollWidth<=el.clientWidth+1))).toBe(true);
  await tooth.click();
  await expect(report.getByRole('img',{name:'Прогноз накоплений: Стоматология'})).toBeVisible();
  expect(await report.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await expect(page.locator('.forecast-badge')).toHaveText('Действующий план');
  await report.close();
});

test('annual 2027 view has 24 sprints and an annual report with the transition balance',async({page,context})=>{
  await page.setViewportSize({width:390,height:820});
  await page.goto('/design/preview.html?pots=1&theme=ember&annual=1');
  await page.locator('#pots-home').click();
  await expect(page.locator('.forecast-periods')).toBeVisible();
  await expect(page.getByRole('button',{name:'2027',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('.forecast-templates')).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Спланировать 2027',exact:true})).toHaveCount(0);
  await expect(page.locator('.forecast-month')).toHaveCount(13); // transition + 12 months
  await expect(page.locator('.forecast-periods>details')).toHaveCount(25);
  await page.locator('.forecast-periods>details').last().locator('summary').click();
  await expect(page.locator('.forecast-periods>details').last().getByRole('button',{name:'Редактировать: Плановый доход'})).toBeVisible();
  const [report]=await Promise.all([context.waitForEvent('page'),page.getByRole('button',{name:'График',exact:true}).click()]);
  await report.waitForLoadState();
  await expect(report.locator('h1')).toHaveText('Накопления · 2027');
  await expect(report.getByText('К началу года по плану',{exact:true})).toBeVisible();
  await report.getByText('Все 24 спринта',{exact:true}).click();
  await expect(report.locator('details').filter({hasText:'Все 24 спринта'}).locator('tbody tr')).toHaveCount(24);
  await report.getByRole('tab',{name:'Стоматология',exact:true}).click();
  await expect(report.getByRole('img',{name:'Прогноз накоплений: Стоматология'})).toBeVisible();
  await report.setViewportSize({width:320,height:820});
  expect(await report.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  expect(await report.locator('.compact-chart:visible').evaluateAll(nodes=>nodes.every(el=>el.scrollWidth<=el.clientWidth+1))).toBe(true);
  await report.close();
});

for(const [theme,width] of [['ember',390],['lilac',1440]])test(`annual explicit fill keeps existing plan (${theme} ${width}px)`,async({page})=>{
  await page.setViewportSize({width,height:850});
  await page.goto('/design/preview.html?pots=1&annual=partial&theme='+theme);
  await page.locator('#pots-home').click();
  await expect(page.locator('.forecast-periods')).toBeVisible();
  await expect(page.locator('.forecast-badge')).toHaveText('Действующий план');
  await expect(page.locator('.forecast-templates')).toHaveCount(0);
  await expect(page.getByText('Из шаблона',{exact:true})).toHaveCount(0);
  const periods=page.locator('.forecast-periods>details');
  const first=periods.first(),last=periods.last();
  await first.locator('summary').click();
  const firstTotal=await first.locator('.forecast-period-total').innerText();
  await page.getByRole('button',{name:'Спланировать 2027',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Спланировать 2027'});
  const amount=dialog.getByRole('button',{name:'Первое поступление · 10-го',exact:true});
  await amount.click();await page.keyboard.type('165000');await page.locator('#pad-ok').click();
  await dialog.getByRole('button',{name:/Обязательные.*10-го/}).click();await page.keyboard.type('30000');await page.locator('#pad-ok').click();
  await dialog.getByRole('checkbox').check();
  await dialog.getByRole('button',{name:'Сохранить черновик'}).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('.forecast-badge')).toHaveText('Черновик');
  await expect(first.locator('.forecast-period-total')).toHaveText(firstTotal);
  await expect(page.getByRole('button',{name:'Спланировать 2027',exact:true})).toHaveCount(0);
  await last.locator('summary').click();
  await expect(last.locator('.forecast-period-total')).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  const before=await page.evaluate(async ()=>(await window.api.listMonths()).filter(p=>p.forecastIncome).length);
  expect(before).toBe(6);
  await page.getByRole('button',{name:'Применить план',exact:true}).click();
  await page.getByRole('dialog',{name:'Применить прогноз?'}).getByRole('button',{name:'Применить',exact:true}).click();
  await expect(page.locator('.forecast-badge')).toHaveText('Действующий план');
});

test('direct amount calculator cancels without mutating the plan',async({page})=>{
  await page.setViewportSize({width:390,height:820});
  await page.goto('/design/preview.html?pots=1&annual=1&theme=ember');
  await page.locator('#pots-home').click();
  await expect(page.locator('.forecast-periods')).toBeVisible();
  const first=page.locator('.forecast-periods>details').first();
  await first.locator('summary').click();
  const before=await first.locator('.forecast-summary').innerText();
  await first.getByRole('button',{name:'Редактировать: На жизнь'}).click();
  await expect(page.locator('#pad-overlay')).toBeVisible();
  await page.keyboard.type('12345');
  await page.keyboard.press('Escape');
  await expect(page.locator('#pad-overlay')).toBeHidden();
  await expect(first.locator('.forecast-summary')).toHaveText(before,{useInnerText:true});
  await expect(first.locator('.forecast-ledger')).toBeVisible();
  await expect(page.locator('.forecast-badge')).toHaveText('Действующий план');
});

test('income components remain independent and later sprint plans remain unchanged',async({page})=>{
  await page.setViewportSize({width:390,height:820});
  await page.goto('/design/preview.html?pots=1&annual=1&theme=ember');
  await page.locator('#pots-home').click();
  await expect(page.locator('.forecast-periods')).toBeVisible();
  const first=page.locator('.forecast-periods>details').first(), next=page.locator('.forecast-periods>details').nth(1);
  await first.locator('summary').click();await next.locator('summary').click();
  const later=await next.locator('.forecast-summary').innerText();
  await first.getByRole('button',{name:'Редактировать: Плановый доход'}).click();
  await expect(first.locator('.forecast-ledger')).toBeVisible();
  const second=await first.getByRole('button',{name:'Поступление 2',exact:true}).innerText();
  await first.getByRole('button',{name:'Поступление 1',exact:true}).click();
  await page.keyboard.type('+1000');await page.locator('#pad-ok').click();
  await expect(page.locator('.forecast-badge')).toHaveText('Черновик');
  await expect(first.getByRole('button',{name:'Поступление 2',exact:true})).toHaveText(second);
  await expect(next.locator('.forecast-summary')).toHaveText(later,{useInnerText:true});
  await first.getByRole('button',{name:'Даты операций'}).click();
  await expect(first.getByLabel('Дата: Взносы')).toBeVisible();
});

test('a rejected draft reloads the fresh revision and permits a deliberate retry',async({page})=>{
  await page.goto('/design/preview.html?pots=1&theme=ember');
  await page.locator('#pots-home').click();
  await expect(page.locator('.forecast-periods')).toBeVisible();
  await page.evaluate(async()=>{
    const {installForecastView}=await import('/ui/forecast-view.mjs?v=17');
    const {emptyForecast,forecast}=await import('/shared/forecast.mjs');
    const goals=[{id:2,title:'Тестовая кубышка',balance:1000,target:5000}];
    const active=emptyForecast({year:2026,month:12,half:2},goals);
    active[0].income[0].amount=10000;
    let revision=1, draft=null;
    const panel=document.createElement('section');
    document.querySelector('#linked-forecast').replaceWith(panel);
    panel.id='test-forecast';
    window.forecastCalls=[];
    const result=()=>({revision,active,draft,result:forecast(draft??active,goals)});
    const view=installForecastView({panel,request:async request=>{
      window.forecastCalls.push(request.method);
      if(request.method==='GET')return Response.json(result());
      const body=await request.json();
      window.forecastCalls.push(body.revision);
      if(body.revision===1){
        active[0].living.amount=2100;revision=2;
        return Response.json({error:'revision_conflict'},{status:409});
      }
      if(body.revision!==revision)throw Error('Incorrect revision');
      draft=body.plan;revision=3;
      return Response.json(result());
    },flash:()=>{}});
    await view.open();
  });
  const first=page.locator('#test-forecast .forecast-periods>details').first();
  const amount=first.getByRole('button',{name:'Редактировать: На жизнь'});
  await first.locator('summary').click();
  await amount.click();await page.keyboard.type('200');await page.locator('#pad-ok').click();
  await expect(amount).toContainText(/2\s100/);
  expect(await page.evaluate(()=>forecastCalls)).toEqual(['GET','PUT',1,'GET']);
  await amount.click();await page.keyboard.type('2300');await page.locator('#pad-ok').click();
  await expect(amount).toContainText(/2\s300/);
  await expect(page.locator('#test-forecast .forecast-badge')).toHaveText('Черновик');
  await expect(amount).toBeFocused();
  expect(await page.evaluate(()=>forecastCalls)).toEqual(['GET','PUT',1,'GET','PUT',2]);
});

test('member forecast loads old facts on year selection and returns to the current plan',async({page})=>{
  await page.goto('/design/preview.html?pots=1&theme=ember');
  await page.locator('#pots-home').click();
  await expect(page.locator('.forecast-periods')).toBeVisible();
  await page.evaluate(async()=>{
    const {installForecastView}=await import('/ui/forecast-view.mjs');
    const {createSupabaseAdapter}=await import('/storage/supabase.mjs');
    const panel=document.createElement('section');
    document.querySelector('#linked-forecast').replaceWith(panel);
    window.yearReads=[];
    const api=createSupabaseAdapter({householdId:'fixture',client:{rpc:()=>({
      setHeader(name,value){
        if(name!=='X-Budget-Year')throw Error(name);
        yearReads.push(value);
        const historyYear=value==='current'?2028:Number(value);
        return {data:{inputs:{after:{year:2028,month:1,half:1},horizonCount:23,goals:[],
          historyYear,historyYears:[2027,2028],history:[{start:historyYear+'-01-10',incomeActual:historyYear===2027?777:888}]},
          record:{revision:1,active:null,draft:null}}};
      }
    })}});
    await installForecastView({panel,request:api.forecastRequest,flash:console.error}).open();
  });
  const ledger=page.locator('.forecast-historical .forecast-ledger').first();
  await expect(ledger).toContainText('888');
  await page.locator('[data-forecast=year][data-year="2027"]').click();
  await expect(ledger).toContainText('777');
  await page.locator('[data-forecast=year][data-year="2028"]').click();
  await expect(ledger).toContainText('888');
  expect(await page.evaluate(()=>yearReads)).toEqual(['current','2027','2028']);
});
