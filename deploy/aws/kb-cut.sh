#!/bin/sh
# 사용: ./kb-cut.sh kb-v4
set -e
CUT=${1:?KB 버전, 예: kb-v4}
N=$(echo "$CUT" | sed 's/^kb-v//')
R=ap-northeast-2
NEON=$(aws ssm get-parameter --region $R --name /spira-admin/NEON_KB_URL --with-decryption --query Parameter.Value --output text)
MASTER=$(aws ssm get-parameter --region $R --name /spira-admin/MASTER_DATABASE_URL --with-decryption --query Parameter.Value --output text)
COLS='case_id, source, items, intent_id, intent_text, situation, "when", household, basket_emb, kb_version, household_id, home_did, verdict, task_feedback, created_at'
WHERE="source='synthetic' AND substring(kb_version from '^kb-v([0-9]+)\$')::int <= $N"
F=/opt/spira/deploy/kb-cut.csv
psql "$NEON" -c "\copy (SELECT $COLS FROM cases WHERE $WHERE) TO '$F' CSV"
echo "Neon: $(psql "$NEON" -Atc "SELECT count(*) FROM cases WHERE $WHERE") 행 · 파일: $(wc -l < $F) 줄"
psql "$MASTER" -v ON_ERROR_STOP=1 <<SQL
SET maintenance_work_mem = '256MB';
BEGIN;
DELETE FROM cases WHERE source = 'synthetic';
\copy cases ($COLS) FROM '$F' CSV
COMMIT;
ANALYZE cases;
SQL
psql "$MASTER" -c "SELECT kb_version, count(*) FROM cases WHERE source='synthetic' GROUP BY 1 ORDER BY 1;"
rm -f $F
echo "서버 .env의 KB_VERSION을 $CUT 으로 맞추고 api를 재시작한다 (Parameter Store /spira/KB_VERSION → ./make-env.sh → docker compose up -d)"
