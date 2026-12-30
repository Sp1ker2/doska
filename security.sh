#!/bin/sh
# Attacks the running system and checks that every attack fails.
set -u
cd "$(dirname "$0")"
url=${1:-http://localhost:8100}
bad=0
check() { # what, expected, got
  if [ "$2" = "$3" ]; then echo "ok    $1"; else echo "FAIL  $1: expected '$2', got '$3'"; bad=1; fi
}
code() { curl -s -o /dev/null -m 10 -w '%{http_code}' "$@"; }
header() { curl -sI "$1" | tr -d '\r' | grep -ic "^$2:"; }
inside() { service=$1; shift; docker compose exec -T "$service" "$@" >/dev/null 2>&1 && echo yes || echo no; }

asset=$(curl -s "$url/" | grep -oE '[^"]+\.js' | grep -v theme | head -1)
for path in / "/${asset#/}"; do
  for name in Content-Security-Policy X-Content-Type-Options Permissions-Policy; do check "$name on $path" 1 "$(header "$url$path" $name)"; done
done
check "a body of 1 MB" 413 "$(head -c 1000000 /dev/zero | code -X POST --data-binary @- "$url/api/boards")"
for s in server site; do
  check "$s does not run as root" no "$(inside $s sh -c '[ "$(id -u)" = 0 ]')"
  check "$s cannot change its files" no "$(inside $s sh -c 'touch /usr/local/bin/x || touch /etc/x')"
done
sleep 20 # only 12 new boards a minute are allowed, and the browser tests may have just made them
check "a request from another site" 403 "$(code -X POST -H 'Origin: https://evil.example' -H 'Sec-Fetch-Site: cross-site' "$url/api/boards")"
answer=$(curl -s -i -X POST "$url/api/boards" | tr -d '\r')
board=$(echo "$answer" | tail -1)
cookie=$(echo "$answer" | grep -i '^set-cookie: owner=')
owner=$(echo "$cookie" | sed 's/.*owner=\([^;]*\).*/\1/')
part() { echo "$board" | sed "s/.*\"$1\":\"\([^\"]*\)\".*/\1/"; }
change_key() { code -X POST -H "Cookie: owner=$1" "$url/api/boards/$(part id)/key"; }
guests() { code -X POST -d "{\"key\":\"$(part key)\"}" "$url/api/boards/$(part id)/guests"; }
check "scripts cannot read the owner's secret" 1 "$(echo "$cookie" | grep -c "HttpOnly; SameSite=Strict")"
check "the secret is not in the answer" 0 "$(echo "$board" | grep -c "$owner")"
check "behind https the cookie is only for https" 1 "$(curl -si -X POST -H 'X-Forwarded-Proto: https' "$url/api/boards" | grep -ic '^set-cookie:.*Secure')"
check "another site cannot act for the owner" 403 "$(code -X POST -H "Cookie: owner=$owner" -H 'Sec-Fetch-Site: cross-site' "$url/api/boards/$(part id)/key")"
check "a guest cannot change the key" 403 "$(change_key "$(part key)")"
check "the owner can" 200 "$(change_key "$owner")"
check "the old key gives nothing" 403 "$(guests)"
check "server cannot reach the internet" no "$(inside server wget -q -T 3 -O /dev/null https://example.com)"
check "the site cannot reach the database" no "$(inside site nc -z -w 2 postgres 5432)"
. ./.env
check "the server is not a superuser of the database" no "$(docker compose exec -T -e PGPASSWORD="$DOSKA_DB_PASSWORD" postgres psql -h 127.0.0.1 -U doska -tAc "COPY (SELECT 1) TO PROGRAM 'true'" >/dev/null 2>&1 && echo yes || echo no)"
exit $bad
