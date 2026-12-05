#!/usr/bin/env bash
# Run one shell command on the SPIRA server over SSM and print its output. Used by the workflows and redeploy.sh.
# 사용: aws/on-server.sh '<command>'   (AWS 자격 증명과 AWS_REGION이 설정된 상태)
set -euo pipefail
INSTANCE=$(aws ec2 describe-instances \
  --filters 'Name=tag:project,Values=spira' 'Name=tag:Name,Values=spira-server' 'Name=instance-state-name,Values=running' \
  --query 'Reservations[].Instances[].InstanceId' --output text)
case "$INSTANCE" in ''|None|*[[:space:]]*) echo "서버를 하나로 정하지 못함: '$INSTANCE'" >&2; exit 1;; esac
ID=$(aws ssm send-command --instance-ids "$INSTANCE" --document-name AWS-RunShellScript \
  --parameters "$(python3 -c 'import json,sys;print(json.dumps({"commands":[sys.argv[1]],"executionTimeout":["3600"]}))' "$1")" \
  --query Command.CommandId --output text)
while :; do
  S=$(aws ssm get-command-invocation --command-id "$ID" --instance-id "$INSTANCE" --query Status --output text 2>/dev/null || echo Pending)
  case "$S" in Pending|InProgress|Delayed) sleep 10;; *) break;; esac
done
aws ssm get-command-invocation --command-id "$ID" --instance-id "$INSTANCE" \
  --query '[StandardOutputContent,StandardErrorContent]' --output text | tail -40
[ "$S" = Success ] || { echo "실패: $S" >&2; exit 1; }
