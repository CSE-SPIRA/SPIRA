#!/usr/bin/env bash
set -euo pipefail

fail() { printf '%s\n' "$*" >&2; exit 1; }
phase() { printf '%s %s\n' "$(date -u +'%Y-%m-%dT%H:%M:%SZ')" "$*"; }

[[ $# == 1 && $1 =~ ^kb-v([0-9]+)$ ]] || fail 'Usage: ./kb-sync.sh kb-vN'
target=$1
version=${BASH_REMATCH[1]}
statement_timeout=${STATEMENT_TIMEOUT:-20min}
[[ $statement_timeout =~ ^[0-9]*[1-9][0-9]*(ms|s|min|h)?$ ]] ||
  fail 'STATEMENT_TIMEOUT must be a positive PostgreSQL duration, such as 20min or 30000ms.'

cd -- "$(dirname -- "$0")"
export PGCONNECT_TIMEOUT=${PGCONNECT_TIMEOUT:-10}
parameter() {
  aws ssm get-parameter --region ap-northeast-2 --name "$1" --with-decryption --query Parameter.Value --output text
}

csv=
child=
cleanup() {
  local status=$?
  trap - EXIT
  trap '' INT TERM
  if [[ -n $child ]]; then
    kill -TERM "$child" 2>/dev/null || true
    wait "$child" || true
  fi
  if [[ -n $csv ]]; then
    rm -f -- "$csv" "$csv.neon" "$csv.rds" || status=1
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

run_psql() {
  local status=0
  # Neon rejects startup options. Track the client so a signal can interrupt the wait.
  env -u PGOPTIONS psql -X -w -v ON_ERROR_STOP=1 "$@" <&0 &
  child=$!
  wait "$child" || status=$?
  child=
  return "$status"
}

umask 077
csv=$(mktemp ./kb-sync.XXXXXXXX)
cols='case_id, source, items, intent_id, intent_text, situation, "when", household, basket_emb, kb_version, household_id, home_did, verdict, task_feedback, created_at'
filter="source = 'synthetic' AND substring(kb_version from '^kb-v([0-9]+)\$')::int <= $version"

phase "Export $target from Neon"
neon=${NEON_URL:-$(parameter /spira-admin/NEON_KB_URL)}
run_psql -At -F $'\t' "$neon" >"$csv.neon" <<SQL
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '$statement_timeout';
SELECT 'COUNT', kb_version, count(*) FROM public.cases WHERE $filter GROUP BY kb_version;
\copy (SELECT $cols FROM public.cases WHERE $filter) TO '$csv' CSV
COMMIT;
SQL

phase 'Validate export'
snapshot_count=$(awk -F '\t' '$1 == "COUNT" {sum += $3} END {print sum+0}' "$csv.neon")
export_count=$(awk '$1 == "COPY" && NF == 2 {print $2}' "$csv.neon")
[[ $export_count =~ ^[0-9]+$ && $export_count == "$snapshot_count" && $export_count -gt 0 ]] ||
  fail "Invalid Neon export: COPY exported ${export_count:-unknown} rows, snapshot contained $snapshot_count. Expected matching nonzero counts."
awk -F '\t' -v target="$target" '$1 == "COUNT" && $2 == target && $3 > 0 {found = 1} END {exit !found}' "$csv.neon" ||
  fail "Neon has no synthetic rows for $target."
printf 'Neon snapshot and COPY: %s rows\n' "$export_count"

master=${MASTER_URL:-$(parameter /spira-admin/MASTER_DATABASE_URL)}
phase 'Stage export in RDS'
run_psql -qAt "$master" <<SQL
BEGIN;
SET LOCAL statement_timeout = '$statement_timeout';
SET LOCAL client_connection_check_interval = '1s';
CREATE TEMP TABLE sync_in (LIKE public.cases INCLUDING DEFAULTS) ON COMMIT DROP;
\copy sync_in ($cols) FROM '$csv' CSV
SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') || ' Insert missing cases';
INSERT INTO public.cases ($cols)
SELECT $cols FROM sync_in s WHERE NOT EXISTS (SELECT 1 FROM public.cases c WHERE c.case_id = s.case_id)
ON CONFLICT (case_id) DO NOTHING;
\set inserted :ROW_COUNT
COMMIT;
\echo Rows inserted: :inserted
SQL

phase 'Analyze cases'
run_psql -q "$master" <<SQL
BEGIN;
SET LOCAL statement_timeout = '$statement_timeout';
ANALYZE public.cases;
COMMIT;
SQL

phase "Verify synthetic counts through $target"
run_psql -qAt -F $'\t' "$master" >"$csv.rds" <<SQL
BEGIN READ ONLY;
SET LOCAL statement_timeout = '$statement_timeout';
SELECT 'COUNT', kb_version, count(*) FROM public.cases WHERE $filter GROUP BY kb_version;
COMMIT;
SQL

printf '%-12s %8s %8s  %s\n' Version Neon RDS Status
if ! awk -F '\t' '
  FILENAME == ARGV[1] && $1 == "COUNT" { neon[$2] = $3 }
  FILENAME == ARGV[2] && $1 == "COUNT" { rds[$2] = $3 }
  END {
    for (version in rds) {
      if (!(version in neon)) neon[version] = 0
    }
    for (version in neon) {
      expected = neon[version] + 0
      actual = rds[version] + 0
      status = "OK"
      if (actual > expected) status = "RDS has more rows than Neon"
      if (actual < expected) status = "RDS has fewer rows than Neon"
      if (actual != expected) mismatch = 1
      printf "%-12s %8d %8d  %s\n", version, expected, actual, status
    }
    exit mismatch
  }
' "$csv.neon" "$csv.rds" | LC_ALL=C sort -k1.5,1n; then
  fail 'RDS synthetic counts differ from the Neon snapshot.'
fi
