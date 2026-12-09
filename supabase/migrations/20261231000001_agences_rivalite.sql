-- =============================================================================
-- Rivalité entre agences (demande de l'utilisateur) : l'agence se voit sans ouvrir la fiche de l'équipe.
-- * Discord : un rôle par agence (choix de l'utilisateur : l'agence propre du joueur, celle de son profil), donné aux
--   joueurs liés membres d'une équipe en cours ; non regroupé dans la liste des membres (les titres restent par équipe),
--   non mentionnable. Rôle retiré quand l'agence n'a plus de joueur, renommé avec l'agence.
-- * Messages Discord : agences des deux équipes sous le titre (programmation, début, résultat), agence de l'adversaire
--   dans le rappel.
-- =============================================================================
create function private.team_agency(p_team uuid) returns text
language sql stable security definer set search_path = '' as $$
  select a.name from public.teams t join public.agencies a on a.id = t.agency_id where t.id = p_team;
$$;

-- « -# Hendaye vs Lille » sous le titre ; vide si aucune des deux équipes n'a d'agence.
create function private.discord_agencies(p_a uuid, p_b uuid) returns text
language sql stable set search_path = '' as $$
  select case when private.team_agency(p_a) is null and private.team_agency(p_b) is null then ''
              else E'\n-# ' || coalesce(private.team_agency(p_a), '?') || ' vs ' || coalesce(private.team_agency(p_b), '?') end;
$$;

drop trigger discord_touch on public.profiles;
create trigger discord_touch after update of role, is_active, steam_name, agency_id on public.profiles for each statement execute function private.discord_touch();
create trigger discord_touch after update of name, is_active on public.agencies for each statement execute function private.discord_touch();

create or replace function private.discord_desired(p_profile uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  with p as (select * from public.profiles where id = p_profile),
  t as (select at.*, tr.status, tr.created_at as ed from private.discord_active_teams() at
        join public.tournaments tr on tr.id = at.tournament_id
        join public.team_members tm on tm.team_id = at.id and tm.profile_id = p_profile),
  main as (select left(coalesce(tag, name), 20) as label from t order by (status = 'in_progress') desc, ed desc limit 1)
  select jsonb_build_object(
    'nick', case when (select label from main) is null then (select steam_name from p)
                 else left((select steam_name from p), 29 - char_length((select label from main))) || ' [' || (select label from main) || ']' end,
    'orga', (select role in ('admin', 'superadmin') from p),
    'captain', exists (select 1 from t where t.captain_id = p_profile),
    'teams', coalesce((select jsonb_agg(t.id) from t), '[]'),
    -- Agence propre du joueur (choix de l'utilisateur), seulement s'il joue dans une équipe en cours.
    'agency', case when exists (select 1 from t) then (select a.id from public.agencies a where a.id = (select agency_id from p) and a.is_active) end)
  from p where (select is_active from p);
$$;

create or replace function public.discord_sync_state(p_token text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare c private.app_config; v_rules public.rules;
begin
  if not private.discord_sync_ok(p_token) then return null; end if;
  select * into c from private.app_config;
  if c.discord ->> 'guild' is null then return jsonb_build_object('error', 'Discord n''est pas relié.'); end if;
  if c.discord_sync_started > now() - interval '3 minutes' then return jsonb_build_object('busy', true); end if;
  update private.app_config set discord_sync_started = now() where id;
  select * into v_rules from public.rules where tournament_id = private.current_tournament() and status = 'published'
    order by version desc limit 1;
  return jsonb_build_object(
    'guild', c.discord ->> 'guild', 'site_url', c.site_url, 'dirty', c.discord_dirty,
    'edition', (select name from public.tournaments where id = private.current_tournament()),
    'teams', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name) order by t.name) from private.discord_active_teams() t), '[]'),
    -- Agences d'au moins un joueur lié (Discord) membre d'une équipe en cours : un rôle chacune.
    'agencies', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name) order by a.name) from public.agencies a
                          where a.is_active and exists (
                            select 1 from public.profiles p join public.profile_private pp on pp.id = p.id
                            join public.team_members tm on tm.profile_id = p.id join private.discord_active_teams() t on t.id = tm.team_id
                            where p.agency_id = a.id and p.is_active and pp.discord_id is not null)), '[]'),
    'members', coalesce((select jsonb_agg(jsonb_build_object('p', pp.id, 'd', pp.discord_id) || private.discord_desired(pp.id))
                         from public.profile_private pp join public.profiles p on p.id = pp.id
                         where pp.discord_id is not null and p.is_active), '[]'),
    'gone', coalesce((select jsonb_agg(jsonb_build_object('p', m.profile_id, 'd', m.discord_id)) from private.discord_members m
                      where not exists (select 1 from public.profile_private pp join public.profiles p on p.id = pp.id
                                        where pp.id = m.profile_id and pp.discord_id = m.discord_id and p.is_active)), '[]'),
    'objects', coalesce((select jsonb_object_agg(key, jsonb_build_object('id', discord_id, 'data', data - 'url')) from private.discord_objects), '{}'),
    'rules', case when v_rules.id is null then null else jsonb_build_object('version', v_rules.id::text || ':' || v_rules.version,
               'sections', v_rules.sections) end);
end $$;

create or replace function private.discord_match() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_a text; v_b text; v_w text; v_e jsonb; v_maps text[]; v_board text; v_link text := '/matchs/' || new.id;
        v_more text;
begin
  if new.is_bye or new.team_a_id is null or new.team_b_id is null then return null; end if;
  begin
    v_a := private.team_name(new.team_a_id); v_b := private.team_name(new.team_b_id);
    if new.status = 'scheduled' and new.scheduled_at is not null
       and (old.status is distinct from 'scheduled' or old.scheduled_at is distinct from new.scheduled_at) then
      select array_agg(x ->> 'map') into v_maps from jsonb_array_elements(private.server_maps(new.id)) x;
      v_e := private.discord_card(7314431,
        case when old.status = 'scheduled' then 'NOUVEL HORAIRE · ' else 'MATCH PROGRAMMÉ · ' end || upper(new.format::text),
        '## ' || v_a || ' vs ' || v_b || private.discord_agencies(new.team_a_id, new.team_b_id) || E'\n**' || private.discord_ts(new.scheduled_at, 'F') || E'**\n-# '
          || private.discord_ts(new.scheduled_at, 'R')
          || case new.format when 'bo3' then ' · les 3 cartes à la suite' when 'bo5' then ' · les 5 cartes à la suite' else '' end
          || coalesce(' · ' || nullif(private.discord_more('page du match', v_link), ''), ''),
        v_link, v_maps);
      perform private.discord_post('matchs', null, null, v_e);
      perform private.discord_post('hook:team:' || new.team_a_id, null, null, v_e);
      perform private.discord_post('hook:team:' || new.team_b_id, null, null, v_e);
    elsif new.status in ('completed', 'forfeit') and old.status not in ('completed', 'forfeit') and new.winner_id is not null then
      v_w := private.team_name(new.winner_id);
      if new.is_forfeit or new.status = 'forfeit' then
        perform private.discord_post('resultats', null, null, private.discord_card(16735581, 'RÉSULTAT · FORFAIT',
          '## ' || v_w || E' l''emporte par forfait\ncontre **'
            || private.team_name(case when new.winner_id = new.team_a_id then new.team_b_id else new.team_a_id end) || '**'
            || coalesce(' · ' || nullif(private.discord_more('page du match', v_link), ''), ''), v_link));
      else
        -- Tableau des scores carte par carte (largeur fixe dans un bloc de code), vainqueur de chaque carte.
        select array_agg(coalesce(x ->> 'map', 'Carte ' || o) order by o),
               string_agg(rpad(coalesce(x ->> 'map', 'Carte ' || o), 10) || lpad(coalesce(x ->> 'a', '?'), 2) || ' – '
                 || rpad(coalesce(x ->> 'b', '?'), 4)
                 || case when not ((x ->> 'a') ~ '^\d{1,4}$' and (x ->> 'b') ~ '^\d{1,4}$') then ''
                         when (x ->> 'a')::int > (x ->> 'b')::int then v_a
                         when (x ->> 'b')::int > (x ->> 'a')::int then v_b else 'égalité' end, E'\n' order by o)
          into v_maps, v_board
          from jsonb_array_elements(case when jsonb_typeof(new.maps) = 'array' then new.maps else '[]' end) with ordinality e(x, o);
        v_more := nullif(private.discord_more('détail du match', v_link), '');
        perform private.discord_post('resultats', null, null, private.discord_card(16756768, 'RÉSULTAT · ' || upper(new.format::text),
          '## ' || v_a || '  ' || coalesce(new.score_a, 0) || ' – ' || coalesce(new.score_b, 0) || '  ' || v_b
            || private.discord_agencies(new.team_a_id, new.team_b_id)
            || E'\n**' || v_w || E'** l''emporte' || coalesce(' · ' || v_more, '')
            || coalesce(E'\n```\n' || v_board || E'\n```', ''), v_link, v_maps));
      end if;
    end if;
  exception when others then raise warning 'Discord (match) : %', sqlerrm;
  end;
  return null;
end $$;

create or replace function private.discord_remind(p_match uuid, p_at timestamptz, p_team uuid, p_other uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_role text := (select discord_id from private.discord_objects where key = 'role:team:' || p_team);
        v_fmt text := (select format::text from public.matches where id = p_match);
        v_maps text[];
begin
  select array_agg(x ->> 'map') into v_maps from jsonb_array_elements(private.server_maps(p_match)) x;
  perform private.discord_post('hook:team:' || p_team, '<@&' || v_role || '>', v_role, private.discord_card(7314431,
    'RAPPEL · ' || upper(v_fmt),
    '## Contre ' || private.team_name(p_other) || ' ' || private.discord_ts(p_at, 'R')
      || coalesce(E'\n-# ' || private.team_agency(p_other), '')
      || E'\nDébut à **' || private.discord_ts(p_at, 't') || '**. Soyez prêts !'
      || case v_fmt when 'bo3' then E'\n**BO3** : les cartes s''enchaînent, prévoyez le temps de jouer tout le BO (jusqu''à 3 cartes).'
                    when 'bo5' then E'\n**BO5** : les cartes s''enchaînent, prévoyez le temps de jouer tout le BO (jusqu''à 5 cartes).' else '' end
      || coalesce(E'\n-# ' || nullif(private.discord_more('Page du match', '/matchs/' || p_match), ''), ''),
    '/matchs/' || p_match, v_maps));
end $$;

create or replace function private.discord_cron() returns int
language plpgsql security definer set search_path = '' as $$
declare r record; v_n int := 0; c private.app_config; v_e jsonb;
begin
  select * into c from private.app_config;
  if c.discord ->> 'guild' is not null and c.site_url is not null and c.discord_dirty is not null
     and (c.discord_sync_started is null or c.discord_sync_started < now() - interval '3 minutes')
     and (c.discord_sync_sent is null or c.discord_sync_sent < now() - interval '2 minutes') then
    perform net.http_post(c.site_url || '/api/discord/sync', '{}'::jsonb,
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || c.discord_sync_token),
      timeout_milliseconds := 120000);
    update private.app_config set discord_sync_sent = now() where id;
  end if;
  if c.discord ->> 'guild' is null then return 0; end if;
  for r in select m.id, m.scheduled_at, m.team_a_id, m.team_b_id, m.format from public.matches m
    where m.status in ('scheduled', 'in_progress') and not m.is_bye and m.team_a_id is not null and m.team_b_id is not null
      and m.scheduled_at between now() - interval '10 minutes' and now()
      and not exists (select 1 from private.discord_started s where s.match_id = m.id and s.scheduled_at = m.scheduled_at)
  loop
    insert into private.discord_started values (r.id, r.scheduled_at);
    v_e := private.discord_card(4054167, 'C''EST PARTI · ' || upper(r.format::text),
      '## ' || private.team_name(r.team_a_id) || ' vs ' || private.team_name(r.team_b_id)
        || private.discord_agencies(r.team_a_id, r.team_b_id) || E'\nLe match commence.'
        || coalesce(' ' || nullif(private.discord_more('Suivre le match', '/matchs/' || r.id), ''), ''),
      '/matchs/' || r.id);
    perform private.discord_post('matchs', null, null, v_e);
    perform private.discord_post('hook:team:' || r.team_a_id, null, null, v_e);
    perform private.discord_post('hook:team:' || r.team_b_id, null, null, v_e);
    v_n := v_n + 1;
  end loop;
  for r in select m.id, m.scheduled_at, m.team_a_id, m.team_b_id from public.matches m
    where m.status = 'scheduled' and not m.is_bye and m.team_a_id is not null and m.team_b_id is not null
      and m.scheduled_at > now() + interval '1 minute' and m.scheduled_at <= now() + interval '30 minutes'
      and not exists (select 1 from private.discord_reminded s where s.match_id = m.id and s.scheduled_at = m.scheduled_at)
  loop
    insert into private.discord_reminded values (r.id, r.scheduled_at);
    perform private.discord_remind(r.id, r.scheduled_at, r.team_a_id, r.team_b_id);
    perform private.discord_remind(r.id, r.scheduled_at, r.team_b_id, r.team_a_id);
  end loop;
  delete from private.discord_started where scheduled_at < now() - interval '30 days';
  delete from private.discord_reminded where scheduled_at < now() - interval '30 days';
  return v_n;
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
