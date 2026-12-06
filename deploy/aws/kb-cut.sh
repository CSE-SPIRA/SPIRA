#!/usr/bin/env bash
set -euo pipefail

fail() { printf '%s\n' "$*" >&2; exit 1; }
phase() { printf '%s %s\n' "$(date -u +'%Y-%m-%dT%H:%M:%SZ')" "$*"; }

[[ ${1:-} =~ ^kb-v([0-9]+)$ && $# == 1 ]] || fail 'Usage: ./kb-cut.sh kb-vN'
version=${BASH_REMATCH[1]}
statement_timeout=${STATEMENT_TIMEOUT:-20min}
[[ $statement_timeout =~ ^[0-9]*[1-9][0-9]*(ms|s|min|h)?$ ]] ||
  fail 'STATEMENT_TIMEOUT must be a positive PostgreSQL duration, such as 20min or 30000ms.'
# RDS db.t4g.micro has about 100 MB free: a parallel HNSW build asks for a shared memory segment as large as
# maintenance_work_mem and fails. Build serially; what does not fit in memory is inserted on disk (slower, not fatal).
index_mem=${INDEX_MEMORY:-64MB}
[[ $index_mem =~ ^[1-9][0-9]*(kB|MB|GB)$ ]] || fail 'INDEX_MEMORY must be a PostgreSQL size, such as 64MB.'

cd -- "$(dirname -- "$0")"
free_kib=$(df -Pk . | awk 'NR == 2 {print $4}')
[[ $free_kib =~ ^[0-9]+$ && $free_kib -ge 2097152 ]] ||
  fail "KB export needs at least 2 GiB free in the script directory (available: ${free_kib:-unknown} KiB)."

parameter() {
  aws ssm get-parameter --region ap-northeast-2 --name "$1" --with-decryption --query Parameter.Value --output text
}
neon=${NEON_URL:-$(parameter /spira-admin/NEON_KB_URL)}
master=${MASTER_URL:-$(parameter /spira-admin/MASTER_DATABASE_URL)}
export PGOPTIONS="${PGOPTIONS:+$PGOPTIONS }-c statement_timeout=$statement_timeout"
export PGCONNECT_TIMEOUT=${PGCONNECT_TIMEOUT:-10}
psql_for_cut() { psql -X -w -v ON_ERROR_STOP=1 "$@"; }

csv=
child=
staging_attempted=
cleanup() {
  local status=$?
  trap - EXIT
  trap '' INT TERM PIPE
  if [[ -n $child ]]; then
    kill -TERM "$child" 2>/dev/null || true
    wait "$child" || true
  fi
  if [[ -n $csv ]]; then
    rm -f -- "$csv" "$csv.result" || status=1
  fi
  if [[ $status != 0 && -n $staging_attempted ]]; then
    # The staging transaction rolls back on disconnect. A committed stage
    # needs cleanup if the swap failed. Wait for the cut session to release its lock.
    if ! psql_for_cut -q "$master" <<'SQL'
BEGIN;
SET LOCAL lock_timeout = '10s';
SELECT pg_advisory_xact_lock(hashtext('spira:public.cases:kb-cut')) \gset
DROP TABLE IF EXISTS public.cases_next;
COMMIT;
SQL
    then
      printf '%s\n' 'Could not clean up cases_next. The next cut will replace it before loading.' >&2
    fi
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 141' PIPE
trap 'exit 143' TERM
umask 077
csv=$(mktemp ./kb-cut.XXXXXXXX)
cols='case_id, source, items, intent_id, intent_text, situation, "when", household, basket_emb, kb_version, household_id, home_did, verdict, task_feedback, created_at'
filter="source = 'synthetic' AND substring(kb_version from '^kb-v([0-9]+)\$')::int <= $version"
await_psql() {
  local status=0
  wait "$child" || status=$?
  child=
  return "$status"
}

phase "Export $1"
# Wait on an explicit child so TERM can cancel psql even during a long query.
# Neon's pooler refuses startup options (PGOPTIONS), so the timeout is set inside the transaction instead.
env -u PGOPTIONS psql -X -w -v ON_ERROR_STOP=1 -At "$neon" >"$csv.result" <<SQL &
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '$statement_timeout';
SELECT 'COUNT ' || count(*) FROM cases WHERE $filter;
\copy (SELECT $cols FROM cases WHERE $filter) TO '$csv' CSV
COMMIT;
SQL
child=$!
await_psql

phase 'Validate export'
snapshot_count=$(awk '$1 == "COUNT" && NF == 2 {print $2}' "$csv.result")
export_count=$(awk '$1 == "COPY" && NF == 2 {print $2}' "$csv.result")
[[ $export_count =~ ^[0-9]+$ && $snapshot_count =~ ^[0-9]+$ ]] ||
  fail 'Missing row count from the Neon snapshot or COPY result.'
[[ $export_count -gt 0 && $export_count == "$snapshot_count" ]] ||
  fail "Invalid Neon export: COPY exported $export_count rows, snapshot contained $snapshot_count. Expected matching nonzero counts."

psql -X -w -v ON_ERROR_STOP=1 -At "$master" \
  -c "SELECT count(*) FROM public.cases WHERE source = 'synthetic'" >"$csv.result" &
child=$!
await_psql
read -r rds_count <"$csv.result"
printf 'Neon snapshot and COPY: %s rows; current RDS synthetic rows: %s\n' "$export_count" "$rds_count"
if [[ ${ALLOW_SHRINK:-} != 1 && $export_count -lt $rds_count ]]; then
  fail "Neon exported $export_count rows, fewer than RDS's $rds_count. Set ALLOW_SHRINK=1 to allow this cut."
fi

staging_attempted=1
# Keep the advisory lock across staging and swap. Check for a cut that finished
# between the shell's validation and this session acquiring the lock.
PGOPTIONS="$PGOPTIONS -c client_connection_check_interval=1s" \
  psql -X -w -v ON_ERROR_STOP=1 -At "$master" \
    -v target="$1" -v export_count="$export_count" -v allow_shrink="${ALLOW_SHRINK:-0}" <<SQL &
SELECT pg_try_advisory_lock(hashtext('spira:public.cases:kb-cut')) AS cut_lock \gset
\if :cut_lock
\else
DO \$\$ BEGIN RAISE EXCEPTION 'Another KB cut is running'; END \$\$;
\endif
SELECT :'allow_shrink' = '1' OR count(*) <= :export_count AS size_ok
FROM public.cases WHERE source = 'synthetic' \gset
\if :size_ok
\else
DO \$\$ BEGIN RAISE EXCEPTION 'RDS grew after validation and now has more synthetic rows than the export'; END \$\$;
\endif

BEGIN;
DROP TABLE IF EXISTS public.cases_next;
CREATE TABLE public.cases_next (LIKE public.cases INCLUDING DEFAULTS INCLUDING CONSTRAINTS INCLUDING STORAGE INCLUDING COMMENTS);
SELECT clock_timestamp() || ' Copy into cases_next';
\copy public.cases_next ($cols) FROM '$csv' CSV
SELECT count(*) AS staged_count, count(*) = :export_count AS copy_ok FROM public.cases_next \gset
\if :copy_ok
\else
\echo Staging contains :staged_count rows; expected :export_count.
DO \$\$ BEGIN RAISE EXCEPTION 'Staging row count differs from the export'; END \$\$;
\endif

SET LOCAL maintenance_work_mem = '$index_mem';
SET LOCAL max_parallel_maintenance_workers = 0;
CREATE TEMP TABLE cut_indexes AS
SELECT indexname AS live_name, indexdef,
       'cases_next_' || row_number() OVER (ORDER BY indexname) AS next_name,
       'cases_prev_' || regexp_replace(indexname, '^cases_', '') AS prev_name
FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'cases';

-- pg_indexes emits the access method and definition after the CREATE INDEX header.
SELECT format('SELECT clock_timestamp() || %L', ' Build index ' || live_name),
       format('CREATE %sINDEX %I ON public.cases_next%s',
         CASE WHEN starts_with(indexdef, 'CREATE UNIQUE INDEX ') THEN 'UNIQUE ' ELSE '' END,
         next_name, substr(indexdef, strpos(indexdef, ' USING ')))
FROM cut_indexes ORDER BY live_name \gexec

-- LIKE copies check constraints. Restore the primary key using its rebuilt index.
SELECT format('ALTER TABLE public.cases_next ADD CONSTRAINT %I PRIMARY KEY USING INDEX %I', next_name, next_name)
FROM cut_indexes JOIN pg_class ON pg_class.oid = to_regclass(format('public.%I', live_name))
JOIN pg_constraint ON conindid = pg_class.oid
WHERE conrelid = 'public.cases'::regclass AND contype = 'p' \gexec

SELECT clock_timestamp() || ' Copy table grants';
-- Clear privileges applied by current default ACLs before copying the existing ones.
SELECT DISTINCT format('REVOKE ALL ON public.cases_next FROM %s',
         CASE WHEN grantee = 'PUBLIC' THEN 'PUBLIC' ELSE quote_ident(grantee) END)
FROM information_schema.table_privileges
WHERE table_schema = 'public' AND table_name = 'cases_next' AND grantee <> current_user \gexec
SELECT format('GRANT %s ON public.cases_next TO %s%s',
         privilege_type, CASE WHEN grantee = 'PUBLIC' THEN 'PUBLIC' ELSE quote_ident(grantee) END,
         CASE WHEN is_grantable = 'YES' THEN ' WITH GRANT OPTION' ELSE '' END)
FROM (
    SELECT grantee, privilege_type, is_grantable FROM information_schema.role_table_grants
    WHERE table_schema = 'public' AND table_name = 'cases'
    UNION
    SELECT grantee, privilege_type, is_grantable FROM information_schema.table_privileges
    WHERE table_schema = 'public' AND table_name = 'cases' AND grantee = 'PUBLIC'
) AS grants \gexec
COMMIT;

SELECT clock_timestamp() || ' Swap cases tables';
BEGIN;
SET LOCAL lock_timeout = '10s';
DO \$\$
DECLARE
  idx record;
BEGIN
  FOR attempt IN 1..5 LOOP
    BEGIN
      LOCK TABLE public.cases IN ACCESS EXCLUSIVE MODE;
      INSERT INTO public.cases_next SELECT * FROM public.cases WHERE source <> 'synthetic';
      DROP TABLE IF EXISTS public.cases_prev;
      ALTER TABLE public.cases RENAME TO cases_prev;
      FOR idx IN SELECT * FROM cut_indexes ORDER BY live_name LOOP
        EXECUTE format('ALTER INDEX public.%I RENAME TO %I', idx.live_name, idx.prev_name);
      END LOOP;
      ALTER TABLE public.cases_next RENAME TO cases;
      FOR idx IN SELECT * FROM cut_indexes ORDER BY live_name LOOP
        EXECUTE format('ALTER INDEX public.%I RENAME TO %I', idx.next_name, idx.live_name);
      END LOOP;
      RETURN;
    EXCEPTION WHEN lock_not_available THEN
      IF attempt = 5 THEN
        RAISE;
      END IF;
      RAISE NOTICE '% swap lock attempt %/5 timed out; retrying', clock_timestamp(), attempt;
    END;
  END LOOP;
END
\$\$;
COMMIT;

-- Preserve home rows added or edited since the cut when rolling back.
WITH rollback AS (
    SELECT format(
        'BEGIN; SET LOCAL statement_timeout = %L; SET LOCAL lock_timeout = 10000; '
        'LOCK TABLE public.cases IN ACCESS EXCLUSIVE MODE; '
        'DELETE FROM public.cases_prev WHERE source <> %L; '
        'INSERT INTO public.cases_prev SELECT * FROM public.cases WHERE source <> %L; '
        'DROP TABLE public.cases; ALTER TABLE public.cases_prev RENAME TO cases; %s COMMIT;',
        current_setting('statement_timeout'), 'synthetic', 'synthetic',
        string_agg(format('ALTER INDEX public.%I RENAME TO %I;', prev_name, live_name), ' ' ORDER BY live_name)
    ) AS sql
    FROM cut_indexes
)
SELECT 'Rollback RDS (with MASTER_URL set): psql -X -w -v ON_ERROR_STOP=1 "\$MASTER_URL" -c '
       || chr(39) || replace(sql, chr(39), chr(39) || '"' || chr(39) || '"' || chr(39)) || chr(39)
FROM rollback;

SELECT clock_timestamp() || ' Analyze cases';
ANALYZE public.cases;
SELECT kb_version || ' ' || count(*) FROM public.cases WHERE source = 'synthetic'
GROUP BY kb_version ORDER BY substring(kb_version from '^kb-v([0-9]+)\$')::int;
SQL
child=$!
await_psql
