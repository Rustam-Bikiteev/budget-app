#!/usr/bin/env bash
set -euo pipefail
unset PGHOSTADDR PGSERVICE PGSERVICEFILE PGOPTIONS
work=$(mktemp -d /tmp/budget-check-XXXXXX)
export PGDATABASE=postgres PGUSER=postgres
export PGDATA="$work/data"
export PGHOST=127.0.0.1 PGPORT=57384 PGPASSWORD=$(node -p "crypto.randomUUID()")
echo "$PGPASSWORD" > "$work/pw"
initdb -U postgres -A scram-sha-256 --pwfile="$work/pw" --no-locale -E UTF8 > "$work/init.log"
pg_ctl -l "$work/log" -o "-p $PGPORT -c unix_socket_directories='' -c listen_addresses=127.0.0.1 -c statement_timeout=15000" -w start
trap 'pg_ctl -m fast -w stop; rm -rf "$work"' EXIT
sql() { psql -X -qAt -v ON_ERROR_STOP=1 -v VERBOSITY=verbose "$@"; }
sql -f tests/fixtures/budget-auth.sql
sql -c 'CREATE ROLE service_role NOLOGIN'
for f in $(node -p "require('./supabase/migration-order.json').join(' ')"); do
  [[ $f == supabase/migrations/004_* ]] && break
  sql -f "$f" > /dev/null
done
sql <<'SQL'
INSERT INTO households(id,name) VALUES ('00000000-0000-0000-0000-000000000010','A');
INSERT INTO household_members VALUES ('00000000-0000-0000-0000-000000000010','00000000-0000-0000-0000-000000000001','owner');
INSERT INTO budget_pots_private.cutovers(household_id,cutoff) SELECT id,'2026-12-10' FROM households;
INSERT INTO budget_pots_private.goals(household_id,id,title,balance,target) SELECT id,1,'Pot',44,200 FROM households;
INSERT INTO months(household_id,year,month,half,income,saved) SELECT id,2027,1,1,100,0 FROM households;
INSERT INTO entries(household_id,month_id,type,category,actual) SELECT household_id,id,'planned','general',10 FROM months;
SQL
sql -c "INSERT INTO budget_forecast_private.keys(digest,household_id,user_id,expires_at)
  SELECT repeat('a',64),household_id,user_id,now()+interval '10 minutes' FROM household_members"
# A client sending the header before upgrade must still receive the legacy shape.
forecast_shape() {
  sql <<SQL
SET ROLE authenticated;
SET request.jwt.claims='{"sub":"00000000-0000-0000-0000-000000000001"}';
SET request.headers='$1';
SELECT (v->'inputs')?'history',coalesce(v#>>'{inputs,historyYear}','full')
FROM (SELECT budget_member_forecast_read('00000000-0000-0000-0000-000000000010') v) s;
SQL
}
year_header='{"x-budget-year":"2027"}'
test "$(forecast_shape "$year_header")" = 't|full'
node scripts/release-sql.cjs > "$work/upgrade"
reject_upgrade() {
  if sql -f "$work/upgrade" >"$work/out" 2>"$work/error"; then exit 1; fi
  grep -q 'Unexpected Budget function definitions' "$work/error"
}
sql -c 'CREATE FUNCTION public.budget_drift() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$'
reject_upgrade
sql -c 'DROP FUNCTION public.budget_drift()'
sql -f "$work/upgrade"
reject_upgrade
test "$(forecast_shape '{}')" = 't|full'
test "$(forecast_shape "$year_header")" = 't|2027'
test "$(sql -c "SET ROLE service_role; SELECT budget_forecast_authorize(repeat('a',64))->'scopes'")" = '["read"]'
sql <<'SQL' &
BEGIN;
SELECT pg_advisory_xact_lock(42);
DO $$ BEGIN
  WHILE NOT EXISTS(SELECT FROM pg_locks WHERE locktype='advisory' AND NOT granted) LOOP
    PERFORM pg_sleep(0.02);
  END LOOP;
END $$;
UPDATE months SET income=200,revision=revision+1;
UPDATE entries SET actual=20,revision=revision+1;
COMMIT;
SQL
writer=$!
until [ "$(sql -c "select count(*) from pg_locks where locktype='advisory' and granted")" = 1 ]; do sleep .05; kill -0 "$writer"; done
result=$(sql <<'SQL'
SET ROLE authenticated;
SET request.jwt.claims='{"sub":"00000000-0000-0000-0000-000000000001"}';
WITH gate AS MATERIALIZED (SELECT pg_advisory_xact_lock(42)),
s AS MATERIALIZED (SELECT budget_member_snapshot('00000000-0000-0000-0000-000000000010',2027,1,1) v FROM gate)
SELECT v#>>'{months,0,income}',v#>>'{entries,0,actual}',v#>>'{links,contributions,month_revision}' FROM s;
WITH s AS MATERIALIZED (SELECT budget_member_snapshot('00000000-0000-0000-0000-000000000010',2027,1,1) v)
SELECT v#>>'{months,0,income}',v#>>'{entries,0,actual}',v#>>'{links,contributions,month_revision}' FROM s;
SQL
)
wait "$writer"
echo "$result"
test "$result" = '100|10|1
200|20|2'

# Two sessions issue the same mutation while the household row is locked.
mutate() {
  sql <<SQL
SET ROLE authenticated;
SET request.jwt.claims='{"sub":"00000000-0000-0000-0000-000000000001"}';
SELECT budget_mutate('00000000-0000-0000-0000-000000000010',
  '00000000-0000-0000-0000-00000000000$1','update_month',
  '{"month_id":1,"income":300,"expected_revision":2}')#>>'{row,revision}';
SQL
}
sql <<'SQL' &
BEGIN;
SELECT 1 FROM households FOR UPDATE;
DO $$ BEGIN
  WHILE (SELECT count(*) FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE 'SELECT budget_mutate%')<2 LOOP
    PERFORM pg_sleep(0.02);
    PERFORM pg_stat_clear_snapshot();
  END LOOP;
END $$;
COMMIT;
SQL
locker=$!
until [ "$(sql -c "SELECT count(*) FROM pg_locks WHERE relation='households'::regclass AND mode='RowShareLock'")" = 1 ]; do kill -0 "$locker"; sleep .05; done
mutate 1 > "$work/a" &
first=$!
mutate 1 > "$work/b"
wait "$first"
wait "$locker"
test "$(cat "$work/a")" = 3
cmp "$work/a" "$work/b"
if mutate 2 2>"$work/stale"; then exit 1; fi
grep -q revision_conflict "$work/stale"
test "$(sql -c 'SELECT count(*) FROM budget_private.requests')" = 1
sql -c "INSERT INTO entries(household_id,month_id,type,category,actual)
  SELECT household_id,id,'planned','general',1 FROM months CROSS JOIN generate_series(1,1005)"
test "$(sql -c "SET ROLE authenticated; SET request.jwt.claims='{\"sub\":\"00000000-0000-0000-0000-000000000001\"}';
  SELECT jsonb_array_length(budget_member_snapshot('00000000-0000-0000-0000-000000000010',2027,1,1)->'entries')")" = 1006
echo 'Upgrade, MVCC, concurrent replay, revision conflict and 1006 entries passed'

node scripts/release-closure.cjs > "$work/closure-upgrade"
sql -f "$work/closure-upgrade"

# Additive metadata migration must leave the preceding family snapshot and balances intact.
old_goals=$(sql -c "SELECT budget_pots_private.goals_for('00000000-0000-0000-0000-000000000010')")
sql -f supabase/migrations/008_pot_goal_mode.sql
test "$(sql -c "SELECT budget_pots_private.goals_for('00000000-0000-0000-0000-000000000010')")" = "$old_goals"
mode=$(sql <<'SQL'
SET ROLE authenticated;
SET request.jwt.claims='{"sub":"00000000-0000-0000-0000-000000000001"}';
SELECT budget_pots_goal_write('00000000-0000-0000-0000-000000000010','00000000-0000-0000-0000-000000000099','edit','{"id":1,"goal_mode":"payments"}')#>>'{goal,goal_mode}';
SELECT budget_member_forecast_read('00000000-0000-0000-0000-000000000010')#>>'{inputs,goals,0,goal_mode}';
SQL
)
test "$mode" = 'payments
payments'
echo 'Goal mode metadata, membership and forecast read passed'

# A new read-only aggregate must not change old baselines or authorize direct reads.
old_inputs=$(sql -c "SELECT budget_forecast_private.inputs('00000000-0000-0000-0000-000000000010')")
sql -f supabase/migrations/009_goal_payment_progress.sql
test "$(sql -c "SELECT budget_forecast_private.inputs('00000000-0000-0000-0000-000000000010')-'paymentActuals'")" = "$old_inputs"
test "$(sql -c "SELECT has_function_privilege('authenticated','budget_pots_private.payment_actuals(uuid)','execute')")" = f
test "$(sql -c "SELECT public.budget_forecast_inputs('00000000-0000-0000-0000-000000000010')?'paymentActuals'")" = t
echo 'Actual pot payment progress aggregate preserves baseline and authorization'

# Simulate the verified production predecessor: two functions already PT409,
# closure still 40001. The historical clean chain is covered by PGlite.
sql <<'SQL'
DO $fixture$
DECLARE fn regprocedure;
BEGIN
  FOREACH fn IN ARRAY ARRAY['public.budget_mutate(uuid,uuid,text,jsonb)'::regprocedure,
    'budget_private.require_current_category()'::regprocedure] LOOP
    EXECUTE replace(pg_get_functiondef(fn),'ERRCODE=''40001''','ERRCODE=''PT409''');
  END LOOP;
END $fixture$;
SQL
test "$(sql -c "SELECT md5(prosrc) FROM pg_proc WHERE oid='public.budget_close_sprint(uuid,uuid,jsonb)'::regprocedure")" = 16b070ce73e86b21dd95ca8a6a0d7fbc
sql -f supabase/migrations/010_business_conflict_status.sql
test "$(sql -c "SELECT md5(prosrc) FROM pg_proc WHERE oid='public.budget_close_sprint(uuid,uuid,jsonb)'::regprocedure")" = e4e7ddeb46b2d2ace82a483825b0f96a
sql -f supabase/migrations/010_business_conflict_status.sql
if mutate 2 2>"$work/pt409-stale"; then exit 1; fi
grep -q "PT409:.*revision_conflict" "$work/pt409-stale"
test "$(sql -c 'SELECT count(*) FROM budget_private.requests')" = 1
echo 'Production-like conflict migration returns PT409 without writing a stale request'

sql -f supabase/migrations/012_close_sprint_plan.sql

# A fresh family, two concurrent distinct close requests against the same revisions.
# The transfer and receipt commit exactly once; the losing requester must reread.
sql <<'SQL'
INSERT INTO households(id,name) VALUES ('00000000-0000-0000-0000-000000000030','Closure');
INSERT INTO household_members VALUES ('00000000-0000-0000-0000-000000000030','00000000-0000-0000-0000-000000000002','owner');
WITH d AS (SELECT (statement_timestamp() AT TIME ZONE 'Europe/Kaliningrad')::date t),
c AS (SELECT CASE WHEN extract(day FROM t)<10 THEN (date_trunc('month',t)-interval '1 month')::date+24
    WHEN extract(day FROM t)<25 THEN date_trunc('month',t)::date+9 ELSE date_trunc('month',t)::date+24 END s FROM d),
p AS (SELECT s,CASE WHEN extract(day FROM s)=10 THEN (date_trunc('month',s)-interval '1 month')::date+24 ELSE date_trunc('month',s)::date+9 END prior FROM c)
INSERT INTO months(household_id,year,month,half,income)
SELECT '00000000-0000-0000-0000-000000000030',extract(year FROM v),extract(month FROM v),CASE extract(day FROM v) WHEN 10 THEN 1 ELSE 2 END,
  CASE WHEN v=prior THEN 100 ELSE 500 END
FROM p CROSS JOIN LATERAL (VALUES(prior),(s)) d(v);
SQL
sql -c "INSERT INTO public.entries(household_id,month_id,type,category,name,planned,actual) SELECT household_id,id,'planned','general','Food',40,50 FROM months WHERE household_id='00000000-0000-0000-0000-000000000030' ORDER BY year DESC,month DESC,half DESC LIMIT 1"
closure_payload=$(sql -c "WITH m AS (SELECT id, row_number() OVER(ORDER BY year,month,half) n FROM months WHERE household_id='00000000-0000-0000-0000-000000000030') SELECT jsonb_build_object('previous_id',max(id) FILTER(WHERE n=1),'next_id',max(id) FILTER(WHERE n=2),'previous_revision',1,'next_revision',1,'remaining',100,'category','general','destination',('next-entry-'||(SELECT id FROM entries WHERE household_id='00000000-0000-0000-0000-000000000030' AND name='Food')||'-1'),'confirmed_transfer',false,'payments','{}'::jsonb,'pots','{}'::jsonb) FROM m")
close_sprint() {
  sql <<SQL
SET ROLE authenticated;
SET request.jwt.claims='{"sub":"00000000-0000-0000-0000-000000000002"}';
SELECT budget_close_sprint('00000000-0000-0000-0000-000000000030','00000000-0000-0000-0000-00000000001$1','$closure_payload')#>>'{carried}';
SQL
}
sql <<'SQL' &
BEGIN;
SELECT 1 FROM households WHERE id='00000000-0000-0000-0000-000000000030' FOR UPDATE;
DO $$ BEGIN
 WHILE (SELECT count(*) FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE 'SELECT budget_close_sprint%')<2 LOOP
  PERFORM pg_sleep(.02);
  PERFORM pg_stat_clear_snapshot();
 END LOOP;
END $$;
COMMIT;
SQL
closure_locker=$!
until [ "$(sql -c "SELECT count(*) FROM pg_locks WHERE relation='households'::regclass AND mode='RowShareLock' AND granted")" = 1 ]; do kill -0 "$closure_locker"; sleep .05; done
(close_sprint 1 > "$work/closure-a" 2>"$work/closure-a-error" || true) &
first_close=$!
(close_sprint 2 > "$work/closure-b" 2>"$work/closure-b-error" || true)
wait "$first_close"
wait "$closure_locker"
test "$(cat "$work/closure-a" "$work/closure-b")" = 100
grep -q "PT409:.*revision_conflict" "$work/closure-a-error" "$work/closure-b-error"
test "$(sql -c "SELECT sum(carry_in)||'|'||sum(carry_out)||'|'||count(closed_at) FROM months WHERE household_id='00000000-0000-0000-0000-000000000030'")" = '100|100|1'
test "$(sql -c "SELECT count(*) FROM budget_private.requests WHERE operation='close_sprint'")" = 1
test "$(sql -c "SELECT planned||'|'||actual FROM entries WHERE household_id='00000000-0000-0000-0000-000000000030' AND name='Food'")" = '150|50'
echo 'Concurrent sprint closure: transfer and plan allocation committed exactly once'
