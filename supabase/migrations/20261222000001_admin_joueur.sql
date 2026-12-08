-- Un administrateur qui joue dans l'une des deux équipes du match est joueur sur le serveur, jamais spectateur
-- (sinon MatchZy pouvait le placer en spectateur ; constaté en préparant le test réel à deux administrateurs).
create or replace function public.server_match_config(p_no int, p_token text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r private.match_servers; v_m public.matches; v_maps jsonb; v_min int; v_site text := (select site_url from private.app_config);
begin
  select * into r from private.match_servers where no = p_no and token = p_token and status <> 'finished';
  if not found then return null; end if;
  select * into v_m from public.matches where id = r.match_id;
  -- Première lecture par MatchZy : le match est chargé ; les deux équipes sont prévenues.
  if r.loaded_at is null then
    update private.match_servers set loaded_at = now(), load_error = null, updated_at = now() where match_id = r.match_id;
    perform private.notify_team(t, false, 'match_ready', 'Serveur prêt : rejoignez la partie',
      private.match_label(r.match_id) || ' : le serveur de jeu attend les joueurs. Ouvrez la page du match et cliquez sur « Rejoindre la partie ».',
      '/matchs/' || r.match_id, r.match_id)
    from unnest(array[v_m.team_a_id, v_m.team_b_id]) t;
  end if;
  v_maps := private.server_maps(r.match_id);
  v_min := coalesce((select min_players from public.tournament_settings where tournament_id = v_m.tournament_id), 5);
  return jsonb_build_object(
    'matchid', r.no,
    'team1', private.server_team(v_m.team_a_id),
    'team2', private.server_team(v_m.team_b_id),
    'num_maps', case v_m.format when 'bo1' then 1 when 'bo3' then 3 else 5 end,
    'maplist', (select jsonb_agg(x ->> 'server' order by o) from jsonb_array_elements(v_maps) with ordinality e(x, o)),
    'map_sides', (select jsonb_agg(x ->> 'side' order by o) from jsonb_array_elements(v_maps) with ordinality e(x, o)),
    'skip_veto', true,
    'clinch_series', true,
    'players_per_team', v_min,
    'min_players_to_ready', v_min,
    'spectators', jsonb_build_object('players', coalesce((select jsonb_object_agg(pp.steam_id64, private.cvar_text(p.steam_name))
      from public.profiles p join public.profile_private pp on pp.id = p.id
      where p.role in ('admin', 'superadmin') and p.is_active and pp.steam_id64 is not null
        and not exists (select 1 from public.team_members tm where tm.profile_id = p.id and tm.team_id in (v_m.team_a_id, v_m.team_b_id))), '{}')),
    'cvars', jsonb_build_object(
      'hostname', left(private.cvar_text(private.team_name(v_m.team_a_id) || ' vs ' || private.team_name(v_m.team_b_id)), 60),
      'sv_password', '', -- pas de mot de passe : MatchZy expulse qui n'est pas dans la configuration
      'mp_overtime_enable', '1', -- jamais de match nul : prolongations jusqu'au vainqueur
      'matchzy_remote_log_url', v_site || '/api/cs2/evenements',
      'matchzy_remote_log_header_key', 'Authorization',
      'matchzy_remote_log_header_value', 'Bearer ' || r.token));
end $$;

-- Droits (identique aux migrations précédentes).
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
