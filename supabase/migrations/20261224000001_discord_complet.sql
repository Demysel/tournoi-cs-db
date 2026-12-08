-- =============================================================================
-- Discord complet (demande de l'utilisateur) : serveur structuré par le robot du site, rôles et salons d'équipe.
-- * Liaison du compte Discord dans le profil (OAuth2 « identify guilds.join ») : le site échange le code contre un
--   jeton (secret de l'application dans Render), puis la base demande elle-même à Discord à qui appartient ce jeton
--   (pg_net → /users/@me) : un joueur ne peut lier que son propre compte. Identifiant Discord gardé dans
--   profile_private (lisible par le joueur et l'administration seulement).
-- * Synchronisation : la base décrit l'état voulu (équipes actives, joueurs liés, rôles, pseudos « Pseudo [Équipe] »,
--   règlement publié) et le site l'applique au serveur Discord (route /api/discord/sync). Lancée par l'administration
--   ou par la tâche de la base (chaque minute, seulement après un changement), une seule à la fois.
-- * Équipe active : son édition n'est pas terminée et son inscription n'est ni refusée ni retirée.
-- * Jamais de nom réel : pseudo du site seulement.
-- =============================================================================
alter table public.profile_private
  add column discord_id text check (discord_id is null or discord_id ~ '^[0-9]{15,25}$'),
  add column discord_name text check (discord_name is null or char_length(discord_name) <= 40);
create unique index profile_private_discord_key on public.profile_private (discord_id) where discord_id is not null;

alter table private.app_config
  add column discord_sync_token text not null default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  add column discord_dirty timestamptz,         -- changement à reporter sur Discord
  add column discord_sync_started timestamptz,  -- synchronisation en cours (une seule à la fois)
  add column discord_sync_sent timestamptz,     -- dernier appel du site par la tâche planifiée
  add column discord_sync_at timestamptz,       -- dernière synchronisation terminée
  add column discord_sync_error text;

-- Objets créés par le robot (clé stable → identifiant Discord) et joueurs synchronisés (pour leur retirer les rôles).
create table private.discord_objects (
  key text primary key,
  discord_id text not null,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
create table private.discord_members (
  profile_id uuid primary key references public.profiles (id) on delete cascade,
  discord_id text not null
);
create table private.discord_links (
  state text primary key default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  profile_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  request_id bigint,
  result text
);

-- ---------------------------------------------------------------------------
-- Équipes actives et rôles voulus d'un joueur.
-- ---------------------------------------------------------------------------
create function private.discord_active_teams() returns setof public.teams
language sql stable security definer set search_path = '' as $$
  select t.* from public.teams t join public.tournaments tr on tr.id = t.tournament_id
  where tr.status <> 'finished'
    and not exists (select 1 from public.tournament_registrations r where r.team_id = t.id and r.status in ('rejected', 'withdrawn'));
$$;

-- {nick, orga, captain, teams[]} ; équipe du pseudo : édition en cours d'abord, puis la plus récente.
create function private.discord_desired(p_profile uuid) returns jsonb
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
    'teams', coalesce((select jsonb_agg(t.id) from t), '[]'))
  from p where (select is_active from p);
$$;

-- ---------------------------------------------------------------------------
-- Liaison du compte Discord (même principe que Steam : jeton à usage unique, vérification par la base).
-- ---------------------------------------------------------------------------
create function public.discord_link_begin() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user(); v_site text := (select site_url from private.app_config); v_state text;
begin
  if v_site is null or (select discord ->> 'guild' from private.app_config) is null then
    raise exception 'Discord n''est pas encore relié au site.';
  end if;
  delete from private.discord_links where profile_id = v_uid or created_at < now() - interval '1 day';
  insert into private.discord_links (profile_id) values (v_uid) returning state into v_state;
  return jsonb_build_object('state', v_state, 'redirect_uri', v_site || '/api/discord/retour');
end $$;

-- Codes : null = vérification envoyée ; expire, invalide.
create function public.discord_link_check(p_state text, p_token text) returns text
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user();
begin
  if not exists (select 1 from private.discord_links where state = p_state and profile_id = v_uid and request_id is null
                 and created_at > now() - interval '15 minutes') then return 'expire'; end if;
  if coalesce(p_token, '') !~ '^[A-Za-z0-9._~+/=-]{10,255}$' then
    update private.discord_links set result = 'invalide', request_id = 0 where state = p_state;
    return 'invalide';
  end if;
  update private.discord_links set request_id = net.http_get('https://discord.com/api/v10/users/@me',
      headers := jsonb_build_object('Authorization', 'Bearer ' || p_token), timeout_milliseconds := 10000)
  where state = p_state;
  return null;
end $$;

-- 'attente' tant que Discord n'a pas répondu ; 'ok' ; refuse (jeton refusé), muet (pas de réponse), pris (compte d'un autre joueur).
create function public.discord_link_finish(p_state text) returns text
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user(); v_link private.discord_links; r record; v_id text; v_name text; v_old text;
begin
  select * into v_link from private.discord_links where state = p_state and profile_id = v_uid;
  if not found or v_link.request_id is null then return 'expire'; end if;
  if v_link.result is not null then return v_link.result; end if;
  select status_code, content into r from net._http_response where id = v_link.request_id;
  if not found then return 'attente'; end if;
  if r.status_code in (401, 403) then update private.discord_links set result = 'refuse' where state = p_state; return 'refuse'; end if;
  if r.status_code is distinct from 200 then update private.discord_links set result = 'muet' where state = p_state; return 'muet'; end if;
  begin
    v_id := r.content::jsonb ->> 'id';
    v_name := left(coalesce(r.content::jsonb ->> 'username', ''), 40);
  exception when others then v_id := null;
  end;
  if v_id is null or v_id !~ '^[0-9]{15,25}$' then
    update private.discord_links set result = 'refuse' where state = p_state; return 'refuse';
  end if;
  if exists (select 1 from public.profile_private where discord_id = v_id and id <> v_uid) then
    update private.discord_links set result = 'pris' where state = p_state; return 'pris';
  end if;
  select discord_id into v_old from public.profile_private where id = v_uid;
  update public.profile_private set discord_id = v_id, discord_name = v_name where id = v_uid;
  perform private.audit('player.discord_link', 'profile', v_uid, null, jsonb_build_object(
    'before', jsonb_build_object('discord_id', v_old), 'after', jsonb_build_object('discord_id', v_id)));
  update private.discord_links set result = 'ok' where state = p_state;
  return 'ok';
end $$;

create function public.discord_unlink() returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user(); v_old text;
begin
  select discord_id into v_old from public.profile_private where id = v_uid;
  update public.profile_private set discord_id = null, discord_name = null where id = v_uid;
  perform private.audit('player.discord_unlink', 'profile', v_uid, null, jsonb_build_object('before', jsonb_build_object('discord_id', v_old)));
end $$;

-- Ce que le site doit appliquer tout de suite au joueur qui vient de se lier (rôles déjà créés par la synchronisation).
create function public.discord_member_plan() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user(); v jsonb := private.discord_desired(v_uid); v_keys text[];
begin
  if v is null then return null; end if;
  v_keys := array(select 'role:team:' || x from jsonb_array_elements_text(v -> 'teams') x)
    || case when (v ->> 'orga')::boolean then array['role:orga'] else '{}' end
    || case when (v ->> 'captain')::boolean then array['role:capitaine'] else '{}' end
    || case when jsonb_array_length(v -> 'teams') > 0 then array['role:joueur'] else '{}' end;
  return jsonb_build_object(
    'guild', (select discord ->> 'guild' from private.app_config),
    'discord_id', (select discord_id from public.profile_private where id = v_uid),
    'nick', v ->> 'nick',
    'roles', coalesce((select jsonb_agg(discord_id) from private.discord_objects where key = any (v_keys)), '[]'),
    'managed', coalesce((select jsonb_agg(discord_id) from private.discord_objects where key like 'role:%'), '[]'));
end $$;

-- ---------------------------------------------------------------------------
-- Synchronisation : état voulu (jeton de la tâche planifiée ou administrateur connecté), puis enregistrement.
-- ---------------------------------------------------------------------------
create function private.discord_sync_ok(p_token text) returns boolean
language sql stable security definer set search_path = '' as $$
  select case when p_token is null then public.is_admin()
              else p_token = (select discord_sync_token from private.app_config) end;
$$;

create function public.discord_sync_state(p_token text default null) returns jsonb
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
    'objects', coalesce((select jsonb_object_agg(key, jsonb_build_object('id', discord_id, 'data', data)) from private.discord_objects), '{}'),
    'rules', case when v_rules.id is null then null else jsonb_build_object('version', v_rules.id::text || ':' || v_rules.version,
               'sections', v_rules.sections) end);
end $$;

-- p_objects : tous les objets (clé → {id, data}) ; p_members : joueurs synchronisés [{p, d}].
create function public.discord_sync_save(p_token text, p_objects jsonb, p_members jsonb, p_dirty timestamptz, p_error text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not private.discord_sync_ok(p_token) then raise exception 'Accès refusé.'; end if;
  if p_objects is not null then
    delete from private.discord_objects where not (p_objects ? key);
    insert into private.discord_objects (key, discord_id, data)
      select key, value ->> 'id', coalesce(value -> 'data', '{}') from jsonb_each(p_objects) where value ->> 'id' ~ '^[0-9]{5,25}$'
    on conflict (key) do update set discord_id = excluded.discord_id, data = excluded.data, updated_at = now()
      where private.discord_objects.discord_id is distinct from excluded.discord_id or private.discord_objects.data is distinct from excluded.data;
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

-- Ticket d'aide (bouton Discord) : seulement les identifiants utiles, aucun secret.
create function public.discord_ticket_info() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('guild', (select discord ->> 'guild' from private.app_config),
    'tickets', (select discord_id from private.discord_objects where key = 'cat:tickets'),
    'orga', (select discord_id from private.discord_objects where key = 'role:orga'));
$$;

-- ---------------------------------------------------------------------------
-- Changements à reporter : équipes, effectifs, inscriptions, éditions, rôles, pseudos, liaisons, règlement.
-- ---------------------------------------------------------------------------
create function private.discord_touch() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update private.app_config set discord_dirty = now() where id and discord ? 'guild';
  return null;
end $$;
create trigger discord_touch after insert or update or delete on public.team_members for each statement execute function private.discord_touch();
create trigger discord_touch after insert or delete or update of name, tag, captain_id on public.teams for each statement execute function private.discord_touch();
create trigger discord_touch after insert or delete or update of status on public.tournament_registrations for each statement execute function private.discord_touch();
create trigger discord_touch after insert or delete or update of status, name on public.tournaments for each statement execute function private.discord_touch();
create trigger discord_touch after update of role, is_active, steam_name on public.profiles for each statement execute function private.discord_touch();
create trigger discord_touch after update of discord_id on public.profile_private for each statement execute function private.discord_touch();
create trigger discord_touch after insert or update of status on public.rules for each statement execute function private.discord_touch();

-- Tâche de chaque minute : « le match commence », puis synchronisation si un changement attend (site appelé, 2 min entre deux appels).
create or replace function private.discord_cron() returns int
language plpgsql security definer set search_path = '' as $$
declare r record; v_n int := 0; c private.app_config;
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
  if c.discord ->> 'matchs' is null then return 0; end if;
  for r in select m.id, m.scheduled_at, m.team_a_id, m.team_b_id from public.matches m
    where m.status in ('scheduled', 'in_progress') and not m.is_bye and m.team_a_id is not null and m.team_b_id is not null
      and m.scheduled_at between now() - interval '10 minutes' and now()
      and not exists (select 1 from private.discord_started s where s.match_id = m.id and s.scheduled_at = m.scheduled_at)
  loop
    insert into private.discord_started values (r.id, r.scheduled_at);
    perform private.discord_post('matchs', '▶️ **' || private.team_name(r.team_a_id) || '** vs **' || private.team_name(r.team_b_id)
      || '** : le match commence !' || private.discord_link('/matchs/' || r.id));
    v_n := v_n + 1;
  end loop;
  delete from private.discord_started where scheduled_at < now() - interval '30 days';
  return v_n;
end $$;

-- État affiché dans l'administration : synchronisation et nombre de joueurs liés en plus.
create or replace function public.admin_discord_status() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare c private.app_config;
begin
  perform private.require_admin();
  select * into c from private.app_config;
  return jsonb_build_object(
    'guild', c.discord ->> 'guild', 'name', c.discord ->> 'name',
    'channels', (select coalesce(jsonb_agg(k order by k), '[]') from jsonb_object_keys(coalesce(c.discord, '{}')) k where k not in ('guild', 'name')),
    'sync_at', c.discord_sync_at, 'sync_error', c.discord_sync_error, 'dirty', c.discord_dirty,
    'linked', (select count(*) from public.profile_private where discord_id is not null),
    'teams', (select count(*) from private.discord_objects where key like 'role:team:%'),
    'log', (select coalesce(jsonb_agg(jsonb_build_object('channel', l.channel, 'content', l.content, 'at', l.created_at,
              'status', r.status_code, 'error', coalesce(r.error_msg, case when r.status_code >= 300 then left(r.content, 200) end))
              order by l.id desc), '[]')
            from (select * from private.discord_log order by id desc limit 15) l
            left join net._http_response r on r.id = l.request_id));
end $$;

-- Droits (identique aux migrations précédentes, plus les appels du site sans session : synchronisation et tickets).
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
