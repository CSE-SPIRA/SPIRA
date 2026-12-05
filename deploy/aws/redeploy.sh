#!/usr/bin/env bash
# 비상용: Actions 없이 노트북에서 서버를 SPIRA develop(또는 인자로 준 커밋)으로 올린다. 평소에는 .github/workflows/deploy.yml.
# 사용: AWS_PROFILE=<sso 프로필> deploy/aws/redeploy.sh [커밋]
set -euo pipefail
: "${AWS_PROFILE:?AWS_PROFILE을 먼저 설정해 주세요 (aws sso login --profile ...)}"
export AWS_REGION=ap-northeast-2
aws sts get-caller-identity >/dev/null 2>&1 || { echo "AWS 로그인이 필요해요: aws sso login --profile $AWS_PROFILE" >&2; exit 1; }
TARGET=${1:-$(git ls-remote https://github.com/CSE-SPIRA/SPIRA refs/heads/develop | cut -f1)}
HERE=$(cd "$(dirname "$0")" && pwd)
echo "서버를 $TARGET 으로 올립니다 (몇 분)…"
"$HERE/on-server.sh" "set -e
cd /opt/spira/SPIRA
git fetch -q origin
git checkout -q --detach $TARGET
git log --oneline -1
cd /opt/spira/deploy
./make-env.sh >/dev/null
docker compose build -q api
docker compose up -d
docker compose ps --format '{{.Service}} {{.Status}}'"
for i in $(seq 1 40); do curl -fsS -m 5 https://api.spirademo.click/health && break; sleep 3; done
curl -fsS -m 5 https://api.spirademo.click/health >/dev/null
aws ssm put-parameter --name /spira-deploy/SERVER_COMMIT --value "$TARGET" --type String --overwrite >/dev/null
echo; echo "배포 끝: $TARGET"
