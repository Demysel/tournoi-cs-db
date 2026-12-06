#!/usr/bin/env bash
# Développement : réapplique les fonctions (migrations 0003 à 0005, idempotentes) sur la pile locale.
set -euo pipefail
cd "$(dirname "$0")/../supabase/local"; set -a; . ./.env; set +a
for f in ../migrations/2026120600000{3,4,5}_*.sql; do
  PGPASSWORD="$POSTGRES_PASSWORD" psql -h localhost -p 54322 -U postgres -d postgres -v ON_ERROR_STOP=1 -q -f "$f"
done
PGPASSWORD="$POSTGRES_PASSWORD" psql -h localhost -p 54322 -U postgres -d postgres -q -c "notify pgrst, 'reload schema'"
echo "Fonctions rechargées."
