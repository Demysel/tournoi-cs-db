-- =============================================================================
-- Image de chaque carte (demande de l'utilisateur : une image à la place des cercles dans le veto).
-- Déposée par l'administration dans Cartes et veto (bucket public « map-images », 1 Mo, PNG / JPEG / WebP ;
-- chemin <map_id>/<fichier>). Sans image, la tuile garde son dégradé.
-- =============================================================================
alter table public.maps add column image_url text
  check (image_url is null or (image_url ~ '^(https://|http://(localhost|127\.0\.0\.1)[:/])' and char_length(image_url) <= 500));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('map-images', 'map-images', true, 1048576, array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do nothing;

create policy map_images_read on storage.objects for select to anon, authenticated using (bucket_id = 'map-images');
create policy map_images_insert on storage.objects for insert to authenticated with check (bucket_id = 'map-images' and public.is_admin());
create policy map_images_update on storage.objects for update to authenticated using (bucket_id = 'map-images' and public.is_admin());
create policy map_images_delete on storage.objects for delete to authenticated using (bucket_id = 'map-images' and public.is_admin());

-- Pose ou retire (p_url vide) l'image d'une carte ; journalisé.
create function public.admin_set_map_image(p_id uuid, p_url text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_old text;
begin
  perform private.require_admin();
  p_url := nullif(btrim(coalesce(p_url, '')), '');
  if p_url is not null and (p_url !~ '^(https://|http://(localhost|127\.0\.0\.1)[:/])' or char_length(p_url) > 500) then
    raise exception 'Adresse d''image invalide.';
  end if;
  select image_url into v_old from public.maps where id = p_id for update;
  if not found then raise exception 'Carte introuvable.'; end if;
  update public.maps set image_url = p_url where id = p_id;
  perform private.audit('map.image', 'map', p_id, null, jsonb_build_object('before', v_old, 'after', p_url));
end $$;

-- Droits (identique aux migrations précédentes).
revoke execute on all functions in schema public from public, anon;
grant execute on all functions in schema public to authenticated;
grant execute on function public.is_admin(), public.site_notice(), public.suspended_players(uuid[]), public.team_stats(),
  public.public_matches(), public.public_registrations(), public.server_match_config(int, text),
  public.server_event(int, text, jsonb), public.server_load(int, text), public.server_load_result(int, text, text),
  public.servers_auto(), public.discord_sync_state(text), public.discord_sync_save(text, jsonb, jsonb, timestamptz, text),
  public.discord_ticket_info() to anon;
revoke execute on function public.send_auth_email(jsonb) from authenticated;
grant execute on function public.send_auth_email(jsonb) to supabase_auth_admin;
revoke execute on all functions in schema private from public, anon, authenticated;
grant execute on function private.team_of(uuid), private.is_team_member(uuid), private.shares_team_with(uuid),
  private.is_match_participant(uuid), private.is_match_captain(uuid), private.try_uuid(text),
  private.match_completed(uuid) to anon, authenticated;
