#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if [ ! -d "node_modules" ]; then
  echo "의존성 패키지를 설치하고 있습니다..."
  npm install
fi

echo "CORAL BREAK 3D 서핑 게임을 실행합니다..."
exec npm run start
