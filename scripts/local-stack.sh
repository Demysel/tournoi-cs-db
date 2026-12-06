#!/usr/bin/env bash
# Pile Supabase locale (dev + tests). Usage : scripts/local-stack.sh up|down|reset|migrate|env
set -euo pipefail
SELF="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
cd "$(dirname "$0")/../supabase/local"
ENV_FILE=.env

make_env() {
  [ -f "$ENV_FILE" ] && return
  node -e '
    const c = require("crypto");
    const secret = c.randomBytes(32).toString("hex");
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const jwt = (role) => { const h = b64({alg:"HS256",typ:"JWT"}), p = b64({role, iss:"supabase-local", iat:1700000000, exp:2100000000});
      return h+"."+p+"."+c.createHmac("sha256", secret).update(h+"."+p).digest("base64url"); };
    console.log(["POSTGRES_PASSWORD="+c.randomBytes(16).toString("hex"), "JWT_SECRET="+secret,
      "ANON_KEY="+jwt("anon"), "SERVICE_ROLE_KEY="+jwt("service_role"), "SITE_URL=http://localhost:3000"].join("\n"));
  ' > "$ENV_FILE"
}

psql_db() { set -a; . ./$ENV_FILE; set +a; PGPASSWORD="$POSTGRES_PASSWORD" psql -h localhost -p 54322 -U postgres -d postgres -v ON_ERROR_STOP=1 -q "$@"; }

wait_for() { # attend qu'une requête SQL renvoie "t"
  for _ in $(seq 1 120); do [ "$(psql_db -tAc "$1" 2>/dev/null || true)" = "t" ] && return; sleep 1; done
  echo "Délai dépassé : $1" >&2; exit 1
}

migrate() {
  for f in ../migrations/*.sql; do echo "→ $(basename "$f")"; psql_db -f "$f"; done
  psql_db -c "update private.app_config set mail_transport = 'mailpit', site_url = 'http://localhost:3000', mail_from = 'tournoi@example.test'"
  psql_db -c "notify pgrst, 'reload schema'"
}

write_app_env() {
  set -a; . ./$ENV_FILE; set +a
  cat > ../../.env.test.local <<EOT
# Généré par scripts/local-stack.sh — pile locale uniquement
NEXT_PUBLIC_SUPABASE_URL=http://localhost:54321
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=$ANON_KEY
SUPABASE_SERVICE_ROLE_KEY_TESTS_ONLY=$SERVICE_ROLE_KEY
LOCAL_DB_URL=postgres://postgres:$POSTGRES_PASSWORD@localhost:54322/postgres
MAILPIT_URL=http://localhost:54324
EOT
  [ -f ../../.env.local ] || grep -v SERVICE_ROLE ../../.env.test.local > ../../.env.local
}

case "${1:-up}" in
  up)
    make_env
    docker compose --env-file "$ENV_FILE" up -d
    wait_for "select to_regclass('auth.users') is not null and exists(select 1 from pg_proc where proname='uid')"
    wait_for "select to_regclass('storage.buckets') is not null and exists(select 1 from storage.migrations where name like '%')"
    sleep 2
    migrate
    write_app_env
    echo "Pile locale prête : API http://localhost:54321 · e-mails http://localhost:54324";;
  migrate) migrate;;
  down) docker compose --env-file "$ENV_FILE" down;;
  reset) docker compose --env-file "$ENV_FILE" down -v; "$SELF" up;;
  env) write_app_env;;
  *) echo "usage: $0 up|down|reset|migrate|env"; exit 1;;
esac
