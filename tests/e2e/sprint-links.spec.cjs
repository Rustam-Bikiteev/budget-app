const {test,expect}=require('./fixtures.cjs');
const {postgrestFixture}=require('../supabase-fixture.cjs');
const {cloudSdkFixture}=require('./cloud-fixture.cjs');
const {businessDate,initialPeriod,shiftPeriod,periodRange}=require('../../shared/domain.mjs');
const house='00000000-0000-0000-0000-000000000010', user='00000000-0000-0000-0000-000000000001';
const date=d=>[d.getFullYear(),d.getMonth()+1,d.getDate()].map((n,i)=>String(n).padStart(i?2:4,'0')).join('-');

test('forecast-only future sprint and funding of an existing expense, no second purchase',async({page})=>{
  test.setTimeout(90000);
  const current=initialPeriod(businessDate(new Date()),'cloud'), next=shiftPeriod(current,1);
  const bounds=periodRange(next.year,next.month,next.half);
  const household={id:house,name:'Тестовая семья',role:'owner',revision:1,
    settings:{categories:[{id:'general',name:'Общие',color:'#64748b',default:true}]},members:[{user_id:user,role:'owner'}]};
  const month={id:1,...current,income:10000,saved:0,transferred:null,household_id:house,revision:1};
  const item={id:21,month_id:1,household_id:house,type:'planned',category:'general',planned:3000,actual:3000,name:'Стоматолог',revision:1};
  const projection={revision:2,periodStart:date(bounds.start),periodEnd:date(bounds.end),
    plannedIncome:25000,mandatoryPlan:7000,livingPlan:10000,potTargets:[{id:1,amount:1500}],paymentForecast:null};
  const config={households:[household],details:{[house]:household},session:{user:{id:user,email:'tester@example.invalid'}},
    tables:{months:[month],entries:[item],backlog:[]},forecasts:{[house]:{[projection.periodStart]:projection}},
    contributions:{[house]:{1:{actual:0,contributions:[]}}},potFunding:{[house]:{1:{pots:[{id:1,title:'Без цели',balance:4500}],funding:0,fundings:[]}}}};
  await page.route('**/vendor/supabase-js/*/supabase.js', route=>route.fulfill({
    contentType:'text/javascript',
    body:`window.supabase={createClient(){return (${cloudSdkFixture.toString()})(${postgrestFixture.toString()},${JSON.stringify(config)})}};`,
  }));
  await page.setViewportSize({width:390,height:840});
  await page.goto('/');
  const balance=page.locator('#lilac-total-remaining');
  await expect(balance).toHaveText(/7\s000/);
  const savedLink=page.getByRole('button',{name:/^Отложено:.*Открыть накопления/});
  await expect(savedLink.locator('b')).toHaveCSS('font-size',await balance.evaluate(el=>getComputedStyle(el).fontSize));
  await expect(savedLink.locator('b')).toHaveCSS('font-weight',await balance.evaluate(el=>getComputedStyle(el).fontWeight));
  await savedLink.click();
  await expect(page.locator('.forecast-goal-disclosure')).toHaveAttribute('open','');
  await expect(page.getByText('Всего накоплено',{exact:true})).toHaveCount(2);
  await expect(page.locator('.lilac-asset.lilac-savings')).toBeHidden();
  await expect(page.locator('#linked-savings')).toContainText('Всего накоплено');
  await expect(page.locator('.linked-sprint-status')).toHaveCount(0);
  const currentSummary=page.locator('#linked-savings .forecast-summary-current');
  await expect(currentSummary.locator('.forecast-metric span')).toHaveText(['Доход','Платежи','На жизнь','Взносы','Свободно']);
  await expect(currentSummary.locator('.forecast-metric b')).toHaveText(['10 000 ₽','0 ₽','3 000 ₽','0 ₽','7 000 ₽']);

  await expect(page.locator('.linked-pot-sprint')).toHaveCount(0);
  await page.getByRole('button',{name:'Открыть кубышку: Без цели',exact:true}).click();
  const settings=page.getByRole('dialog',{name:'Без цели'});
  if(!(await settings.getByRole('button',{name:'Целевая сумма'}).isVisible())) await settings.locator('summary').filter({hasText:'Общая цель'}).click();
  await expect(settings.getByLabel('Название')).toHaveValue('Без цели');
  await expect(settings.getByText('Целевая сумма',{exact:true})).toBeVisible();
  const rect=await settings.boundingBox();
  expect(Math.abs(rect.x+rect.width/2-195)).toBeLessThan(3);
  await settings.getByLabel('Название').fill('Зубы');
  await settings.getByLabel('Тип цели').selectOption('payments');
  await page.evaluate(({house})=>{
    const f=window.cloudTest, pot=f.potFunding[house][1].pots[0];
    pot.title='Зубы';pot.goal_mode='payments';
    f.replies.push({name:'budget_pots_goal_write',data:{goal:pot}});
  },{house});
  await settings.getByRole('button',{name:'Сохранить цель',exact:true}).click();
  await expect(page.getByRole('button',{name:'Открыть кубышку: Зубы',exact:true})).toContainText(/4\s500/);
  const rename=await page.evaluate(()=>window.cloudTest.fixture.calls.find(c=>c.rpc==='budget_pots_goal_write'));
  expect(rename.args).toMatchObject({p_house:house,p_action:'edit',p_data:{id:1,title:'Зубы',goal_mode:'payments'}});
  await page.locator('.lilac-bottom-nav [data-page=home]').click();
  await page.locator('#month-label').click();
  await page.getByRole('button',{name:'Следующий спринт',exact:true}).click();
  await expect(page.locator('#empty-state')).toBeVisible();
  const forecast=page.locator('#linked-sprint-plan');
  await forecast.locator('summary').click();
  await expect(forecast).toContainText(/25\s000/);
  await expect(forecast).toContainText(/1\s500/);
  await expect(forecast).toContainText('Плановый доход');
  await expect(forecast).toContainText('Взносы по плану');
  await expect(forecast).not.toContainText('Поступления');
  await expect(page.getByRole('button',{name:'Добавить трату',exact:true})).toBeDisabled();
  await page.locator('#month-label').click();
  await page.getByRole('button',{name:'Предыдущий спринт',exact:true}).click();
  await expect(balance).toHaveText(/7\s000/);
  await expect(forecast).toBeHidden();
  await page.keyboard.press('Escape');
  await page.locator('.lilac-bottom-nav [data-page=planned]').click();
  await page.locator('#linked-pot-funding button').click();
  const dlg=page.getByRole('dialog',{name:'Из кубышки'});
  await dlg.getByRole('button',{name:'Сумма из кубышки'}).click();
  await page.keyboard.type('2000');
  await page.locator('#pad-ok').click();
  await page.evaluate(({house})=>{
    const f=window.cloudTest;
    f.potFunding[house][1]={pots:[{id:1,title:'Зубы',balance:2500}],funding:2000,
      fundings:[{id:'00000000-0000-0000-0000-000000000099',entry_id:21,pot_id:1,amount:2000}]};
    f.fixture.tables.entries[0].revision=2;
    f.fixture.tables.months[0].revision=2;
    f.replies.push({name:'budget_pots_funding_write',data:{entry_revision:2,month_revision:2}});
  },{house});
  await dlg.getByRole('button',{name:'Покрыть',exact:true}).click();
  await expect(dlg).toBeHidden();
  await expect(page.locator('#planned-body .expense-name-display')).toHaveText(['Стоматолог']);
  await expect(page.getByRole('textbox',{name:'Факт: Стоматолог'})).toHaveValue('3000');
  await expect(balance).toHaveText(/9\s000/);
  await page.locator('.lilac-bottom-nav [data-page=savings]').click();
  await page.getByRole('button',{name:'+ Кубышка',exact:true}).click();
  const goal=page.getByRole('dialog',{name:'Новая кубышка'});
  await goal.getByLabel('Название').fill('Отпуск');
  await goal.getByRole('button',{name:'Стартовая сумма'}).click();
  await page.keyboard.type('1200');
  await page.locator('#pad-ok').click();
  await page.evaluate(({house})=>{
    const f=window.cloudTest;
    f.potFunding[house][1].pots.push({id:2,title:'Отпуск',balance:1200,opening_balance:1200,target:0,due:''});
    f.replies.push({name:'budget_pots_goal_write',data:{goal:{id:2,title:'Отпуск',balance:1200,opening_balance:1200,target:0,due:''}}});
  },{house});
  await goal.getByRole('button',{name:'Сохранить',exact:true}).click();
  await expect(page.getByRole('button',{name:'Открыть кубышку: Отпуск',exact:true})).toContainText(/1\s200/);
  const created=await page.evaluate(()=>window.cloudTest.fixture.calls.find(c=>c.rpc==='budget_pots_goal_write'&&c.args.p_action==='create'));
  expect(created.args.p_data.opening_balance).toBe(1200);
  await page.getByRole('button',{name:'Открыть кубышку: Зубы',exact:true}).click();
  const deposit=page.getByRole('dialog',{name:'Зубы'});
  await deposit.getByRole('button',{name:'Сумма взноса'}).click();
  await page.keyboard.type('500');
  await page.locator('#pad-ok').click();
  await page.evaluate(({house})=>{
    const f=window.cloudTest;
    f.potFunding[house][1].pots[0].balance=3000;
    f.contributions[house][1]={actual:500,contributions:[{id:'00000000-0000-0000-0000-000000000033',pot_id:1,amount:500}]};
    f.fixture.tables.months[0].revision=3;
    f.fixture.tables.months[0].saved=500;
    f.replies.push({name:'budget_pots_contribution_write',data:{month_revision:3,saved:500}});
  },{house});
  await deposit.getByRole('button',{name:'Внести',exact:true}).click();
  await expect(deposit).toBeHidden();
  await expect(page.getByRole('button',{name:'Открыть кубышку: Зубы',exact:true})).toContainText(/3\s000/);
  await expect(page.locator('.linked-sprint-status')).toHaveCount(0);
  await expect(page.locator('.linked-pot-sprint')).toHaveText(/Внесено вне плана: 500\s₽/);
  await expect(page.locator('.linked-contribution-progress')).toContainText(/500\s₽ · без плана/);
  await expect(page.locator('.linked-contribution-progress progress')).toHaveCount(0);
  // A historical balance adjustment is not an extra contribution or a change to the sprint.
  await page.getByRole('button',{name:'Открыть кубышку: Зубы',exact:true}).click();
  await deposit.getByText('Корректировка остатка',{exact:true}).click();
  await deposit.getByRole('button',{name:'Уже накоплено'}).click();
  await page.keyboard.type('58000');
  await page.locator('#pad-ok').click();
  await page.evaluate(({house})=>{
    const f=window.cloudTest, pot=f.potFunding[house][1].pots[0];
    pot.balance=58000;
    f.replies.push({name:'budget_pots_goal_write',data:{goal:pot,previous_balance:3000}});
  },{house});
  page.once('dialog',d=>d.accept());
  await deposit.getByRole('button',{name:'Сохранить остаток'}).click();
  await expect(deposit).toBeHidden();
  await expect(page.getByRole('button',{name:'Открыть кубышку: Зубы',exact:true})).toContainText(/58\s000/);
  const correction=await page.evaluate(()=>window.cloudTest.fixture.calls.find(c=>c.rpc==='budget_pots_goal_write'&&c.args.p_action==='adjust_balance'));
  expect(correction.args).toMatchObject({p_house:house,p_action:'adjust_balance',p_data:{id:1,expected_balance:3000,balance:58000}});
  // The starting amount is independent: 58k + (5k - 0) = 63k, no new fact.
  await page.getByRole('button',{name:'Открыть кубышку: Зубы',exact:true}).click();
  await deposit.locator('summary').filter({hasText:'Стартовая сумма'}).click();
  await expect(deposit.getByRole('button',{name:'Стартовая сумма',exact:true})).toHaveText(/0\s₽/);
  await deposit.getByRole('button',{name:'Стартовая сумма',exact:true}).click();
  await page.keyboard.type('5000');
  await page.locator('#pad-ok').click();
  await expect(deposit.locator('[data-opening-preview]')).toHaveText(/63\s000/);
  await page.evaluate(({house})=>{
    const f=window.cloudTest, pot=f.potFunding[house][1].pots[0];
    pot.balance=63000;pot.opening_balance=5000;
    f.replies.push({name:'budget_pots_goal_write',data:{goal:pot,previous_opening_balance:0,previous_balance:58000}});
  },{house});
  await deposit.getByRole('button',{name:'Сохранить стартовую сумму',exact:true}).click();
  await expect(deposit).toBeHidden();
  await expect(page.getByRole('button',{name:'Открыть кубышку: Зубы',exact:true})).toContainText(/63\s000/);
  const starting=await page.evaluate(()=>window.cloudTest.fixture.calls.find(c=>c.rpc==='budget_pots_goal_write'&&c.args.p_action==='set_opening'));
  expect(starting.args.p_data).toEqual({id:1,expected_opening_balance:0,opening_balance:5000});
  // Reset is a local input action until explicitly saved; cancellation leaves the balance unchanged.
  await page.getByRole('button',{name:'Открыть кубышку: Зубы',exact:true}).click();
  await deposit.locator('summary').filter({hasText:'Стартовая сумма'}).click();
  await expect(deposit.getByRole('button',{name:'Стартовая сумма',exact:true})).toHaveText(/5\s000/);
  // A reset changes only opening metadata; no contribution and no subtraction.
  await page.evaluate(({house})=>{
    const f=window.cloudTest,pot=f.potFunding[house][1].pots[0];
    pot.opening_balance=0;
    f.replies.push({name:'budget_pots_goal_write',data:{goal:pot,previous_opening_balance:5000,previous_balance:63000}});
  },{house});
  page.once('dialog',d=>d.accept());
  await deposit.getByRole('button',{name:'Сбросить без изменения остатка'}).click();
  await expect(deposit).toBeHidden();
  await expect(page.getByRole('button',{name:'Открыть кубышку: Зубы',exact:true})).toContainText(/63\s000/);
  const reset=await page.evaluate(()=>window.cloudTest.fixture.calls.find(c=>c.rpc==='budget_pots_goal_write'&&c.args.p_action==='reset_opening'));
  expect(reset.args.p_data).toEqual({id:1,expected_opening_balance:5000,opening_balance:0});
  await page.getByRole('button',{name:'Открыть кубышку: Зубы',exact:true}).click();
  await deposit.locator('summary').filter({hasText:'Стартовая сумма'}).click();
  await expect(deposit.getByRole('button',{name:'Стартовая сумма',exact:true})).toHaveText(/0\s₽/);
  await expect(deposit.getByRole('button',{name:'Сбросить без изменения остатка'})).toHaveCount(0);
  await deposit.getByText('Корректировка остатка',{exact:true}).click();
  await deposit.getByRole('button',{name:'Обнулить',exact:true}).click();
  await expect(deposit.getByRole('button',{name:'Уже накоплено'})).toHaveText(/0\s₽/);
  page.once('dialog',d=>d.dismiss());
  await deposit.getByRole('button',{name:'Сохранить остаток'}).click();
  await expect(deposit).toBeVisible();
  await deposit.getByRole('button',{name:'Закрыть',exact:true}).click();
  await page.locator('.lilac-bottom-nav [data-page=home]').click();
  await expect(balance).toHaveText(/8\s500/);
  const deposits=await page.evaluate(()=>window.cloudTest.fixture.calls.filter(c=>c.rpc==='budget_pots_contribution_write'));
  expect(deposits).toHaveLength(1);
  expect(deposits[0].args).toMatchObject({p_house:house,p_month:1,p_month_revision:2,p_action:'record',p_pot:1,p_amount:500});
  const writes=await page.evaluate(()=>window.cloudTest.fixture.calls.filter(c=>c.rpc==='budget_pots_funding_write'));
  expect(writes).toHaveLength(1);
  expect(writes[0].args).toMatchObject({p_house:house,p_month:1,p_entry:21,p_entry_revision:1,p_action:'fund',p_pot:1,p_amount:2000});
  expect(await page.evaluate(()=>window.cloudTest.fixture.calls.some(c=>c.args?.operation==='create_month'))).toBe(false);
});

for(const [theme,width] of [['ember',320],['lilac',390],['ember',1440]]) {
  test(`one sprint batch preserves separate plan and fact: ${theme} ${width}px`,async({page})=>{
    test.setTimeout(90000);
    const current=initialPeriod(businessDate(new Date()),'cloud');
    const start=date(periodRange(current.year,current.month,current.half).start);
    const previous=shiftPeriod(current,-1), next=shiftPeriod(current,1);
    const nextStart=date(periodRange(next.year,next.month,next.half).start);
    const household={id:house,name:'Тестовая семья',role:'owner',revision:1,
      settings:{categories:[{id:'general',name:'Общие',color:'#64748b',default:true}]},members:[{user_id:user,role:'owner'}]};
    const month={id:1,...current,income:10000,saved:500,transferred:null,household_id:house,revision:8};
    const pots=[{id:1,title:'Подушка',balance:4500,target:200000},{id:2,title:'Зубы',balance:5400,target:285000}];
    const config={households:[household],details:{[house]:household},session:{user:{id:user,email:'tester@example.invalid'}},
      tables:{months:[month,{...month,...previous,id:2,saved:0},{...month,...next,id:3,income:0,saved:0}],entries:[],backlog:[]},forecasts:{[house]:{[start]:{plannedIncome:12000,mandatoryPlan:0,livingPlan:0,
        potTargets:[{id:1,amount:1500},{id:2,amount:2000}],paymentForecast:null},[nextStart]:{plannedIncome:15000,mandatoryPlan:5000,livingPlan:6000,potTargets:[{id:1,amount:4000}],paymentForecast:null}}},
      contributions:{[house]:{1:{can_batch:true,month_revision:8,plan:null,actual:500,contributions:[{id:'a',pot_id:1,amount:500}]},2:{actual:0,contributions:[]},3:{actual:0,contributions:[]}}},
      potFunding:{[house]:{1:{pots,funding:0,fundings:[]},2:{pots,funding:0,fundings:[]},3:{pots,funding:0,fundings:[]}}}};
    await page.route('**/vendor/supabase-js/*/supabase.js', route=>route.fulfill({
      contentType:'text/javascript',
      body:`window.supabase={createClient(){return (${cloudSdkFixture.toString()})(${postgrestFixture.toString()},${JSON.stringify(config)})}};`,
    }));
    if(theme==='ember') await page.addInitScript(()=>localStorage.setItem('budget-appearance','ember'));
    await page.setViewportSize({width,height:820});
    await page.goto('/');
    if(theme==='ember')await expect(page.locator('html')).toHaveAttribute('data-palette','ember');
    await page.locator('.lilac-bottom-nav [data-page=savings]').click();
    await expect(page.locator('.forecast-goal-disclosure')).toHaveAttribute('open','');
    const card=page.locator('.linked-contribution-progress');
    const sprintDate=page.locator('.linked-sprint-date');
    const cushion=page.getByRole('button',{name:'Открыть кубышку: Подушка',exact:true});
    const dental=page.getByRole('button',{name:'Открыть кубышку: Зубы',exact:true});
    const range=periodRange(current.year,current.month,current.half);
    const title=new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short',year:'numeric'}).formatRange(range.start,range.end);
    // Browser and Node ICU may use different non-breaking spaces.
    const normalizedDate=async()=>((await sprintDate.getAttribute('title'))??'').replace(/\s+/g,' ');
    await expect.poll(normalizedDate).toBe(('Спринт: '+title).replace(/\s+/g,' '));
    await expect(page.locator('.linked-sprint-status')).toHaveCount(0);
    const currentSummary=page.locator('#linked-savings .forecast-summary-current');
    await expect(currentSummary.locator('.forecast-metric span')).toHaveText(['Доход','Платежи','На жизнь','Взносы','Свободно']);
    await expect(currentSummary.locator('.forecast-metric b')).toHaveText(['10 000 ₽','0 ₽','0 ₽','3 500 ₽','6 500 ₽']);
    if(width===1440){
      for(const desktopWidth of [1440,1100]){
        await page.setViewportSize({width:desktopWidth,height:820});
        const tools=await page.locator('.linked-pot-tools').boundingBox();
        const header=await currentSummary.boundingBox();
        const dateBox=await sprintDate.boundingBox();
        expect(header.x).toBeCloseTo(tools.x,0);
        expect(header.y).toBeGreaterThanOrEqual(tools.y+tools.height);
        await expect(currentSummary.locator('.forecast-metric').first()).toHaveCSS('text-align','left');
        expect(dateBox.y+dateBox.height).toBeLessThanOrEqual(tools.y+1);
        expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(desktopWidth);
      }
      await page.setViewportSize({width,height:820});
    }else{
      await expect(sprintDate.locator('.linked-date-short')).toBeVisible();
      await expect(sprintDate.locator('.linked-date-full')).toBeHidden();
      await expect(currentSummary.locator('.forecast-metric').first()).toHaveCSS('text-align','left');
      const dateBox=await sprintDate.boundingBox(), tools=await page.locator('.linked-pot-tools').boundingBox();
      expect(dateBox.y+dateBox.height).toBeLessThanOrEqual(tools.y+1);
      expect(await page.locator('.linked-pot-tools button').first().evaluate(el=>el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
      if(width===320){
        const enlarged=await page.addStyleTag({content:'.linked-current-caption{font-size:18px}.linked-sprint-date{font-size:14px}'});
        const heading=await page.locator('.linked-current-caption').boundingBox();
        const date=await sprintDate.boundingBox();
        const buttons=await page.locator('.linked-pot-tools').boundingBox();
        expect(date.x).toBeGreaterThanOrEqual(heading.x+heading.width);
        expect(date.y+date.height).toBeLessThanOrEqual(buttons.y+1);
        await enlarged.evaluate(el=>el.remove());
      }
    }

    await expect(cushion.locator('.linked-pot-sprint')).toContainText(/Спринт: 500 \/ 1\s500\s₽/);
    await expect(cushion.locator('.linked-pot-meta>span').filter({hasText:'Цель:'})).toContainText(/Цель: 200\s000\s₽/);
    await expect(dental.locator('.linked-pot-sprint')).toContainText(/0 \/ 2\s000/);
    await expect(cushion.locator('.pots-status')).toHaveCount(0);
    // Even on narrow screens the two values remain inside the card.
    for(const goal of [cushion,dental]){
      const fits=await goal.locator('.linked-pot-meta').evaluate(el=>el.scrollWidth<=el.clientWidth+1);
      expect(fits).toBe(true);
    }
    await expect(page.getByRole('table',{name:'Взносы в спринте'})).toHaveCount(0);
    await expect(card).toContainText(/500 \/ 3\s500\s₽/);
    await expect(card.getByRole('progressbar')).toHaveAttribute('value','500');
    await expect(card.getByRole('progressbar')).toHaveAttribute('max','3500');
    await expect(cushion.locator('.linked-pot-action')).toHaveText('Внести ›');
    await expect(dental.locator('.linked-pot-action')).toHaveText('Внести ›');
    const boxes=await Promise.all([cushion.boundingBox(),dental.boundingBox()]);
    if(width===1440){expect(boxes[1].x).toBeGreaterThan(boxes[0].x+boxes[0].width);expect(boxes[0].y).toBeCloseTo(boxes[1].y,0);}
    else{expect(boxes[1].y).toBeGreaterThan(boxes[0].y+boxes[0].height);expect(boxes[0].x).toBeCloseTo(boxes[1].x,0);}
    await page.screenshot({path:`test-results/compact-pots-${theme}-${width}.png`});
    await card.getByRole('button',{name:'Изменить взносы'}).click();
    const dialog=page.getByRole('dialog',{name:'Взносы в спринте'});
    await dialog.getByRole('button',{name:'План: Подушка',exact:true}).click();
    await page.keyboard.type('1700');
    await page.locator('#pad-ok').click();
    await dialog.getByRole('button',{name:'Заполнить по плану'}).click();
    const button=dialog.getByRole('button',{name:'Факт: Зубы',exact:true});
    await expect(button).toHaveText(/2\s000/);
    await button.click();
    await page.keyboard.type('1900');
    await page.locator('#pad-ok').click();
    const before=await page.evaluate(()=>window.cloudTest.fixture.calls.filter(c=>c.rpc==='budget_pots_contribution_batch').length);
    expect(before).toBe(0);
    await page.evaluate(({house})=>{
      const f=window.cloudTest, month=f.fixture.tables.months[0];
      f.replies.push({name:'budget_pots_contribution_batch',data:{month_revision:9,saved:3600,changes:[]}});
      Object.assign(month,{revision:9,saved:3600});
      f.contributions[house][1]={can_batch:true,month_revision:9,
        plan:[{id:1,amount:1700},{id:2,amount:2000}],actual:3600,
        contributions:[{id:'x',pot_id:1,amount:1700},{id:'y',pot_id:2,amount:1900}]};
    },{house});
    await dialog.getByRole('button',{name:'Сохранить',exact:true}).click();
    await expect(dialog).toBeHidden();
    await expect(card).toContainText(/3\s600 \/ 3\s700\s₽/);
    await expect(card.getByRole('progressbar')).toHaveAttribute('value','3600');
    await expect(card.getByRole('progressbar')).toHaveAttribute('max','3700');
    await expect(currentSummary.locator('.forecast-metric b')).toHaveText(['10 000 ₽','0 ₽','0 ₽','3 700 ₽','6 300 ₽']);
    await expect(cushion.locator('.linked-pot-sprint')).toHaveText(/Спринт: 1\s700 \/ 1\s700\s₽ ✓/);
    await expect(cushion.locator('.pots-status.done')).toBeVisible();
    await expect(dental.locator('.linked-pot-sprint')).toHaveText(/Спринт: 1\s900 \/ 2\s000\s₽/);
    await expect(dental.locator('.pots-status')).toHaveCount(0);
    const calls=await page.evaluate(()=>window.cloudTest.fixture.calls.filter(c=>c.rpc==='budget_pots_contribution_batch'));
    expect(calls).toHaveLength(1);
    expect(calls[0].args).toMatchObject({p_month:1,p_revision:8,p_set_plan:true,p_rows:[
      {id:1,plan:1700,actual:1700},{id:2,plan:2000,actual:1900}]});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await dental.click();
    const potDialog=page.getByRole('dialog',{name:'Зубы'});
    await expect(potDialog.getByRole('button',{name:'План спринта'})).toContainText(/2\s000/);
    await expect(potDialog.getByRole('button',{name:'Факт спринта'})).toContainText(/1\s900/);
    await potDialog.locator('summary').filter({hasText:'Общая цель'}).click();
    await expect(potDialog.getByRole('button',{name:'Целевая сумма'})).toContainText(/285\s000/);
    await potDialog.getByRole('button',{name:'План спринта'}).click();
    await page.keyboard.type('1900');
    await page.locator('#pad-ok').click();
    await page.evaluate(({house})=>{
      const f=window.cloudTest, month=f.fixture.tables.months[0];
      f.replies.push({name:'budget_pots_contribution_batch',data:{month_revision:10,saved:3600,changes:[]}});
      month.revision=10;
      f.contributions[house][1]={...f.contributions[house][1],month_revision:10,
        plan:[{id:1,amount:1700},{id:2,amount:1900}]};
    },{house});
    await potDialog.getByRole('button',{name:'Сохранить спринт'}).click();
    await expect(potDialog).toBeHidden();
    await expect(currentSummary.locator('.forecast-metric b').last()).toHaveText('6 400 ₽');
    await expect(dental.locator('.pots-status.done')).toBeVisible();
    await expect(card.getByRole('progressbar')).toHaveAttribute('value','3600');
    await expect(card.getByRole('progressbar')).toHaveAttribute('max','3600');
    await expect(card.locator('.pots-status.done')).toBeVisible();
    const singleton=await page.evaluate(()=>window.cloudTest.fixture.calls.filter(c=>c.rpc==='budget_pots_contribution_batch').at(-1));
    expect(singleton.args).toMatchObject({p_month:1,p_revision:9,p_set_plan:true,p_rows:[
      {id:1,plan:1700,actual:1700},{id:2,plan:1900,actual:1900}]});
    await page.locator('.lilac-bottom-nav [data-page=home]').click();
    await expect(page.locator('#lilac-total-remaining')).toHaveText(/6\s400/);
    await expect(page.locator('#lilac-analytics-free')).toHaveText(/6\s400/);
    await page.locator('#month-label').click();
    await page.getByRole('button',{name:'Предыдущий спринт',exact:true}).click();
    await page.locator('.lilac-bottom-nav [data-page=savings]').click();
    const previousRange=periodRange(previous.year,previous.month,previous.half);
    await expect.poll(normalizedDate).toBe(('Спринт: '+new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short',year:'numeric'}).formatRange(previousRange.start,previousRange.end)).replace(/\s+/g,' '));
    await expect(currentSummary.locator('.forecast-metric b')).toHaveText(['10 000 ₽','0 ₽','0 ₽','0 ₽','10 000 ₽']);
    await expect(page.locator('.linked-pot-sprint')).toHaveCount(0);
    if(width===390){
      await page.locator('.lilac-bottom-nav [data-page=home]').click();
      await page.locator('#month-label').click();
      await page.getByRole('button',{name:'Следующий спринт',exact:true}).click();
      const overview=page.locator('#linked-sprint-plan');
      await expect(overview.locator('summary')).toHaveText('Сводка спринта');
      await overview.locator('summary').click();
      await expect(overview.locator('dd')).toHaveText(['10 000 ₽','0 ₽','0 ₽','3 600 ₽']);
      await page.locator('#income-inp').click();
      await page.keyboard.type('9000');
      await page.evaluate(({house})=>{
        const f=window.cloudTest, month=f.fixture.tables.months[0];
        Object.assign(month,{income:9000,revision:11});
        f.replies.push({name:'budget_mutate',operation:'update_month',data:{row:month}});
      },{house});
      await page.locator('#pad-ok').click();
      await expect(overview.locator('dd')).toHaveText(['9 000 ₽','0 ₽','0 ₽','3 600 ₽']);
      await expect(page.locator('#lilac-analytics-free')).toHaveText(/5\s400/);
      await page.locator('.lilac-bottom-nav [data-page=savings]').click();
      await expect(currentSummary.locator('.forecast-metric b')).toHaveText(['9 000 ₽','0 ₽','0 ₽','3 600 ₽','5 400 ₽']);
      await page.locator('.lilac-bottom-nav [data-page=home]').click();
      await page.locator('#month-label').click();
      await page.getByRole('button',{name:'Следующий спринт',exact:true}).click();
      await expect(overview.locator('summary')).toHaveText('План спринта');
      await expect(overview.locator('dd')).toHaveText(['15 000 ₽','5 000 ₽','6 000 ₽','4 000 ₽']);
      await page.locator('.lilac-bottom-nav [data-page=savings]').click();
      await expect(currentSummary).toHaveCount(0);
      await expect(page.getByRole('button',{name:'Текущий спринт',exact:true})).toBeVisible();
    }
  });
}

test('future sprint summary and savings rows are plan-only; current pot balance stays explicitly factual',async({page})=>{
  const current=initialPeriod(businessDate(new Date()),'cloud'),next=shiftPeriod(current,1);
  const bounds=periodRange(next.year,next.month,next.half);
  const household={id:house,name:'Test',role:'owner',revision:1,settings:{categories:[{id:'general',name:'Общие',color:'#64748b',default:true}]},members:[{user_id:user,role:'owner'}]};
  const projection={revision:2,periodStart:date(bounds.start),periodEnd:date(bounds.end),
    plannedIncome:25000,mandatoryPlan:7000,livingPlan:10000,potTargets:[{id:1,amount:1500}],paymentForecast:null};
  const pots=[{id:1,title:'Цель',balance:4500,target:50000}];
  const config={households:[household],details:{[house]:household},session:{user:{id:user,email:'tester@example.invalid'}},
    tables:{months:[{id:1,...current,income:10000,saved:0,household_id:house,revision:1},{id:2,...next,income:77000,saved:0,household_id:house,revision:1}],entries:[],backlog:[]},
    forecasts:{[house]:{[projection.periodStart]:projection}},
    contributions:{[house]:{1:{actual:0,contributions:[]},2:{actual:0,plan:[{id:1,amount:200}],contributions:[],can_batch:false}}},
    potFunding:{[house]:{1:{pots,funding:0,fundings:[]},2:{pots,funding:0,fundings:[]}}}};
  await page.route('**/vendor/supabase-js/*/supabase.js',route=>route.fulfill({contentType:'text/javascript',body:`window.supabase={createClient(){return (${cloudSdkFixture.toString()})(${postgrestFixture.toString()},${JSON.stringify(config)})}};`}));
  await page.setViewportSize({width:390,height:844});
  await page.goto('/');
  await expect(page.locator('#month-label')).toBeVisible();
  await page.locator('#month-label').click();
  await page.getByRole('button',{name:'Следующий спринт',exact:true}).click();
  const forecast=page.locator('#linked-sprint-plan');
  await expect(forecast).toContainText('План спринта');
  await forecast.locator('summary').click();
  await expect(forecast).toContainText(/25\s000/);
  await expect(forecast).toContainText(/1\s500/);
  await expect(forecast).not.toContainText(/77\s000/);
  await page.locator('.lilac-bottom-nav [data-page=savings]').click();
  const disclosure=page.locator('.forecast-goal-disclosure');
  await expect(disclosure).toHaveAttribute('open','');
  await expect(disclosure).toContainText('Остатки — факт');
  const currentBalance=disclosure.getByRole('button',{name:'Открыть кубышку: Цель'});
  await expect(currentBalance).toContainText(/4\s500/);
  await expect(currentBalance).not.toContainText('План спринта');
  await expect(disclosure.locator('.forecast-summary-current')).toHaveCount(0);
  await expect(disclosure.locator('.linked-contribution-progress')).toHaveCount(0);
  await expect(disclosure.getByRole('button',{name:'Изменить взносы'})).toHaveCount(0);
  await expect(disclosure.locator('.linked-pot-action')).toHaveCount(0);
  await currentBalance.click();
  const pot=page.getByRole('dialog',{name:'Цель'});
  await expect(pot).toContainText('Накоплено сейчас');
  await expect(pot.locator('.linked-pot-section').first()).toContainText(/1\s500/);
  await expect(pot.getByRole('button',{name:'Внести',exact:true})).toHaveCount(0);
  await expect(pot.locator('.linked-pot-section').first()).not.toContainText('Факт');
});
