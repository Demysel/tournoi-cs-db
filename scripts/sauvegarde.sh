#!/usr/bin/env bash
# Sauvegarde complète : données de la base (une table = un fichier, lignes JSON, instantané cohérent),
# comptes (auth.users, auth.identities) et fichiers du stockage (captures, logos), dans une archive
# chiffrée (gpg, AES-256). Rien n'est affiché à part les noms de tables et les nombres de lignes.
#
# Variables : DB_URL (chaîne de connexion Postgres), SUPABASE_URL, SUPABASE_SECRET_KEY (clé secrète ou
# service_role : lecture des fichiers privés), BACKUP_PASSPHRASE (phrase de chiffrement).
# Usage : scripts/sauvegarde.sh [dossier de sortie]   → <dossier>/sauvegarde-AAAA-MM-JJ-HHMM.tar.gz.gpg
set -euo pipefail
: "${DB_URL:?DB_URL manquante}" "${SUPABASE_URL:?SUPABASE_URL manquante}"
: "${SUPABASE_SECRET_KEY:?SUPABASE_SECRET_KEY manquante}" "${BACKUP_PASSPHRASE:?BACKUP_PASSPHRASE manquante}"
OUT="$(cd "${1:-.}" && pwd)"
W="$(mktemp -d)"; trap 'rm -rf "$W"' EXIT
D="$W/sauvegarde"; mkdir -p "$D/donnees" "$D/fichiers"
q() { psql "$DB_URL" -v ON_ERROR_STOP=1 -v VERBOSITY=terse -qtAX "$@"; } # terse : pas de valeurs de lignes dans les messages d'erreur

TABLES=$(q -c "select table_schema || '.' || table_name from information_schema.tables
  where table_type = 'BASE TABLE' and (table_schema in ('public', 'private')
    or (table_schema = 'auth' and table_name in ('users', 'identities'))) order by 1")

# Une seule transaction en lecture : toutes les tables et la liste des fichiers au même instant.
{
  echo "begin isolation level repeatable read read only;"
  for t in $TABLES; do echo "\\copy (select to_jsonb(x) from $t x) to '$D/donnees/$t.jsonl'"; done
  echo "\\copy (select bucket_id, name, coalesce(metadata ->> 'mimetype', 'application/octet-stream') from storage.objects order by 1, 2) to '$D/fichiers/liste.tsv'"
  echo "commit;"
} > "$W/export.sql"
q -f "$W/export.sql"

date -u +"%Y-%m-%dT%H:%M:%SZ" > "$D/date.txt"
for t in $TABLES; do echo "$t $(wc -l < "$D/donnees/$t.jsonl")"; done > "$D/manifeste.txt"

n=0
while IFS=$'\t' read -r bucket name _; do
  [[ "$bucket/$name" =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._/-]+$ && "$name" != *..* ]] || { echo "Nom de fichier inattendu, arrêt : $bucket/$name" >&2; exit 1; }
  mkdir -p "$(dirname "$D/fichiers/$bucket/$name")"
  curl -fsS --retry 3 -o "$D/fichiers/$bucket/$name" -H "apikey: $SUPABASE_SECRET_KEY" -H "Authorization: Bearer $SUPABASE_SECRET_KEY" \
    "$SUPABASE_URL/storage/v1/object/$bucket/$name"
  n=$((n + 1))
done < "$D/fichiers/liste.tsv"

F="$OUT/sauvegarde-$(date -u +%Y-%m-%d-%H%M).tar.gz.gpg"
tar -C "$W" -czf - sauvegarde | gpg --batch --yes --pinentry-mode loopback --passphrase-fd 3 \
  --symmetric --cipher-algo AES256 -o "$F" 3<<<"$BACKUP_PASSPHRASE"
cat "$D/manifeste.txt"
echo "Fichiers du stockage : $n"
echo "Archive chiffrée : $F ($(du -h "$F" | cut -f1))"
