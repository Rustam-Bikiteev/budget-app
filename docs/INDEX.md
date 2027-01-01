# Budget: agent index

## Поиск

- Маршрут → режим → файл → символ → тело + зависимости. Пути от корня.
- `rg -n 'symbol' file`; CSS: класс/ID из DOM → соответствующий CSS.
- Нет совпадения: файл → каталог → репозиторий; исправить маршрут.
- Full scan: общий аудит или исчерпан адресный поиск. Большой HTML читать фрагментами.
- Обновлять в том же diff: пути, символы, ответственность, тесты, цепочки загрузки.
- Хранить точки входа; детали поведения → профильный документ. Без номеров строк.

## Режимы и композиция

| Режим | Точка композиции ES modules | Хранилище |
|---|---|---|
| `/` | inline module `index.html`: `configureCore` → `installCloudView` → `installLilacView` → `installFamily` → bridge | `storage/supabase.mjs` |
| `/free/` | `free/index.html` → семейный бюджет, `free/sw.js` → снятие регистрации | Прежняя IndexedDB сохраняется |
| `/design/` | `design/preview.js` → import `design/demo.js`, та же cloud/view композиция; `?theme=lilac` берёт стили из `index.html` | память |

Нет общих глобальных объявлений: imports/exports + `setView`, `configureViewHooks`.
`shared/inline-bridge.mjs:registerInlineHandlers` один раз публикует карты обработчиков
для старых inline onclick. Внутренние save/load/modal/calendar counters не публикуются.
Чистые формулы/периоды → `shared/domain.mjs`; различия local/cloud намеренные.

## Маршруты

| Задача / keywords | Файлы | Символы |
|---|---|---|
| Период, спринт, календарь, копия плана | `shared/domain.mjs`, `shared/period-state.mjs`, `shared/core.js`, `app.js`; storage adapter | `beginPeriodLoad`, `resetPeriodState`, `applyPeriodData`, `initialPeriod`, `shiftPeriod`, `periodDaysLeft`, `shiftMonth`, `loadCurrentMonth`, `createCurrentMonth`, `findPrev`, `pickPeriod`, `renderCalendar`, `periodRange` |
| Закрытие и перенос остатка спринта | `ui/close-sprint.mjs`, `shared/close-sprint.mjs`, `supabase/migrations/007_sprint_closure.sql`, `supabase/migrations/012_close_sprint_plan.sql`, `storage/supabase.mjs` | `installCloseSprint`, `closeReview`, `reconcileClosure`, `budget_close_sprint`; `sprint-closure.test.cjs`, `e2e/cloud-bootstrap.spec.cjs` |
| Доход, накопления, баланс, формулы | `shared/domain.mjs`, `shared/core.js`, `app.js`, `ui/lilac.js` | `localSummary`, `cloudSummary`, `budgetSummary`, `sprintSavings`, `savingsCorrection`, `savingsThroughPeriod`, `plannedTotalsFor`, `saveMonthFields`, `saveMonthAmounts`, `saveTotalSavings`, `lilacRenderSavings`, `renderSummary`, `calc`, `lilacRender` |
| Статус записи, ошибки, конкурентные операции | `shared/core.js`; HTML handlers обоих режимов, `app.js`; `supabase/migrations/010_business_conflict_status.sql` | `runSaveAction`, `renderSaveStatus`, `execConfirm`, `saveQuick`; `#save-status` |
| Кэшбэк | `ui/cashback.mjs`, `ui/cashback.css`, `shared/cashback.mjs`, `storage/supabase.mjs`, `ui/family.mjs`, `supabase/migrations/011_cashback.sql`, `design/cashback-demo.mjs`, `ui/lilac.js` | `installCashback`, `cashbackCategorySuggestions`, `groupCashback`, `validateCashbackCard`, `createCashbackStore`, `loadCategoryNames`, `budget_cashback_list`, `budget_cashback_write`, `createCashbackDemo`; `cashback.test.cjs`, `cashback-storage.test.cjs`, `e2e/cashback.spec.cjs`, `e2e/cloud-bootstrap.spec.cjs` |
| Главная, графики, проценты | `app.js`, `ui/lilac.js` | `budgetBreakdown`, `renderBudgetChart`, `chartShare`, `cloudRenderSpendingSummary`, `lilacRenderPlan` |
| Предложение при нехватке на оплату | `shared/forecast.mjs`, `ui/forecast-view.mjs` | `paymentProposal`, `forecast`, `.forecast-alert` |
| Траты, план/факт, CRUD, порядок строк и ширина сумм | `shared/core.js`, `app.js`, `ui/entry-writes.mjs`, `ui/lilac.css` | `createBlankEntry`, `renderPlanned`, `sortClosedLast`, `saveEntry`, `writeEntryPatch`, `addEntry`, `deleteEntry`, `patchPlannedRow`, `expenseCategoryIcon`; `.r-plan` |
| Платежи, оплачено, резерв, раскрытие | `shared/domain.mjs`, `app.js`, `shared/core.js`, `ui/lilac.js`, `ui/lilac.css`; `storage/` | `normalizeEntry`, `isReserve`, `isPaid`, `paymentPlan`, `setPaid`, `cloudRenderMandatoryTotal`, `showPayments`, `#mandatory-content`; `e2e/cashback.spec.cjs`, `e2e/cloud-bootstrap.spec.cjs` |
| Расход вне плана, источники, перерасход | `app.js`, `index.html` | `openQuick`, `saveQuick`, `savePurchase`, `quickSources`, `openCover`, `coverFrom` |
| Суммы, клавиатура, калькулятор | `ui/amount-pad.mjs`, `app.js`, `ui/base.css`, `ui/lilac.js`, `index.html` | `parseSum`, `installAmountPads`, `bindAmountPad`, `openPad`, `renderPad`, `padKey`, `padDone`; touch/фокус: `tests/e2e/budget.spec.cjs` |
| Бэклог, перенос | `shared/core.js`, `app.js`; `api` режима | `entryToBacklog`, `moveBacklogEntry`, `renderBacklog`, `saveBacklogEntry`, `backlogToEntry` (API) |
| HTTP API v1, `/purchases`, `/amounts`, сводка, скоупы | `api/budget-v1.mjs`, `api/postgrest.mjs`, `api/assistant-access.mjs`, `docs/budget-api-v1.openapi.json` | `createBudgetApi`, `createPostgrestStore`, `createAssistantAccess` (временные ключи) |
| Пробное облачное развёртывание API | `api/staging/index.mjs`, `api/staging/setup.mjs`, `api/staging/grants.sql` | Edge Function только для отдельного тестового Supabase, не входит в Pages |
| Семейный API только на чтение | `api/family-read/index.mjs`, `api/family-read/install.sql` | `GET /v1/snapshot`; одна привязка семьи, временный ключ, общие формулы |
| HTTP-прогноз и быстрый браузерный read RPC | `api/forecast/gateway.mjs`, `api/forecast/member-gateway.mjs`, `api/forecast/http.mjs`, `api/forecast/member-read.sql`, `storage/supabase.mjs`, `api/forecast/install.sql`, `api/forecast/access.sql`; `shared/forecast.mjs` | `createForecastHttp`, `budget_forecast_store`, `budget_member_forecast_read`, `forecastRequest`, [контракт](../api/forecast/README.md), `budget-forecast-http.test.cjs` |
| Связь реальных спринтов с планом и движениями кубышек | `api/forecast/sprints.sql`, `api/forecast/member-sprint-links.sql`, `api/forecast/multiple-payments.sql`, `api/pots/funding.sql`, `api/pots/contributions.sql`, `api/pots/family-snapshot.sql`; `ui/sprint-links.mjs`, `storage/supabase.mjs` | `budget_member_sprint_links`, `budget_forecast_sprint`, `budget_pots_funding_write`, `budget_pots_contribution_write`; `budget-forecast-sprints.test.cjs`, `budget-pots-funding.test.cjs`, `budget-pots-contributions.test.cjs`, `e2e/sprint-links.spec.cjs` |
| Пакетный план и факт взносов за выбранный спринт | `api/pots/contribution-batch.sql`, `ui/sprint-links.mjs`, `storage/supabase.mjs` | `budget_pots_contribution_batch`, `openBatch`; `budget-pots-contribution-batch.test.cjs`, `e2e/sprint-links.spec.cjs` |
| Перенос будущего плана и управление целями | `api/pots/plan-rollover.sql`, `api/pots/goals.sql`, `api/pots/goals-allow-opening-edit.sql`, `api/pots/goal-balance.sql`, `api/pots/reset-opening.sql`, `api/forecast/pot-balance-access.sql`, `api/pots/family-snapshot-rollover.sql`, `api/pots/cutover-preflight.sql` | `budget_pots_init_with_legacy_plan`, `budget_pots_goal_write`, `openPot`; `budget-pots-goals.test.cjs`; [порядок переноса](pots-production-cutover.md) |
| Семейный API ограниченной записи | `api/family-write/index.mjs`, `api/family-write/install.sql` | `/v1/entries/:id/purchases`, `/v1/entries/:id/amounts`, краткоживущие ключи и квитанции |
| Ежедневные операции семейного API | `api/family-actions/index.mjs`, `api/family-actions/install.sql` | `undo`, `new_expense`, `payment`, `reallocate`; сценарии и права в архитектуре |
| Снимок спринта, очередь Realtime, гонки загрузок | `supabase/migrations/004_member_snapshot.sql`, `storage/supabase.mjs`, `shared/core.js`, `ui/family.mjs` | `budget_member_snapshot`, `getSnapshot`, `loadAll`, `loadCurrentMonth`, `invalidate`, `sync` |
| Supabase CRUD/revisions/retry | `storage/supabase.mjs` | `createSupabaseAdapter`, `atomic`, `setContext`, `revision`, `read`, `cloudErrorMessage` |
| Auth, семьи, onboarding, приглашения, настройки, Realtime | `ui/family.mjs`; `index.html` inline module | `installFamily`, `showSession`, `login`, `logout`, `list`, `select`, `openChooser`, `renderAccount`, `captureDraft`, `restoreDraft`; `doLogin`, `doSignup`, `doLogout` |
| Загрузка экрана входа, Supabase SDK | `index.html`, `vendor/supabase-js/2.58.0/supabase.js`, `tests/package-pages.cjs` | `window.supabase.createClient`, `family.start()` |
| Смена семьи/аккаунта, поздние ответы, сброс UI | `ui/family.mjs`, `storage/supabase.mjs`, `shared/period-state.mjs`, `shared/core.js`, `app.js` | `clear`, `setContext`, `check`, `resetContext`, `contextToken`, `resetCloudContext` |
| Обновление, pull refresh | `index.html`, `app.js` | `refreshData`, `initPullToRefresh` |
| Прежняя IndexedDB, контракт | `storage/indexeddb.mjs` | `createIndexedDBAdapter`, `DB_VERSION`, `snapshot`, `restore` |
| Категории и настройки семьи | `ui/family.mjs`, `supabase/migrations/002_category_removal.sql` | `renderAccount`, `editCategories`, `expenseCategoryIcon` (в `app.js`, также используется в списке трат), `move_removed_categories` |
| Экраны, навигация, темы «Светлая» и «Вечер» | `ui/lilac.js`, `ui/lilac.css`, `ui/ember.css`, `ui/ledger.css`, `ui/fonts/fonts.css`, `ui/base.css`, `app.css`, `index.html` | `lilacRoute`, `installAppearance`, `lilacTheme`, `#expense-fab` |
| Композиция / inline bridge | `shared/core.js`, `app.js`, `ui/lilac.js`, `shared/inline-bridge.mjs`; точки входа | `configureCore`, `setView`, `configureViewHooks`, `inlineHandlers`, `cloudInlineHandlers`, `registerInlineHandlers` |
| Диалоги, фокус, подтверждение | `shared/core.js`, `ui/lilac.js`; HTML режима | `openModal`, `closeModal`, `updateModalBackground`, `openConfirm`, `execConfirm` |
| Общие UI-примитивы, токены, касания | `shared/core.css`, `ui/base.css`, `ui/lilac.css`; HTML режима | `.dialog-surface`, `--tap-size`, `--focus-color`, `--text-body`, `#save-status` |
| Плитки сводки и целей, компактные подписи | `ui/forecast-view.mjs`, `ui/forecast-replan.mjs`, `ui/pots.css`, `ui/sprint-links.css`, `ui/ledger.css`, `ui/close-sprint.css`; [принцип интерфейса](../design/README.md#принцип-интерфейса) | `sprintSummary`, `renderActualPotGoals`, `contributionTile`, `goalMeter`; `e2e/cashback.spec.cjs`, `e2e/sprint-links.spec.cjs`, `e2e/desktop-layout.spec.cjs` |
| Старый адрес /free/ | `free/index.html`, `free/sw.js` | redirect, очистка кэша оболочки и снятие регистрации |
| SQL, семьи, RLS, RPC, приглашения | `supabase/migrations/001_households.sql` | `budget_is_member`, `budget_create_household`, `budget_list_households`, `budget_household_details`, `budget_create_invite`, `budget_join_household`, `budget_mutate`; `households`, `household_members`, `revision` |
| SQL, правка накоплений | `supabase/migrations/003_savings_adjustment.sql` | `months.savings_opening_balance`, `budget_mutate` → `update_month`; проверка в `database.test.cjs` |
| SQL legacy migration / backup / rollback | `supabase/legacy/prepare.sql`, `supabase/legacy/import.sql`; `docs/ARCHITECTURE.md` | `import_legacy`, `budget_legacy`, preflight, `legacy_unsupported_real_amount`; `supabase_setup.sql` отключён; `supabase_add_transferred.sql` только историческая одиночная колонка |
| Превью закрытия спринта | `design/close-sprint-preview.mjs`, `design/demo.js` | `?close=1`; `e2e/close-sprint-preview.spec.cjs`; только тестовое состояние |
| Демо, темы, референс | `design/preview.js`, `design/demo.js`, `design/themes.css`, `ui/ember.css` (`?theme=ember` или выбор оформления), `design/reference.html` | [design/README.md](../design/README.md) |
| Кубышки: эксперимент в демо | `design/demo.js`, `design/pots-model.mjs`, `design/pots-view.mjs`, `ui/amount-fields.mjs`, `ui/pots.css`, `design/package-pots-preview.py` | `?pots=1`; `pots-demo.test.cjs`, `e2e/pots-demo.spec.cjs` |
| Годовой прогноз кубышек и демо | `design/forecast-model.mjs`, `ui/forecast-view.mjs`, `design/demo.js` | `seedForecast`, `forecast`, `createForecastApi`; `forecast-demo.test.cjs`, `e2e/forecast-demo.spec.cjs` (единый экран, ленивое раскрытие, восстановление после конфликта, сводка спринта) |
| Цели по графику оплат | `supabase/migrations/008_pot_goal_mode.sql`, `supabase/migrations/009_goal_payment_progress.sql`, `ui/amount-fields.mjs`, `ui/sprint-links.mjs`, `ui/forecast-replan.mjs`, `shared/forecast.mjs`, `shared/forecast-replan.mjs` | `goal_mode`, `paymentResults`, `committedAtDeadline`, `compareGoals`, `goalProgress`, `paymentActuals`; `budget-pots-goals.test.cjs`, `forecast-replan.test.cjs`, `forecast-semantics.test.cjs`, `e2e/forecast-replan.spec.cjs` |
| Массовое перепланирование | `shared/forecast-replan.mjs`, `ui/forecast-replan.mjs`, `ui/forecast-view.mjs`, `ui/pots.css` | `replanForecast`, `openReplanDialog`, `replanYear`; `forecast-replan.test.cjs`, `forecast-semantics.test.cjs`, `e2e/forecast-replan.spec.cjs` |
| HTML-отчёт прогноза накоплений | `ui/forecast-report.mjs`, `ui/forecast-view.mjs` | `forecastReportModel`, `forecastReportHtml`, `openForecastReport`; `forecast-report.test.cjs`, `forecast-semantics.test.cjs`, `e2e/forecast-demo.spec.cjs` |
| Шаблоны и годовой прогноз | `api/forecast/templates.sql`, `api/forecast/http.mjs`, `shared/forecast.mjs`, `ui/forecast-view.mjs` | `rollingForecast`, `normalizeSprintTemplate`, `editTemplate`; `forecast-rolling.test.cjs`, `forecast-annual.test.cjs`, `api/forecast/annual.sql`, `supabase/migrations/005_household_history.sql`, `supabase/migrations/006_forecast_scale.sql`, `forecast`, `calendarYears`, `budget_pots_private.history_facts`, `annual_history`, `annualHorizon`, `annualRows`, `e2e/forecast-demo.spec.cjs` |
| Резервный экспорт и восстановление | `scripts/family-backup.cjs`, `supabase/migration-order.json` | `query`, `seal`, `verify`; `family-backup.test.cjs` |
| Проверки, CI, выпуск Pages | `scripts/release-sql.cjs`, `scripts/release-closure.cjs`, `docs/RELEASE_REVIEW.md`, `package.json`, `package-lock.json`, `playwright.config.cjs`, `.github/workflows/pages.yml`, `tests/package-pages.cjs`, `tests/docs.test.cjs`, `supabase/migration-order.json` | `check:docs`, `check`, `checks`, `package`, `deploy`; artifact `_site/` |
| Локальный запуск без Supabase | `tests/e2e/server.cjs`, `design/preview.html`, `design/demo.js` | loopback `127.0.0.1:8138`; preview в памяти |

Широкая компоновка основной версии: `ui/desktop.css` (media query, только CSS, тот же DOM и обработчики). Проверки: `tests/e2e/desktop-layout.spec.cjs`.

Явное годовое заполнение: `shared/forecast.mjs` (`annualSources`, `annualEmptyRows`, `fillAnnualPlan`), `ui/forecast-view.mjs` (`editYear`). Проверки: `tests/forecast-annual.test.cjs`, `tests/e2e/forecast-demo.spec.cjs` (annual explicit fill).

## Тесты

Полный набор: `node --test tests/*.test.cjs`. Один: `node --test tests/quick-expense.test.cjs`.
Полный gate: `npm ci` → `npx playwright install chromium` → `npm run check`.
Node.js 24.14.1; Playwright 1.65.1; test-only PostgreSQL WASM PGlite 0.6.0.
Быстрые тесты ниже: Node + VM + заглушки; database.test.cjs исполняет настоящий SQL.
`tests/runtime-source.cjs` снимает module syntax для прежних VM fixtures; native imports
и реальные связи дополнительно выполняются браузерными тестами.
Пути тестов: `tests/<имя>`.

| Область | Имя | Исполняемый код |
|---|---|---|
| HTTP API v1, контракт, RLS/retry, отзыв ключей, правка плана и факта | `budget-api.test.cjs` | `api/budget-v1.mjs`, `api/postgrest.mjs`, `api/assistant-access.mjs`, OpenAPI и изолированные SQL-миграции |
| Изоляция облачного шлюза Budget, отказ setup и просроченного ключа | `budget-stage-edge.test.cjs` | `api/staging/index.mjs` и форма запроса к PostgREST |
| Изоляция семейного API, снимок и сверка формул | `budget-family-read.test.cjs` | `api/family-read/`, `shared/period-state.mjs`, `shared/domain.mjs` (взносы, покрытие из кубышки, правка факта), тестовые семьи и ACL в PGlite |
| Изоляция семейной записи, повторы, ревизии и защитные ответы | `budget-family-write.test.cjs` | `api/family-write/`, тестовые семьи и ACL в PGlite |
| Частые операции API: область доступа, отмена, атомарность, квитанции | `budget-family-actions.test.cjs` | `api/family-actions/`, синтетические записи и роли в PGlite |
| SQL cutover кубышек | `api/pots/install.sql`, `tests/budget-pots-cutover.test.cjs` | `budget_pots_init`, `budget_pots_list` |
| Суммы, перенос и списания кубышек, условия релиза | `savings-release-gate.test.cjs`, [условия выпуска](savings-release-gate.md) | `design/pots-model.mjs`, `shared/domain.mjs` |
| Кэшбэк, две даты, права членов семьи, конфликт, смена семьи | `cashback.test.cjs`, `cashback-storage.test.cjs`, `e2e/cashback.spec.cjs`, `e2e/cloud-bootstrap.spec.cjs` | Модель, SQL PGlite, реальная точка входа с fake SDK |
| Резервная копия, шифрование, восстановление | `family-backup.test.cjs` | `scripts/family-backup.cjs`, `supabase/migration-order.json` |
| Обновление, drift, старый ключ, MVCC, повтор записи и 1006 строк | `postgres.sh` | `scripts/release-sql.cjs`, `scripts/release-closure.cjs`, PostgreSQL 17, `fixtures/budget-auth.sql` |
| Документация: ссылки, заголовки, пути индекса | `docs.test.cjs` | `npm run check:docs`, Markdown и Git |
| Единый порядок миграций и версия пакета Pages | `migration-order.test.cjs`, `pages-package.test.cjs` | `supabase/migration-order.json`, `tests/package-pages.cjs` |
| Закрытие, перевод остатка, проверки семьи и повторов | `sprint-closure.test.cjs`, `e2e/close-sprint-preview.spec.cjs`, `e2e/cloud-bootstrap.spec.cjs`, `postgres.sh` | `budget_close_sprint`, `closeReview`, `reconcileClosure`, фактический остаток, конкурентная запись |
| Безопасное предложение при нехватке | `insights.test.cjs`, `e2e/insights.spec.cjs` | `paymentProposal`, проверка без записи |
| Чистый domain / периоды / резерв / категории | `domain.test.cjs` | `shared/domain.mjs` |
| Бизнес-конфликты PT409, чистая и частично исправленная схема | `business-conflict-status.test.cjs`, `storage.test.cjs`, `sprint-closure.test.cjs`, `postgres.sh` | `supabase/migrations/010_business_conflict_status.sql`, `budget_mutate`, `require_current_category`, `budget_close_sprint` |
| Снимок, лимит PostgREST, ACL, поздние ответы, отложенные обновления | `forecast-annual.test.cjs`, `migration-order.test.cjs`, `storage.test.cjs`, `save-status.test.cjs`, `e2e/cloud-bootstrap.spec.cjs` | PGlite, смена периода и семьи, Realtime |
| Storage contract через PostgreSQL RPC, filters/revisions/retry/context, atomic quick/cover, безопасные ошибки | `storage.test.cjs` | `storage/supabase.mjs`, `storage-contract.mjs`, `supabase-fixture.cjs`, PGlite и auth/SQL fixtures |
| PostgreSQL fresh/legacy, корректировка базы накоплений и конфликт ревизии, RLS семей, RPC, invite, revision/idempotency/rollback, quick matching/delete_month, перенос удалённых категорий, сохранение чужих sequence ACL | `database.test.cjs`, `fixtures/budget-auth.sql`, `fixtures/budget-legacy.sql` | `supabase/migrations/001_households.sql`, `supabase/migrations/002_category_removal.sql`, `supabase/legacy/prepare.sql`, `supabase/legacy/import.sql`; настоящий SET ROLE, JWT claims fixture |
| Факт и будущий прогноз на выбранный спринт | `forecast-semantics.test.cjs`, `forecast-report.test.cjs`, `e2e/sprint-links.spec.cjs`, `e2e/forecast-replan.spec.cjs` | `sprintOverview`, `annualRows`, `forecastReportModel`, `goalProgress`, `compareGoals`, `renderGoalCards` |
| Доход / накопления | `save-month-fields.test.cjs` | `shared/core.js` |
| Статус записи / параллельные отказы / смена контекста | `save-status.test.cjs` | `shared/core.js`: `runSaveAction`, `renderSaveStatus`, `resetContext` |
| Навигация во время CRUD | `entry-navigation.test.cjs` | `shared/core.js` только |
| Расход / источники | `quick-expense.test.cjs` | `shared/core.js` + `app.js` |
| Сводка / графики / прогресс | `budget-summary.test.cjs` | `shared/core.js` + `app.js` |
| Pull refresh | `pull-refresh.test.cjs` | `shared/core.js` + `app.js` |

Браузерные тесты: `npm run test:e2e` → `tests/e2e/budget.spec.cjs`:
- Cloud preview: создание периода, расход/правка суммы, покрытие, бэклог туда/обратно;
  `shared/core.js` + `shared/period-state.mjs` + `ui/amount-pad.mjs` + `ui/entry-writes.mjs` + `app.js` + `ui/lilac.js`, `design/demo.js` в памяти.
- UX: demo-план/выделено/остатки, порядок закрытых трат и категорий, калькулятор по всем экранам, история и правка общего итога накоплений,
  подписи навигации, три состояния свободного остатка в обеих темах, pending/reject/retry, скриншоты, фильтр с главной и возврат браузером;
  сводка по фильтру и переход к конкретной трате; desktop и mobile (320/390 px) в `test-results/`. Общие компоненты: фокус,
  числовой ввод, размеры кнопок, диалоги, состояния записи и отсутствие
  горизонтальной прокрутки.
- `tests/e2e/cloud-bootstrap.spec.cjs` + `tests/e2e/cloud-fixture.cjs`: native `/`
  bootstrap: мобильный экран входа с настоящим SDK без внешних запросов.
  Auth/signup/confirmation/errors, create/join/invite/retry, выбор семей,
  owner/member/settings/categories, conflict drafts/refresh,
  atomic quick/cover, filters/revisions, старый резерв как обычный платёж, context/late responses/Realtime callbacks;
  SDK mock с canned responses, без SQL-симулятора и внешних запросов; desktop/mobile screenshots.
- `tests/e2e/purchase-calendar.spec.cjs`: прибавление покупки к факту без изменения плана, повтор запроса, календарь и границы года.
- `tests/e2e/expense-period.spec.cjs`: поздняя правка факта при смене спринта, переход в «Траты» из карточки плана нужного спринта.
- `tests/e2e/cloud-bootstrap.spec.cjs`: переключение оформления, локальное сохранение и кнопка покупки в обеих темах; загрузка локальных шрифтов с кириллицей и ₽, профиль с общими иконками без цветопикера.
- `tests/e2e/lilac-layout.spec.cjs`: однострочные траты при 320/390/1440 px, длинные названия, суммы, иконки категорий из `ui/category-icons/`, фокус и контраст.
- `tests/e2e/storage.spec.cjs`: общий `tests/storage-contract.mjs` на настоящей IndexedDB,
  rollback, миграция v1→v2, rename/reopen/backup/restore резерва; платёж без галочки резерва.
- `tests/e2e/offline.spec.cjs`: переход со старого адреса и миграция SW без удаления IndexedDB.
- Fixture `tests/e2e/fixtures.cjs`: `guardContext`, изолированные контексты,
  запрет внешнего HTTP и всех WebSocket;
  сервер `tests/e2e/server.cjs`: localhost 8138, MIME `.js/.mjs`; SW заблокирован в основных UI-тестах.

Пробелы полного автоматического покрытия: production Supabase/Auth/PostgREST/Realtime,
физические телефоны, установка на телефонах. RLS проверяется в PGlite; отдельный
`tests/postgres.sh` в CI проверяет реальные конкурентные PostgreSQL-соединения, MVCC, повтор записи и закрытие спринта. Это не равнозначно конкурентной проверке через hosted PostgREST.

## Документы: источник фактов

| Назначение | Документ |
|---|---|
| Обязательства / готовность | [AGENTS.md](../AGENTS.md) |
| Карта владельца / запуск / проверка / выпуск / восстановление | [README.md](../README.md) |
| Архитектура / формулы / storage / ограничения | [ARCHITECTURE.md](ARCHITECTURE.md) |
| Дизайн / demo | [design/README.md](../design/README.md) |
| Production API кубышек и прогноза | [api/forecast/README.md](../api/forecast/README.md) · [OpenAPI](../api/forecast/openapi.json) |
| Браузерный прогноз / роли / read RPC | [forecast-member-ui.md](forecast-member-ui.md) |
| Перенос legacy-накоплений | [pots-production-cutover.md](pots-production-cutover.md) |
| Ревью выпуска / план | [RELEASE_REVIEW.md](RELEASE_REVIEW.md) |
| Пилот / устройства | [FREE_PILOT.md](FREE_PILOT.md) |

Аудиты с датой: история. Статус finding проверять по текущему коду.
