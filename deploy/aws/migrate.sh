#!/bin/sh
# The server tables and the app role on RDS, as run on 2026-12-01 (README step 3). Safe to run again.
set -e
cd /opt/spira/deploy
P() { aws ssm get-parameter --region ap-northeast-2 --name "$1" --with-decryption --query Parameter.Value --output text; }
MASTER=$(P /spira-admin/MASTER_DATABASE_URL)
docker compose run --rm --no-deps -e DATABASE_URL="$MASTER" -e LLM_PROVIDER=mock -e LLM_MODEL=mock api alembic upgrade head 2>&1 | tail -8
APPPW=$(P /spira-admin/APP_DB_PASSWORD)
psql "$MASTER" -v ON_ERROR_STOP=1 -q <<SQL
DO \$\$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='spira_app') THEN CREATE ROLE spira_app LOGIN PASSWORD '$APPPW'; END IF;
END \$\$;
GRANT CONNECT ON DATABASE spira TO spira_app;
GRANT USAGE ON SCHEMA public TO spira_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO spira_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO spira_app;
SQL
unset APPPW
psql "$MASTER" -Atc "SELECT extversion FROM pg_extension WHERE extname='vector'"
psql "$(P /spira/DATABASE_URL)" -Atc "SELECT 'app login ok, cases='||count(*) FROM cases"
