-- =============================================================================
-- Accueil Discord : chaque arrivant est tagué dans #bienvenue. Chaque minute, la tâche Discord appelle le site, qui
-- lit la liste des membres (« Server Members Intent ») et republie le message de bienvenue avec les nouveaux en tête.
-- Repère : heure d'arrivée du dernier membre accueilli (le premier passage la pose sans taguer personne).
-- =============================================================================

alter table private.app_config add column if not exists discord_welcome_since timestamptz,
  add column if not exists discord_welcome_error text;

-- État pour l'accueil (jeton de la tâche planifiée) : serveur, adresse du site, repère, salons et message du robot.
create or replace function public.discord_welcome_state(p_token text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare c private.app_config;
begin
  if p_token is null or not private.discord_sync_ok(p_token) then return null; end if;
  select * into c from private.app_config;
  if c.discord ->> 'guild' is null then return null; end if;
  if c.discord_sync_started > now() - interval '3 minutes' then return jsonb_build_object('busy', true); end if;
  return jsonb_build_object('guild', c.discord ->> 'guild', 'site_url', c.site_url, 'since', c.discord_welcome_since,
    'objects', coalesce((select jsonb_object_agg(key, jsonb_build_object('id', discord_id, 'data', data - 'url'))
                         from private.discord_objects where key like 'ch:%' or key = 'msg:bienvenue'), '{}'));
end $$;

-- Résultat de l'accueil : nouveau repère, message republié (même clé que la synchronisation), erreur éventuelle.
create or replace function public.discord_welcome_save(p_token text, p_since timestamptz, p_msg text, p_data jsonb, p_error text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_token is null or not private.discord_sync_ok(p_token) then raise exception 'Accès refusé.'; end if;
  update private.app_config set discord_welcome_since = coalesce(p_since, discord_welcome_since),
    discord_welcome_error = left(p_error, 500) where id;
  if p_msg ~ '^[0-9]{5,25}$' then
    insert into private.discord_objects (key, discord_id, data) values ('msg:bienvenue', p_msg, coalesce(p_data, '{}'))
    on conflict (key) do update set discord_id = excluded.discord_id, data = excluded.data, updated_at = now();
  end if;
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
  -- Accueil des arrivants (#bienvenue), chaque minute, jamais pendant une synchronisation en attente ou en cours.
  if c.discord ->> 'guild' is not null and c.site_url is not null and c.discord_dirty is null
     and (c.discord_sync_started is null or c.discord_sync_started < now() - interval '3 minutes') then
    perform net.http_post(c.site_url || '/api/discord/accueil', '{}'::jsonb,
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || c.discord_sync_token),
      timeout_milliseconds := 60000);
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

create or replace function public.admin_discord_status() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare c private.app_config;
begin
  perform private.require_admin();
  select * into c from private.app_config;
  return jsonb_build_object(
    'guild', c.discord ->> 'guild', 'name', c.discord ->> 'name',
    'channels', (select coalesce(jsonb_agg(k order by k), '[]') from jsonb_object_keys(coalesce(c.discord, '{}')) k where k not in ('guild', 'name')),
    'sync_at', c.discord_sync_at, 'sync_error', c.discord_sync_error, 'welcome_error', c.discord_welcome_error, 'dirty', c.discord_dirty,
    'linked', (select count(*) from public.profile_private where discord_id is not null),
    'teams', (select count(*) from private.discord_objects where key like 'role:team:%'),
    'log', (select coalesce(jsonb_agg(jsonb_build_object('channel', l.channel, 'content', l.content, 'at', l.created_at,
              'status', r.status_code, 'error', coalesce(r.error_msg, case when r.status_code >= 300 then left(r.content, 200) end))
              order by l.id desc), '[]')
            from (select * from private.discord_log order by id desc limit 15) l
            left join net._http_response r on r.id = l.request_id));
end $$;

-- Droits (identique aux migrations précédentes).
revoke execute on all functions in schema public from public, anon;
grant execute on all functions in schema public to authenticated;
grant execute on function public.is_admin(), public.site_notice(), public.suspended_players(uuid[]), public.team_stats(),
  public.public_matches(), public.public_registrations(), public.server_match_config(int, text),
  public.server_event(int, text, jsonb), public.server_load(int, text), public.server_load_result(int, text, text),
  public.servers_auto(), public.discord_sync_state(text), public.discord_sync_save(text, jsonb, jsonb, timestamptz, text),
  public.discord_ticket_info(), public.discord_welcome_state(text),
  public.discord_welcome_save(text, timestamptz, text, jsonb, text) to anon;
revoke execute on function public.send_auth_email(jsonb) from authenticated;
grant execute on function public.send_auth_email(jsonb) to supabase_auth_admin;
revoke execute on all functions in schema private from public, anon, authenticated;
grant execute on function private.team_of(uuid), private.is_team_member(uuid), private.shares_team_with(uuid),
  private.is_match_participant(uuid), private.is_match_captain(uuid), private.try_uuid(text),
  private.match_completed(uuid) to anon, authenticated;
