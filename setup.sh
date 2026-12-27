#!/bin/sh
# Creates .env with a random password. Never changes a value already there.
set -eu
cd "$(dirname "$0")"
umask 077
touch .env
grep -q "^POSTGRES_PASSWORD=" .env || echo "POSTGRES_PASSWORD=$(openssl rand -hex 16)" >> .env
echo ".env is ready"
