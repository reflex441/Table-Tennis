#!/usr/bin/env sh
# Pull the latest code, rebuild and restart the app (Oracle / any Linux server).
# Run from anywhere: sh ~/table-tennis/deploy/oracle/update.sh
set -e
cd "$(dirname "$0")/../.."
git pull --ff-only
docker compose -f deploy/oracle/docker-compose.yml --env-file .env up -d --build
# Old images take disk space after every rebuild.
docker image prune -f
docker compose -f deploy/oracle/docker-compose.yml --env-file .env ps
