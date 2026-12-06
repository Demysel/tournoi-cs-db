-- =============================================================================
-- Stockage privé des captures d'écran + droits d'exécution des fonctions.
-- =============================================================================

-- Captures : bucket privé, 5 Mo maximum, images seulement. Chemin : <match_id>/<fichier>.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('match-evidence', 'match-evidence', false, 5242880, array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do nothing;

-- Dépôt : capitaines des deux équipes du match. Lecture : membres des deux équipes et administration.
create policy evidence_upload on storage.objects for insert to authenticated
  with check (bucket_id = 'match-evidence'
              and private.is_match_captain(private.try_uuid((storage.foldername(name))[1])));
create policy evidence_read on storage.objects for select to authenticated
  using (bucket_id = 'match-evidence'
         and (private.is_match_participant(private.try_uuid((storage.foldername(name))[1])) or public.is_admin()));

-- Fonctions RPC : réservées aux utilisateurs connectés (chaque fonction vérifie ensuite les droits).
revoke execute on all functions in schema public from public, anon;
grant execute on all functions in schema public to authenticated;
grant execute on function public.is_admin() to anon;

revoke execute on all functions in schema private from public, anon, authenticated;
grant execute on function
  private.team_of(uuid), private.is_team_member(uuid), private.shares_team_with(uuid),
  private.is_match_participant(uuid), private.is_match_captain(uuid), private.try_uuid(text)
  to anon, authenticated;
