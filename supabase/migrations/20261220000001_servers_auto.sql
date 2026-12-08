-- Page d'un match : savoir si le site attribue lui-même les serveurs (au moins un serveur DatHost), pour annoncer le
-- serveur aux équipes avant l'attribution au lieu de la partie privée (audit UX, option A choisie par l'utilisateur).
create function public.servers_auto() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.game_servers where dathost)
$$;

-- Droits (identique aux migrations précédentes, plus servers_auto pour les visiteurs).
revoke execute on all functions in schema public from public, anon;
grant execute on all functions in schema public to authenticated;
grant execute on function public.is_admin(), public.site_notice(), public.suspended_players(uuid[]), public.team_stats(),
  public.public_matches(), public.public_registrations(), public.server_match_config(int, text),
  public.server_event(int, text, jsonb), public.server_load(int, text), public.server_load_result(int, text, text),
  public.servers_auto() to anon;
revoke execute on function public.send_auth_email(jsonb) from authenticated;
grant execute on function public.send_auth_email(jsonb) to supabase_auth_admin;
revoke execute on all functions in schema private from public, anon, authenticated;
grant execute on function private.team_of(uuid), private.is_team_member(uuid), private.shares_team_with(uuid),
  private.is_match_participant(uuid), private.is_match_captain(uuid), private.try_uuid(text),
  private.match_completed(uuid) to anon, authenticated;
