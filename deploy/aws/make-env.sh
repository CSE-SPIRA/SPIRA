#!/bin/sh
set -e
cd /opt/spira/deploy
aws ssm get-parameters-by-path --region ap-northeast-2 --path /spira/ --with-decryption \
  --query 'Parameters[].[Name,Value]' --output text \
  | sed 's#^/spira/##' | awk -F'\t' '{print $1"="$2}' > .env.new
chmod 600 .env.new && mv .env.new .env
cut -d= -f1 .env
