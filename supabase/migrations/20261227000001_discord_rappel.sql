-- =============================================================================
-- Discord : rappel 30 minutes avant chaque match (demande de l'utilisateur), uniquement dans le salon privé de chacune
-- des deux équipes, en mentionnant le rôle de l'équipe (rôle créé « mentionnable » par la synchronisation). Rien dans
-- #matchs. Une fois par match et par horaire : un match reprogrammé est rappelé de nouveau.
-- =============================================================================
create table private.discord_reminded (
  match_id uuid not null references public.matches (id) on delete cascade,
  scheduled_at timestamptz not null,
  primary key (match_id, scheduled_at)
);

-- Publication : comme avant ; p_role (facultatif) = rôle Discord à mentionner, le seul autorisé à notifier.
drop function private.discord_post(text, text);
create function private.discord_post(p_channel text, p_content text, p_role text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare v_url text := coalesce((select discord ->> p_channel from private.app_config),
                               (select data ->> 'url' from private.discord_objects where key = p_channel));
        v_req bigint;
begin
  if v_url is null or coalesce(btrim(p_content), '') = '' then return; end if;
  begin
    v_req := net.http_post(v_url,
      body := jsonb_build_object('content', left(p_content, 2000), 'username', 'Tournoi CS2',
                                 'allowed_mentions', case when p_role ~ '^[0-9]{5,25}$'
                                   then jsonb_build_object('parse', '[]'::jsonb, 'roles', jsonb_build_array(p_role))
                                   else jsonb_build_object('parse', '[]'::jsonb) end),
      timeout_milliseconds := 10000);
  exception when others then v_req := null; -- Discord ne doit jamais bloquer le site
  end;
  insert into private.discord_log (channel, content, request_id) values (p_channel, left(p_content, 2000), v_req);
  delete from private.discord_log where created_at < now() - interval '30 days';
end $$;

-- Rappel dans le salon d'une équipe : « @Équipe, votre match contre X commence dans N min (à HH:MM). »
create function private.discord_remind(p_match uuid, p_at timestamptz, p_team uuid, p_other uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_role text := (select discord_id from private.discord_objects where key = 'role:team:' || p_team);
begin
  perform private.discord_post('hook:team:' || p_team,
    '⏰ ' || coalesce('<@&' || v_role || '> ', '') || 'Votre match contre **' || private.team_name(p_other) || '** commence dans '
      || greatest(1, ceil(extract(epoch from p_at - now()) / 60))::int || ' min (à '
      || to_char(p_at at time zone 'Europe/Paris', 'HH24:MI') || '). Soyez prêts !' || private.discord_link('/matchs/' || p_match),
    v_role);
end $$;

-- Tâche de chaque minute : comme avant, plus le rappel 30 minutes avant.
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
  -- Rappel 30 minutes avant, dans le salon de chaque équipe seulement, en mentionnant son rôle (une fois par horaire).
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
