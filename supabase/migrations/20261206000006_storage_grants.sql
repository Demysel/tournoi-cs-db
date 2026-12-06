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

-- Logos d'équipe : bucket public (affichés sur le site), 1 Mo, images seulement. Chemin : <team_id>/<fichier>.
-- Dépôt, remplacement et suppression : capitaine de l'équipe ou administration.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('team-logos', 'team-logos', true, 1048576, array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do nothing;

create policy logos_read on storage.objects for select to anon, authenticated using (bucket_id = 'team-logos');
create policy logos_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'team-logos' and (public.is_admin() or exists (
    select 1 from public.teams t where t.id = private.try_uuid((storage.foldername(name))[1]) and t.captain_id = auth.uid())));
create policy logos_update on storage.objects for update to authenticated
  using (bucket_id = 'team-logos' and (public.is_admin() or exists (
    select 1 from public.teams t where t.id = private.try_uuid((storage.foldername(name))[1]) and t.captain_id = auth.uid())));
create policy logos_delete on storage.objects for delete to authenticated
  using (bucket_id = 'team-logos' and (public.is_admin() or exists (
    select 1 from public.teams t where t.id = private.try_uuid((storage.foldername(name))[1]) and t.captain_id = auth.uid())));

-- Fonctions RPC : réservées aux utilisateurs connectés (chaque fonction vérifie ensuite les droits).
revoke execute on all functions in schema public from public, anon;
grant execute on all functions in schema public to authenticated;
grant execute on function public.is_admin() to anon;

revoke execute on all functions in schema private from public, anon, authenticated;
grant execute on function
  private.team_of(uuid), private.is_team_member(uuid), private.shares_team_with(uuid),
  private.is_match_participant(uuid), private.is_match_captain(uuid), private.try_uuid(text)
  to anon, authenticated;
