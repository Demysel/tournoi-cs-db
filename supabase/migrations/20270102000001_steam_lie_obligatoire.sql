-- Compte Steam lié obligatoire (choix de l'utilisateur : limite les erreurs de SteamID) : seul un SteamID vérifié
-- (liaison Steam OpenID, ou vérification par l'organisation dans Admin → Joueurs) permet d'inscrire l'équipe et
-- d'entrer sur le serveur du match. Le joueur ne saisit plus son SteamID à la main (inscription, profil).

-- Inscription d'équipe : chaque joueur doit avoir un compte Steam vérifié (les joueurs manquants sont nommés).
create or replace function public.register_team(p_tournament uuid, p_team uuid, p_rules_id uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_captain(p_team);
  v_t public.tournaments; v_s public.tournament_settings; v_team public.teams;
  v_reg public.tournament_registrations; v_rules uuid; v_starters int; v_subs int; v_id uuid;
begin
  select * into v_t from public.tournaments where id = p_tournament;
  if not found then raise exception 'Tournoi introuvable.'; end if;
  perform private.require_open_edition(p_tournament);
  select * into v_s from public.tournament_settings where tournament_id = p_tournament;
  select * into v_team from public.teams where id = p_team;
  if v_team.tournament_id <> p_tournament then raise exception 'Cette équipe a été créée pour une autre édition.'; end if;

  if v_t.status <> 'registration_open' then raise exception 'Les inscriptions ne sont pas ouvertes.'; end if;
  if v_t.registration_opens_at is not null and now() < v_t.registration_opens_at then
    raise exception 'Les inscriptions ouvriront le %.', private.paris(v_t.registration_opens_at);
  end if;
  if v_t.registration_closes_at is not null and now() > v_t.registration_closes_at then
    raise exception 'Les inscriptions sont closes depuis le %.', private.paris(v_t.registration_closes_at);
  end if;

  select * into v_reg from public.tournament_registrations where tournament_id = p_tournament and team_id = p_team;
  if v_reg.status in ('pending', 'approved') then raise exception 'Votre équipe est déjà inscrite.'; end if;
  if v_reg.status = 'rejected' then raise exception 'L''inscription de votre équipe a été refusée : contactez l''administration.'; end if;

  select id into v_rules from public.rules where tournament_id = p_tournament and status = 'published'
  order by version desc limit 1;
  if v_rules is null then raise exception 'Le règlement n''est pas encore publié : inscription impossible pour le moment.'; end if;
  if p_rules_id is distinct from v_rules then
    raise exception 'Le règlement a été mis à jour : relisez-le et acceptez la dernière version.';
  end if;

  if v_team.agency_id is null then raise exception 'Indiquez l''agence de rattachement de l''équipe.'; end if;
  select count(*) filter (where role = 'starter'), count(*) filter (where role = 'substitute')
    into v_starters, v_subs from public.team_members where team_id = p_team;
  if v_starters <> v_s.starters then
    raise exception 'Il faut exactement % titulaires (votre équipe en compte %).', v_s.starters, v_starters;
  end if;
  if v_subs > v_s.max_substitutes then raise exception 'Trop de remplaçants : % au maximum.', v_s.max_substitutes; end if;
  if exists (select 1 from public.team_members tm join public.profiles p on p.id = tm.profile_id
             where tm.team_id = p_team and not p.is_active) then
    raise exception 'Un membre de l''équipe a un compte désactivé.';
  end if;
  if exists (select 1 from public.team_members tm left join public.profile_private pp on pp.id = tm.profile_id
             where tm.team_id = p_team and (pp.steam_id64 is null or pp.steam_verified_at is null)) then
    raise exception 'Compte Steam non lié : %. Chaque joueur le lie depuis son profil (« Lier mon compte Steam »).',
      (select string_agg(p.steam_name, ', ' order by p.steam_name) from public.team_members tm
         join public.profiles p on p.id = tm.profile_id left join public.profile_private pp on pp.id = tm.profile_id
       where tm.team_id = p_team and (pp.steam_id64 is null or pp.steam_verified_at is null));
  end if;
  if v_s.require_same_agency and exists (
       select 1 from public.team_members tm join public.profiles p on p.id = tm.profile_id
       where tm.team_id = p_team and p.agency_id is distinct from v_team.agency_id) then
    raise exception 'Tous les joueurs doivent appartenir à l''agence de l''équipe.';
  end if;
  if v_s.max_teams is not null and (select count(*) from public.tournament_registrations
      where tournament_id = p_tournament and status in ('pending', 'approved')) >= v_s.max_teams then
    raise exception 'Le nombre maximal d''équipes (%) est atteint.', v_s.max_teams;
  end if;
  if v_s.max_teams_per_agency is not null and (select count(*) from public.tournament_registrations r
      join public.teams t on t.id = r.team_id
      where r.tournament_id = p_tournament and r.status in ('pending', 'approved') and t.agency_id = v_team.agency_id) >= v_s.max_teams_per_agency then
    raise exception 'Votre agence a déjà atteint le nombre maximal d''équipes (%).', v_s.max_teams_per_agency;
  end if;

  insert into public.tournament_registrations (tournament_id, team_id, status, registered_by, rules_id)
  values (p_tournament, p_team, 'pending', v_uid, v_rules)
  on conflict (tournament_id, team_id) do update
    set status = 'pending', registered_by = v_uid, rules_id = v_rules, created_at = now(), decided_at = null, decided_by = null, note = null
  returning id into v_id;
  insert into public.rule_acceptances (rules_id, profile_id, team_id) values (v_rules, v_uid, p_team)
  on conflict (rules_id, profile_id) do update set team_id = excluded.team_id, accepted_at = now();

  perform private.notify_admins('registration', 'Nouvelle inscription', v_team.name || ' demande à participer au tournoi.', '/admin/inscriptions');
  perform private.notify_team(p_team, false, 'registration', 'Inscription envoyée',
    'Votre équipe est inscrite à ' || v_t.name || ' : en attente de validation par l''administration.', '/tournoi');
  perform private.audit('registration.create', 'registration', v_id, p_tournament, jsonb_build_object('team_id', p_team, 'rules_id', v_rules));
  return v_id;
end $$;

-- Serveur de jeu : joueurs et spectateurs (administrateurs) seulement avec un SteamID vérifié.
create or replace function private.server_team(p_team uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', t.id::text, 'name', private.cvar_text(t.name),
    'players', coalesce((select jsonb_object_agg(pp.steam_id64, private.cvar_text(p.steam_name))
      from public.team_members tm join public.profiles p on p.id = tm.profile_id join public.profile_private pp on pp.id = p.id
      where tm.team_id = t.id and pp.steam_id64 is not null and pp.steam_verified_at is not null
        and p.id <> all (public.suspended_players(array(select profile_id from public.team_members where team_id = t.id)))), '{}'))
  from public.teams t where t.id = p_team;
$$;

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
      where p.role in ('admin', 'superadmin') and p.is_active and pp.steam_id64 is not null and pp.steam_verified_at is not null
        and not exists (select 1 from public.team_members tm where tm.profile_id = p.id and tm.team_id in (v_m.team_a_id, v_m.team_b_id))), '{}')),
    'cvars', jsonb_build_object(
      'hostname', left(private.cvar_text(private.team_name(v_m.team_a_id) || ' vs ' || private.team_name(v_m.team_b_id)), 60),
      'sv_password', '', -- pas de mot de passe : MatchZy expulse qui n'est pas dans la configuration
      'mp_overtime_enable', '1', -- jamais de match nul : prolongations jusqu'au vainqueur
      'matchzy_remote_log_url', v_site || '/api/cs2/evenements',
      'matchzy_remote_log_header_key', 'Authorization',
      'matchzy_remote_log_header_value', 'Bearer ' || r.token));
end $$;

-- Profil : plus de SteamID saisi par le joueur (le compte se lie par Steam).
drop function if exists public.update_my_profile(text, uuid, text, text, text, text);
create or replace function public.update_my_profile(p_steam_name text, p_agency_id uuid, p_first_name text, p_last_name text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user(); v_team uuid := private.team_of(v_uid);
begin
  p_steam_name := btrim(coalesce(p_steam_name, ''));
  p_first_name := btrim(coalesce(p_first_name, '')); p_last_name := btrim(coalesce(p_last_name, ''));
  if char_length(p_steam_name) not between 2 and 32 then raise exception 'Le pseudonyme Steam doit faire entre 2 et 32 caractères.'; end if;
  if char_length(p_first_name) not between 1 and 60 or char_length(p_last_name) not between 1 and 60 then
    raise exception 'Le prénom et le nom sont obligatoires (60 caractères maximum).';
  end if;
  if exists (select 1 from public.profiles where lower(steam_name) = lower(p_steam_name) and id <> v_uid) then
    raise exception 'Ce pseudonyme est déjà utilisé par un autre joueur.';
  end if;
  if p_agency_id is not null and not exists (select 1 from public.agencies where id = p_agency_id) then
    raise exception 'Agence inconnue.';
  end if;
  if v_team is not null and private.team_locked(v_team)
     and p_agency_id is distinct from (select agency_id from public.profiles where id = v_uid) then
    raise exception 'Votre équipe est engagée dans le tournoi : le changement d''agence passe par l''administration.';
  end if;
  update public.profiles set steam_name = p_steam_name, agency_id = p_agency_id where id = v_uid;
  update public.profile_private set first_name = p_first_name, last_name = p_last_name where id = v_uid;
end $$;

-- Création de compte : SteamID et lien Steam éventuellement envoyés ne sont plus lus (un SteamID d'un autre
-- pourrait sinon bloquer la liaison de son vrai propriétaire).
create or replace function private.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  m jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  v_agency uuid := private.try_uuid(m ->> 'agency_id');
  v_steam text := left(btrim(coalesce(m ->> 'steam_name', '')), 32);
begin
  if v_agency is not null and not exists (select 1 from public.agencies where id = v_agency) then
    v_agency := null;
  end if;
  if char_length(v_steam) < 2 then v_steam := 'Joueur'; end if;
  -- Pseudonyme déjà pris : suffixe court (jamais deux joueurs avec le même nom affiché), modifiable dans le profil.
  if exists (select 1 from public.profiles where lower(steam_name) = lower(v_steam)) then
    v_steam := left(v_steam, 27) || '-' || left(replace(new.id::text, '-', ''), 4);
  end if;

  insert into public.profiles (id, steam_name, agency_id) values (new.id, v_steam, v_agency);
  insert into public.profile_private (id, first_name, last_name)
  values (new.id, left(btrim(coalesce(m ->> 'first_name', '')), 60), left(btrim(coalesce(m ->> 'last_name', '')), 60));
  return new;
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
