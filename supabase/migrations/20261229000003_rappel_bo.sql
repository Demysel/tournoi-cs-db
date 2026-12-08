-- =============================================================================
-- BO3 / BO5 (demande de l'utilisateur) : le rappel Discord 30 minutes avant rappelle que toutes les cartes se jouent
-- à la suite et qu'il faut prévoir le temps de jouer tout le BO.
-- =============================================================================
create or replace function private.discord_remind(p_match uuid, p_at timestamptz, p_team uuid, p_other uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_role text := (select discord_id from private.discord_objects where key = 'role:team:' || p_team);
        v_fmt text := (select format::text from public.matches where id = p_match);
begin
  perform private.discord_post('hook:team:' || p_team,
    '⏰ ' || coalesce('<@&' || v_role || '> ', '') || 'Votre match contre **' || private.team_name(p_other) || '** commence dans '
      || greatest(1, ceil(extract(epoch from p_at - now()) / 60))::int || ' min (à '
      || to_char(p_at at time zone 'Europe/Paris', 'HH24:MI') || '). Soyez prêts !'
      || case v_fmt when 'bo3' then E'\n**BO3** : les cartes s''enchaînent, prévoyez le temps de jouer tout le BO (jusqu''à 3 cartes).'
                    when 'bo5' then E'\n**BO5** : les cartes s''enchaînent, prévoyez le temps de jouer tout le BO (jusqu''à 5 cartes).' else '' end
      || private.discord_link('/matchs/' || p_match),
    v_role);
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
