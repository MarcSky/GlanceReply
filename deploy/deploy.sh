#!/usr/bin/env bash
# Copies the repository to the server, then builds and restarts the stack there.
# Usage: DEPLOY_HOST=root@your-server ./deploy/deploy.sh
set -euo pipefail

HOST="${DEPLOY_HOST:?set DEPLOY_HOST, for example DEPLOY_HOST=root@203.0.113.10}"
DIR="${DEPLOY_DIR:-/opt/glancereply}"

cd "$(dirname "$0")/.."

# rsync never deletes excluded paths on the server, so the server's own .env
# survives --delete and local secrets and databases are never uploaded.
rsync -az --delete \
  --exclude .git --exclude node_modules --exclude dist --exclude gallery-dist \
  --exclude .env --exclude '.env.*' --exclude /data --exclude '*.db' --exclude '*.db-*' \
  --exclude '*.ehpk' --exclude .scratch --exclude speach --exclude .idea --exclude .vscode --exclude .claude --exclude .DS_Store \
  ./ "$HOST:$DIR/"

ssh "$HOST" bash -s -- "$DIR" <<'EOF'
set -euo pipefail
cd "$1"
[ -f .env ] || { echo "missing $1/.env on the server" >&2; exit 1; }
docker compose --env-file .env -f deploy/compose.yml up -d --build --remove-orphans
docker image prune -f
docker compose --env-file .env -f deploy/compose.yml ps
EOF
