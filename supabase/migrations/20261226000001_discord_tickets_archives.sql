-- =============================================================================
-- Tickets d'aide archivés (demande de l'utilisateur) : à la fermeture, tout le ticket est recopié dans un fil du salon
-- #archives-tickets (organisation seulement, créé par la synchronisation), puis le salon du ticket est supprimé.
-- Le site a besoin de l'identifiant de ce salon : ajouté aux identifiants utiles des boutons (aucun secret).
-- =============================================================================
create or replace function public.discord_ticket_info() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('guild', (select discord ->> 'guild' from private.app_config),
    'tickets', (select discord_id from private.discord_objects where key = 'cat:tickets'),
    'orga', (select discord_id from private.discord_objects where key = 'role:orga'),
    'archives', (select discord_id from private.discord_objects where key = 'ch:tickets-archives'));
$$;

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
