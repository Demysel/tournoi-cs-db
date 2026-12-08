-- =============================================================================
-- Pool Premier (choix de l'utilisateur : « uniquement le map pool du mode Premier », coché à la main + alerte Valve).
-- * La case « disponible en partie privée Valve » du catalogue devient « dans le pool Premier » (même colonne
--   pm_available, mêmes contrôles) : ni DatHost ni le serveur ne donnent ce pool, Liquipedia interdit la lecture
--   automatique hors de son API sur clé.
-- * Chaque heure, la base lit les annonces officielles de CS2 sur Steam (API publique GetNewsForApp, sans clé) et
--   prévient l'administration quand une annonce parle du pool (« Active Duty Map Pool », formule constante des notes
--   de Valve : « Added Cache to the Active Duty Map Pool », « Removed Overpass from… »). Seules les annonces publiées
--   après la dernière vérification du catalogue (et après l'installation) comptent.
-- =============================================================================
comment on column public.maps.pm_available is 'dans le pool Premier de CS2 (coché à la main, daté par pm_checked_at)';

create or replace function private.veto_problem(p_pool text[], p_seq text, p_format public.match_format) returns text
language plpgsql stable security definer set search_path = '' as $$
declare
  v_steps jsonb := private.veto_parse(p_seq);
  v_games int := case p_format when 'bo1' then 1 when 'bo3' then 3 else 5 end;
  v_picks int; v_bad text;
begin
  v_picks := (select count(*) from jsonb_array_elements(v_steps) x where x ->> 'action' = 'pick');
  if v_picks <> v_games - 1 then
    return format('%s : la séquence choisit %s carte(s), il en faut %s (la dernière carte restante est jouée en plus).',
                  upper(p_format::text), v_picks, v_games - 1);
  end if;
  if coalesce(cardinality(p_pool), 0) = 0 then return 'le pool de cartes est vide.'; end if;
  if cardinality(p_pool) <> jsonb_array_length(v_steps) + 1 then
    return format('%s : %s carte(s) dans le pool pour %s étape(s) ; il faut exactement une carte de plus que d''étapes (%s).',
                  upper(p_format::text), cardinality(p_pool), jsonb_array_length(v_steps), jsonb_array_length(v_steps) + 1);
  end if;
  select string_agg(x, ', ') into v_bad from unnest(p_pool) x
  where not exists (select 1 from public.maps m where lower(m.name) = lower(x) and m.pm_available);
  if v_bad is not null then
    return 'cartes absentes du catalogue ou hors du pool Premier : ' || v_bad || '.';
  end if;
  return null;
end $$;

create or replace function private.pool_names(p jsonb) returns text[]
language plpgsql stable security definer set search_path = '' as $$
declare v_out text[] := '{}'; v_x text; v_name text; v_ok boolean;
begin
  for v_x in select btrim(x) from jsonb_array_elements_text(coalesce(p, '[]'::jsonb)) x where btrim(x) <> '' loop
    select name, pm_available into v_name, v_ok from public.maps where lower(name) = lower(v_x);
    if v_name is null then raise exception 'La carte « % » n''est pas dans le catalogue.', v_x; end if;
    if not v_ok then
      raise exception 'La carte « % » n''est pas dans le pool Premier : elle ne peut pas entrer dans un pool.', v_name;
    end if;
    if not v_name = any (v_out) then v_out := v_out || v_name; end if;
  end loop;
  return v_out;
end $$;

-- Annonces de Valve qui parlent du pool, et état de la lecture.
create table private.valve_news (
  gid text primary key,
  title text not null,
  url text not null,
  published_at timestamptz not null,
  changes text[] not null default '{}', -- « Ajoutée : Cache », « Retirée : Overpass »
  found_at timestamptz not null default now()
);
create table private.valve_watch (
  id boolean primary key default true check (id),
  installed_at timestamptz not null default now(),
  request_id bigint,
  checked_at timestamptz,
  last_error text
);
insert into private.valve_watch default values;

-- Réponse de GetNewsForApp → annonces nouvelles du pool ; prévient l'administration une fois par lecture.
create function private.valve_news_scan(p_body jsonb) returns int
language plpgsql security definer set search_path = '' as $$
declare v_since timestamptz := greatest((select installed_at from private.valve_watch),
          coalesce((select max(pm_checked_at) from public.maps), '-infinity')); v_n int; v_body text;
begin
  with ins as (
    insert into private.valve_news (gid, title, url, published_at, changes)
    select i ->> 'gid', left(i ->> 'title', 200), i ->> 'url', to_timestamp((i ->> 'date')::bigint),
      array(select case when lower(x[1]) = 'added' then 'Ajoutée : ' else 'Retirée : ' end || btrim(x[2])
            from regexp_matches(i ->> 'contents', '(Added|Removed) ([^\[\]<>]{1,40}?) (?:to|from) the Active Duty Map Pool', 'gi') x)
    from jsonb_array_elements(coalesce(p_body #> '{appnews,newsitems}', '[]')) i
    where i ->> 'feedname' = 'steam_community_announcements' and i ->> 'contents' ~* 'active duty map pool'
      and to_timestamp((i ->> 'date')::bigint) > v_since
    on conflict (gid) do nothing
    returning *)
  select count(*), string_agg(format('%s (%s)%s', title, to_char(published_at at time zone 'Europe/Paris', 'DD/MM/YYYY'),
           case when cardinality(changes) > 0 then ' : ' || array_to_string(changes, ', ') else '' end), ' ; ')
  into v_n, v_body from ins;
  if v_n > 0 then
    perform private.notify_admins('maps', 'Pool Premier : Valve annonce un changement',
      v_body || '. Mettez le catalogue à jour (Cartes et veto).', '/admin/cartes');
  end if;
  return v_n;
end $$;

-- Tâche planifiée (chaque heure) : lit la réponse de l'heure précédente, puis redemande.
create function private.valve_news_cron() returns void
language plpgsql security definer set search_path = '' as $$
declare v_id bigint := (select request_id from private.valve_watch); r record;
begin
  if v_id is not null then
    select status_code, content, error_msg into r from net._http_response where id = v_id;
    if found then
      begin
        if r.status_code = 200 then
          perform private.valve_news_scan(r.content::jsonb);
          update private.valve_watch set checked_at = now(), last_error = null;
        else
          update private.valve_watch set last_error = coalesce('Steam : HTTP ' || r.status_code, r.error_msg, 'Steam ne répond pas');
        end if;
      exception when others then
        update private.valve_watch set last_error = 'Réponse de Steam illisible.';
      end;
    end if;
  end if;
  update private.valve_watch set request_id = net.http_get(
    'https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/?appid=730&count=20&feeds=steam_community_announcements',
    timeout_milliseconds := 20000);
end $$;

select cron.schedule('tournoi-pool-premier', '23 * * * *', 'select private.valve_news_cron()');

-- Page Cartes : annonces non encore prises en compte (publiées après la dernière vérification) et état de la lecture.
create function public.admin_valve_news() returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when public.is_admin() then jsonb_build_object(
    'checked_at', w.checked_at, 'last_error', w.last_error,
    'news', coalesce((select jsonb_agg(jsonb_build_object('title', n.title, 'url', n.url, 'published_at', n.published_at,
                        'changes', n.changes) order by n.published_at desc)
                      from private.valve_news n
                      where n.published_at > coalesce((select max(pm_checked_at) from public.maps), '-infinity')), '[]'))
  end
  from private.valve_watch w;
$$;

-- Droits (identique aux migrations précédentes).
revoke execute on all functions in schema public from public, anon;
grant execute on all functions in schema public to authenticated;
grant execute on function public.is_admin(), public.site_notice(), public.suspended_players(uuid[]), public.team_stats(),
  public.public_matches(), public.public_registrations(), public.server_match_config(int, text),
  public.server_event(int, text, jsonb), public.server_load(int, text), public.server_load_result(int, text, text) to anon;
revoke execute on function public.send_auth_email(jsonb) from authenticated;
grant execute on function public.send_auth_email(jsonb) to supabase_auth_admin;
revoke execute on all functions in schema private from public, anon, authenticated;
grant execute on function private.team_of(uuid), private.is_team_member(uuid), private.shares_team_with(uuid),
  private.is_match_participant(uuid), private.is_match_captain(uuid), private.try_uuid(text),
  private.match_completed(uuid) to anon, authenticated;
