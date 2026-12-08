-- =============================================================================
-- Discord : infos de match dans le salon privé de chaque équipe (demande de l'utilisateur).
-- * Chaque salon d'équipe reçoit un webhook créé par la synchronisation (clé « hook:team:<équipe> », adresse gardée
--   dans la base, jamais renvoyée : l'état de synchronisation la retire, l'enregistrement la conserve).
-- * Publié dans le salon de l'équipe : date du match fixée ou changée, « le match commence », et les notifications
--   d'équipe utiles à tous (poules, phase finale, veto et cartes, serveur prêt avec la commande « connect », résultat
--   validé, match nul, délais, inscription). Jamais : litiges, résultats à confirmer, propositions de créneau, sanctions,
--   effectif (réservés au capitaine ou à l'administration sur le site).
-- * Salons en lecture seule : les fils de discussion y sont aussi fermés (côté site, discord-sync.ts).
-- =============================================================================

-- Publication : salon de app_config.discord (annonces…) ou webhook d'une équipe (hook:team:<id>).
create or replace function private.discord_post(p_channel text, p_content text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_url text := coalesce((select discord ->> p_channel from private.app_config),
                               (select data ->> 'url' from private.discord_objects where key = p_channel));
        v_req bigint;
begin
  if v_url is null or coalesce(btrim(p_content), '') = '' then return; end if;
  begin
    v_req := net.http_post(v_url,
      body := jsonb_build_object('content', left(p_content, 2000), 'username', 'Tournoi CS2',
                                 'allowed_mentions', jsonb_build_object('parse', '[]'::jsonb)),
      timeout_milliseconds := 10000);
  exception when others then v_req := null; -- Discord ne doit jamais bloquer le site
  end;
  insert into private.discord_log (channel, content, request_id) values (p_channel, left(p_content, 2000), v_req);
  delete from private.discord_log where created_at < now() - interval '30 days';
end $$;

-- Notifications d'équipe : comme avant, plus le salon Discord de l'équipe pour les sujets utiles à tous.
create or replace function private.notify_team(p_team uuid, p_captain_only boolean, p_kind text, p_title text,
                                    p_body text, p_link text, p_match uuid default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v_connect text;
begin
  insert into public.notifications (user_id, kind, title, body, link, match_id, team_id, created_by)
  select u.id, p_kind, left(p_title, 140), left(coalesce(p_body, ''), 2000), p_link, p_match, p_team,
         (select id from public.profiles where id = auth.uid())
  from (
    select t.captain_id as id from public.teams t where t.id = p_team and p_captain_only
    union
    select tm.profile_id from public.team_members tm where tm.team_id = p_team and not p_captain_only
  ) u
  where u.id is not null;
  if p_team is null or p_kind not in ('groups', 'playoffs', 'phase', 'veto', 'match_ready', 'match_result', 'match_draw',
                                       'deadline', 'registration') then return; end if;
  if p_kind = 'match_ready' and p_match is not null then
    select gs.host || ':' || gs.port into v_connect from private.match_servers ms join public.game_servers gs on gs.id = ms.server_id
    where ms.match_id = p_match and ms.loaded_at is not null and ms.status <> 'finished';
  end if;
  perform private.discord_post('hook:team:' || p_team, '🔔 **' || p_title || '**' || coalesce(E'\n' || nullif(p_body, ''), '')
    || coalesce(E'\nConsole de CS2 : `connect ' || v_connect || '`', '') || coalesce(private.discord_link(p_link), ''));
end $$;

-- Matchs : comme avant (#matchs, #résultats), et la date aussi dans le salon des deux équipes.
create or replace function private.discord_match() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_a text; v_b text; v_maps text; v_msg text;
begin
  if new.is_bye or new.team_a_id is null or new.team_b_id is null then return null; end if;
  v_a := private.team_name(new.team_a_id); v_b := private.team_name(new.team_b_id);
  if new.status = 'scheduled' and new.scheduled_at is not null
     and (old.status is distinct from 'scheduled' or old.scheduled_at is distinct from new.scheduled_at) then
    v_msg := '📅 **' || v_a || '** vs **' || v_b || '** · ' || upper(new.format::text)
      || E'\n' || case when old.status = 'scheduled' then 'Nouvel horaire : ' else '' end || 'le ' || private.paris(new.scheduled_at)
      || private.discord_link('/matchs/' || new.id);
    perform private.discord_post('matchs', v_msg);
    perform private.discord_post('hook:team:' || new.team_a_id, v_msg);
    perform private.discord_post('hook:team:' || new.team_b_id, v_msg);
  elsif new.status in ('completed', 'forfeit') and old.status not in ('completed', 'forfeit') and new.winner_id is not null then
    if new.is_forfeit or new.status = 'forfeit' then
      perform private.discord_post('resultats', '🏳️ **' || private.team_name(new.winner_id) || '** l''emporte par forfait contre **'
        || private.team_name(case when new.winner_id = new.team_a_id then new.team_b_id else new.team_a_id end) || '**'
        || private.discord_link('/matchs/' || new.id));
    else
      select string_agg(coalesce(x ->> 'map', 'Carte ' || o) || ' ' || (x ->> 'a') || '-' || (x ->> 'b'), ' · ' order by o)
        into v_maps from jsonb_array_elements(case when jsonb_typeof(new.maps) = 'array' then new.maps else '[]' end) with ordinality e(x, o);
      perform private.discord_post('resultats', '✅ **' || v_a || '** ' || coalesce(new.score_a, 0) || ' - ' || coalesce(new.score_b, 0)
        || ' **' || v_b || '** · ' || upper(new.format::text)
        || case when new.format = 'bo1' then coalesce(' · ' || (new.maps -> 0 ->> 'map'), '') else coalesce(E'\n' || v_maps, '') end
        || E'\nVainqueur : **' || private.team_name(new.winner_id) || '**' || private.discord_link('/matchs/' || new.id));
    end if;
  end if;
  return null;
end $$;

-- Tâche de chaque minute : comme avant, « le match commence » aussi dans le salon des deux équipes.
create or replace function private.discord_cron() returns int
language plpgsql security definer set search_path = '' as $$
declare r record; v_n int := 0; c private.app_config; v_msg text;
begin
  select * into c from private.app_config;
  if c.discord ->> 'guild' is not null and c.site_url is not null and c.discord_dirty is not null
     and (c.discord_sync_started is null or c.discord_sync_started < now() - interval '3 minutes')
     and (c.discord_sync_sent is null or c.discord_sync_sent < now() - interval '2 minutes') then
    perform net.http_post(c.site_url || '/api/discord/sync', '{}'::jsonb,
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || c.discord_sync_token),
      timeout_milliseconds := 120000); -- le site peut être en veille
    update private.app_config set discord_sync_sent = now() where id;
  end if;
  if c.discord ->> 'guild' is null then return 0; end if;
  for r in select m.id, m.scheduled_at, m.team_a_id, m.team_b_id from public.matches m
    where m.status in ('scheduled', 'in_progress') and not m.is_bye and m.team_a_id is not null and m.team_b_id is not null
      and m.scheduled_at between now() - interval '10 minutes' and now()
      and not exists (select 1 from private.discord_started s where s.match_id = m.id and s.scheduled_at = m.scheduled_at)
  loop
    insert into private.discord_started values (r.id, r.scheduled_at);
    v_msg := '▶️ **' || private.team_name(r.team_a_id) || '** vs **' || private.team_name(r.team_b_id)
      || '** : le match commence !' || private.discord_link('/matchs/' || r.id);
    perform private.discord_post('matchs', v_msg);
    perform private.discord_post('hook:team:' || r.team_a_id, v_msg);
    perform private.discord_post('hook:team:' || r.team_b_id, v_msg);
    v_n := v_n + 1;
  end loop;
  delete from private.discord_started where scheduled_at < now() - interval '30 days';
  return v_n;
end $$;

-- État voulu : comme avant, sans les adresses des webhooks d'équipe (« url »).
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

-- Enregistrement : comme avant ; l'adresse d'un webhook déjà connu est gardée (le site ne la renvoie pas).
create or replace function public.discord_sync_save(p_token text, p_objects jsonb, p_members jsonb, p_dirty timestamptz, p_error text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not private.discord_sync_ok(p_token) then raise exception 'Accès refusé.'; end if;
  if p_objects is not null then
    delete from private.discord_objects where not (p_objects ? key);
    insert into private.discord_objects as o (key, discord_id, data)
      select key, value ->> 'id', coalesce(value -> 'data', '{}') from jsonb_each(p_objects) where value ->> 'id' ~ '^[0-9]{5,25}$'
    on conflict (key) do update set discord_id = excluded.discord_id, updated_at = now(),
      data = excluded.data || case when not excluded.data ? 'url' and o.discord_id = excluded.discord_id and o.data ? 'url'
                                   then jsonb_build_object('url', o.data -> 'url') else '{}' end
      where o.discord_id is distinct from excluded.discord_id or o.data - 'url' is distinct from excluded.data - 'url' or excluded.data ? 'url';
  end if;
  if p_members is not null then
    delete from private.discord_members where true;
    insert into private.discord_members (profile_id, discord_id)
      select (x ->> 'p')::uuid, x ->> 'd' from jsonb_array_elements(p_members) x
      where exists (select 1 from public.profiles where id = (x ->> 'p')::uuid)
    on conflict do nothing;
  end if;
  update private.app_config set discord_sync_started = null, discord_sync_error = left(p_error, 500),
    discord_sync_at = case when p_error is null then now() else discord_sync_at end,
    discord_dirty = case when p_error is null and discord_dirty is not distinct from p_dirty then null else discord_dirty end
  where id;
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
