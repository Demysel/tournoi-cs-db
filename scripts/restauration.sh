#!/usr/bin/env bash
# Restauration d'une archive de scripts/sauvegarde.sh dans une base où les migrations du dépôt sont appliquées
# (le même projet Supabase, ou un nouveau). Les données de la base cible sont REMPLACÉES : comptes, éditions,
# équipes, matchs, journal… Les fichiers du stockage sont redéposés. Puis chaque table est recomptée.
#
# Variables : DB_URL, SUPABASE_URL, SUPABASE_SECRET_KEY, BACKUP_PASSPHRASE (voir sauvegarde.sh) ;
# CONFIRMER=RESTAURER pour ne pas poser la question (tests automatiques).
# Usage : scripts/restauration.sh sauvegarde-AAAA-MM-JJ-HHMM.tar.gz.gpg
set -euo pipefail
A="${1:?Usage : scripts/restauration.sh <archive .tar.gz.gpg>}"
: "${DB_URL:?DB_URL manquante}" "${SUPABASE_URL:?SUPABASE_URL manquante}"
: "${SUPABASE_SECRET_KEY:?SUPABASE_SECRET_KEY manquante}" "${BACKUP_PASSPHRASE:?BACKUP_PASSPHRASE manquante}"
W="$(mktemp -d)"; trap 'rm -rf "$W"' EXIT
gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 3 -o "$W/a.tgz" -d "$A" 3<<<"$BACKUP_PASSPHRASE" 2>/dev/null \
  || { echo "Déchiffrement impossible : phrase de chiffrement fausse ou archive abîmée." >&2; exit 1; }
tar -C "$W" -xzf "$W/a.tgz"
D="$W/sauvegarde"
q() { psql "$DB_URL" -v ON_ERROR_STOP=1 -v VERBOSITY=terse -qtAX "$@"; } # terse : pas de valeurs de lignes dans les messages d'erreur

echo "Sauvegarde du $(cat "$D/date.txt") → $(q -c "select current_database()") sur ${DB_URL##*@}"
if [ "${CONFIRMER:-}" != RESTAURER ]; then
  read -rp "Toutes les données de cette base seront remplacées. Tapez RESTAURER pour continuer : " c
  [ "$c" = RESTAURER ] || { echo "Abandon."; exit 1; }
fi

# Tables du site vidées (les comptes d'abord : leurs sessions suivent), puis rechargées sans déclencheurs
# (session_replication_role = replica : ni e-mails, ni profils recréés, ni contrôle d'ordre des clés étrangères).
# Seules les colonnes présentes des deux côtés sont reprises : une archive plus ancienne que le schéma se recharge.
{
  echo "begin;"
  echo "delete from auth.users where true;"
  echo "do \$\$ declare t text; begin
  select string_agg(format('%I.%I', table_schema, table_name), ', ') into t from information_schema.tables
   where table_type = 'BASE TABLE' and table_schema in ('public', 'private');
  execute 'truncate ' || t || ' cascade';
end \$\$;"
  echo "set local session_replication_role = replica;"
  echo "create temp table _j (d jsonb) on commit drop;"
  while read -r t _; do
    s="${t%%.*}"; n="${t#*.}"
    echo "\\copy _j from '$D/donnees/$t.jsonl'"
    cat <<SQL
do \$\$ declare c text; r text; begin
  select string_agg(quote_ident(column_name), ', ' order by ordinal_position),
         string_agg('r.' || quote_ident(column_name), ', ' order by ordinal_position) into c, r
    from information_schema.columns
   where table_schema = '$s' and table_name = '$n' and is_generated = 'NEVER'
     and column_name in (select jsonb_object_keys(d) from _j);
  if c is not null then
    execute format('insert into %I.%I (%s) overriding system value select %s from _j, jsonb_populate_record(null::%I.%I, _j.d) r',
                   '$s', '$n', c, r, '$s', '$n');
  end if;
end \$\$;
truncate _j;
SQL
  done < "$D/manifeste.txt"
  # Compteurs (identifiants numériques) repris après le plus grand identifiant rechargé.
  cat <<'SQL'
do $$ declare x record; m bigint; begin
  for x in select table_schema s, table_name t, column_name c from information_schema.columns
           where table_schema in ('public', 'private') and (is_identity = 'YES' or column_default like 'nextval(%') loop
    execute format('select max(%I) from %I.%I', x.c, x.s, x.t) into m;
    perform setval(pg_get_serial_sequence(format('%I.%I', x.s, x.t), x.c), coalesce(m, 0) + 1, false);
  end loop;
end $$;
commit;
SQL
} > "$W/import.sql"
q -f "$W/import.sql"

n=0
while IFS=$'\t' read -r bucket name mime; do
  [[ "$bucket/$name" =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._/-]+$ && "$name" != *..* ]] || { echo "Nom de fichier inattendu, arrêt : $bucket/$name" >&2; exit 1; }
  curl -fsS --retry 3 -o /dev/null -X POST -H "apikey: $SUPABASE_SECRET_KEY" -H "Authorization: Bearer $SUPABASE_SECRET_KEY" \
    -H "x-upsert: true" -H "Content-Type: $mime" --data-binary "@$D/fichiers/$bucket/$name" \
    "$SUPABASE_URL/storage/v1/object/$bucket/$name"
  n=$((n + 1))
done < "$D/fichiers/liste.tsv"

# Vérification : chaque table a le même nombre de lignes que dans l'archive, chaque fichier est présent.
ecarts=0
while read -r t attendu; do
  trouve=$(q -c "select count(*) from $t")
  if [ "$trouve" = "$attendu" ]; then echo "ok      $t $trouve"; else echo "ÉCART   $t : $trouve au lieu de $attendu"; ecarts=$((ecarts + 1)); fi
done < "$D/manifeste.txt"
presents=$(q -c "create temp table _f (b text, n text, m text)" -c "\\copy _f from '$D/fichiers/liste.tsv'" \
  -c "select count(*) from _f join storage.objects o on o.bucket_id = _f.b and o.name = _f.n")
attendus=$(wc -l < "$D/fichiers/liste.tsv")
if [ "$presents" = "$attendus" ]; then echo "ok      fichiers du stockage $presents"; else echo "ÉCART   fichiers : $presents au lieu de $attendus"; ecarts=$((ecarts + 1)); fi
[ "$ecarts" = 0 ] || { echo "Restauration incomplète : $ecarts écart(s)." >&2; exit 1; }
echo "Restauration terminée et vérifiée ($n fichiers redéposés)."
echo "À refaire à la main : clé API Brevo (Administration → Site), jeton Hetzner et jetons Steam (Administration → Serveurs) ; jamais sauvegardés."
