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
sql() { psql -X -qAt -v ON_ERROR_STOP=1 "$@"; }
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
