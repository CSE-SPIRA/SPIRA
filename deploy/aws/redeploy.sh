#!/usr/bin/env bash
# Bring the AWS server to origin/develop over SSM. Log in with the profile in AWS_PROFILE.
set -euo pipefail

if [ -z "${AWS_PROFILE:-}" ]; then
  echo 'AWS_PROFILE을 먼저 설정해 주세요.' >&2
  exit 1
fi

aws_cli() {
  aws --profile "$AWS_PROFILE" --region ap-northeast-2 "$@"
}

aws_cli sts get-caller-identity >/dev/null 2>&1 || {
  echo 'AWS 로그인이 필요해요: aws sso login --profile "$AWS_PROFILE"' >&2
  exit 1
}

INSTANCE=$(aws_cli ec2 describe-instances \
  --filters 'Name=tag:project,Values=spira' 'Name=tag:Name,Values=spira-server' 'Name=instance-state-name,Values=running' \
  --query 'Reservations[].Instances[].InstanceId' --output text)
case "$INSTANCE" in
  ''|None)
    echo '실행 중인 SPIRA 서버를 찾지 못했어요 (project=spira, Name=spira-server).' >&2
    exit 1
    ;;
  *[[:space:]]*)
    echo '실행 중인 SPIRA 서버가 여러 대라 배포 대상을 정할 수 없어요.' >&2
    exit 1
    ;;
esac

CMD='set -e
cd /opt/spira/SPIRA
git fetch -q origin develop
git checkout -q --detach FETCH_HEAD
git log --oneline -1
cd /opt/spira/deploy
./make-env.sh
docker compose build -q api
docker compose up -d
docker compose ps --format "{{.Service}} {{.Status}}"'
ID=$(aws_cli ssm send-command --instance-ids "$INSTANCE" --document-name AWS-RunShellScript \
  --parameters "$(python3 -c 'import json,sys;print(json.dumps({"commands":[sys.argv[1]],"executionTimeout":["1800"]}))' "$CMD")" \
  --query Command.CommandId --output text)
echo "EC2에서 빌드 중 (몇 분)…"
while :; do
  S=$(aws_cli ssm get-command-invocation --command-id "$ID" --instance-id "$INSTANCE" --query Status --output text 2>/dev/null || echo Pending)
  case "$S" in Pending|InProgress|Delayed) sleep 10;; *) break;; esac
done
aws_cli ssm get-command-invocation --command-id "$ID" --instance-id "$INSTANCE" --query '[StandardOutputContent,StandardErrorContent]' --output text | tail -20
[ "$S" = Success ] || { echo "실패: $S"; exit 1; }

SERVER_URL=${SPIRA_SERVER_URL:-https://api.spirademo.click}
for ((attempt = 1; attempt <= 30; attempt++)); do
  if curl -fsS -m 5 "${SERVER_URL%/}/health"; then
    echo
    echo "배포 끝"
    exit 0
  fi
  sleep 3
done
echo "health 가 아직 200이 아니에요"
exit 1
