-- Avatars Steam : image de profil des comptes Steam vérifiés, lue par l'API Web Steam (GetPlayerSummaries v0002,
-- clé gratuite facultative rangée dans le coffre). Sans clé : rien n'est demandé, les initiales restent.
-- Seuls les SteamID vérifiés (OpenID ou administration) sont lus : jamais l'image d'un compte saisi à la main.

alter table public.profiles add column avatar_url text
  check (avatar_url ~ '^https://(avatars\.(akamai\.|cloudflare\.)?steamstatic\.com|steamcdn-a\.akamaihd\.net)/[A-Za-z0-9/_.-]{1,200}$');
alter table public.profile_private add column avatar_checked_at timestamptz;

create table private.steam_avatar_watch (
  id boolean primary key default true check (id),
  request_id bigint,
  checked_at timestamptz,
  last_error text
);
insert into private.steam_avatar_watch default values;

-- SteamID changé, vérification retirée ou donnée : l'avatar affiché est oublié et relu au prochain passage.
create function private.steam_avatar_reset() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.avatar_checked_at := null;
  if new.steam_id64 is distinct from old.steam_id64 or new.steam_verified_at is null then
    update public.profiles set avatar_url = null where id = new.id and avatar_url is not null;
  end if;
  return new;
end $$;
create trigger steam_avatar_reset before update of steam_id64, steam_verified_at on public.profile_private
  for each row when (new.steam_id64 is distinct from old.steam_id64 or new.steam_verified_at is distinct from old.steam_verified_at)
  execute function private.steam_avatar_reset();

-- Réponse de GetPlayerSummaries → avatars (avatarfull) des joueurs dont le SteamID vérifié correspond.
create function private.steam_avatar_apply(p_body jsonb) returns int
language plpgsql security definer set search_path = '' as $$
declare v_n int;
begin
  with p as (
    select i ->> 'steamid' as sid, i ->> 'avatarfull' as url
    from jsonb_array_elements(coalesce(p_body #> '{response,players}', '[]')) i
    where i ->> 'avatarfull' ~ '^https://(avatars\.(akamai\.|cloudflare\.)?steamstatic\.com|steamcdn-a\.akamaihd\.net)/[A-Za-z0-9/_.-]{1,200}$'),
  u as (
    update public.profiles pr set avatar_url = p.url
    from public.profile_private pp join p on p.sid = pp.steam_id64
    where pp.id = pr.id and pp.steam_verified_at is not null and pr.avatar_url is distinct from p.url
    returning 1)
  select count(*) into v_n from u;
  return v_n;
end $$;

-- Tâche planifiée (toutes les 5 min) : lit la réponse précédente, puis demande les comptes jamais lus ou lus
-- il y a plus de 24 h (100 au plus par appel, limite de l'API).
create function private.steam_avatar_cron() returns void
language plpgsql security definer set search_path = '' as $$
declare v_id bigint := (select request_id from private.steam_avatar_watch); v_key text; v_ids text[]; r record;
begin
  if v_id is not null then
    select status_code, content, error_msg into r from net._http_response where id = v_id;
    if found then
      begin
        if r.status_code = 200 then
          perform private.steam_avatar_apply(r.content::jsonb);
          update private.steam_avatar_watch set request_id = null, checked_at = now(), last_error = null where id;
        else
          update private.steam_avatar_watch set request_id = null,
            last_error = coalesce('Steam : HTTP ' || r.status_code || case when r.status_code in (401, 403) then ' (clé refusée)' else '' end,
                                  r.error_msg, 'Steam ne répond pas') where id;
        end if;
      exception when others then
        update private.steam_avatar_watch set request_id = null, last_error = 'Réponse de Steam illisible.' where id;
      end;
    end if;
  end if;
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'steam_api_key';
  if v_key is null then return; end if;
  with due as (
    select pp.id, pp.steam_id64 from public.profile_private pp
    where pp.steam_id64 is not null and pp.steam_verified_at is not null
      and (pp.avatar_checked_at is null or pp.avatar_checked_at < now() - interval '24 hours')
    order by pp.avatar_checked_at nulls first limit 100),
  upd as (update public.profile_private pp set avatar_checked_at = now() from due where due.id = pp.id returning due.steam_id64)
  select array_agg(steam_id64) into v_ids from upd;
  if v_ids is null then return; end if;
  update private.steam_avatar_watch set request_id = net.http_get(
    'https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v0002/',
    params := jsonb_build_object('key', v_key, 'steamids', array_to_string(v_ids, ',')),
    timeout_milliseconds := 20000) where id;
end $$;

select cron.schedule('tournoi-avatars-steam', '*/5 * * * *', 'select private.steam_avatar_cron()');

-- Clé API Web Steam (super-administrateur) : 32 caractères hexadécimaux, rangée chiffrée, jamais réaffichée.
create function public.admin_set_steam_key(p_key text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_key text := upper(btrim(coalesce(p_key, ''))); v_id uuid;
begin
  perform private.require_superadmin();
  if v_key !~ '^[0-9A-F]{32}$' then
    raise exception 'Clé non reconnue : collez la clé API Web Steam (32 caractères, chiffres et lettres A à F).';
  end if;
  select id into v_id from vault.secrets where name = 'steam_api_key';
  if v_id is null then
    perform vault.create_secret(v_key, 'steam_api_key', 'Clé API Web Steam (avatars des joueurs)');
  else
    perform vault.update_secret(v_id, v_key);
  end if;
  update private.steam_avatar_watch set last_error = null where id;
  update public.profile_private set avatar_checked_at = null where avatar_checked_at is not null; -- tout relire avec la nouvelle clé
  perform private.audit('site.steam_key', 'site', null, null, jsonb_build_object('replaced', v_id is not null)); -- jamais la clé
end $$;

-- Réglages lus par l'administration : + état de la clé Steam et de la dernière lecture (jamais la clé).
create or replace function public.admin_site_config() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_tpl int; r record;
begin
  perform private.require_admin();
  v_tpl := private.brevo_template();
  select status_code, content into r from net._http_response
    where id = (select brevo_template_request from private.app_config);
  return (select to_jsonb(c) - 'id' from private.app_config c)
    || jsonb_build_object('brevo_key', exists (select 1 from vault.secrets where name = 'brevo_api_key'),
         'brevo_template_error', case when v_tpl is null and r.status_code is not null and r.status_code <> 201
           then 'Brevo a refusé la création du modèle (' || r.status_code || ') : ' || left(coalesce(r.content, ''), 300) end,
         'steam_key', exists (select 1 from vault.secrets where name = 'steam_api_key'),
         'steam_avatars', (select count(*) from public.profiles where avatar_url is not null),
         'steam_checked_at', (select checked_at from private.steam_avatar_watch),
         'steam_error', (select last_error from private.steam_avatar_watch));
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
