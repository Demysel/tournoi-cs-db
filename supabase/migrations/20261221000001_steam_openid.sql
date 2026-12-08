-- =============================================================================
-- Liaison du compte Steam (choix de l'utilisateur : « Lier dans le profil », SteamID seulement, sans clé d'API).
-- Connexion Steam (OpenID 2.0) : le joueur se connecte sur steamcommunity.com, Steam renvoie une réponse signée qui
-- contient son SteamID64. La signature est vérifiée par la base elle-même (pg_net → Steam, mode
-- check_authentication ; Steam répond en GET, essai réel du 08/12/2026) : le site n'a besoin d'aucune clé secrète.
-- SteamID enregistré, lien de profil rempli, Steam marqué vérifié. La saisie à la main reste possible (vérifiée par
-- l'organisation, comme avant).
-- =============================================================================
create table private.steam_links (
  state text primary key default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  profile_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  return_to text, -- adresse de retour donnée à Steam (doit revenir à l'identique, signée)
  steam_id64 text,
  request_id bigint, -- requête de vérification envoyée à Steam (une seule par lien : réponse rejouée refusée)
  result text        -- null = en cours ; 'ok' ou code d'erreur
);

-- 1. Début : jeton à usage unique (15 min) et adresse de retour.
create function public.steam_link_begin() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user(); v_site text := (select site_url from private.app_config); v_link private.steam_links;
begin
  if v_site is null then raise exception 'Adresse du site non réglée (Réglages → Site) : liaison Steam impossible.'; end if;
  delete from private.steam_links where profile_id = v_uid or created_at < now() - interval '1 day';
  insert into private.steam_links (profile_id) values (v_uid) returning * into v_link;
  update private.steam_links set return_to = v_site || '/api/steam/retour?state=' || state where state = v_link.state
  returning * into v_link;
  return jsonb_build_object('realm', v_site, 'return_to', v_link.return_to);
end $$;

-- 2. Retour de Steam : contrôle de la réponse, puis demande de vérification de la signature à Steam.
-- Codes : null = vérification envoyée ; expire, invalide, pris.
create function public.steam_link_check(p_state text, p jsonb) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  v_link private.steam_links;
  v_ep constant text := 'https://steamcommunity.com/openid/login';
  v_signed text[] := string_to_array(coalesce(p ->> 'openid.signed', ''), ',');
  v_sid text := substring(coalesce(p ->> 'openid.claimed_id', '') from '^https://steamcommunity\.com/openid/id/(7656119[0-9]{10})$');
begin
  select * into v_link from private.steam_links
  where state = p_state and profile_id = v_uid and request_id is null and created_at > now() - interval '15 minutes';
  if not found then return 'expire'; end if;
  if p ->> 'openid.mode' is distinct from 'id_res' or p ->> 'openid.op_endpoint' is distinct from v_ep or v_sid is null
     or p ->> 'openid.identity' is distinct from p ->> 'openid.claimed_id'
     or p ->> 'openid.return_to' is distinct from v_link.return_to
     or not v_signed @> array['op_endpoint', 'claimed_id', 'identity', 'return_to', 'response_nonce'] then
    update private.steam_links set result = 'invalide', request_id = 0 where state = p_state;
    return 'invalide';
  end if;
  if exists (select 1 from public.profile_private where steam_id64 = v_sid and id <> v_uid) then
    update private.steam_links set result = 'pris', request_id = 0 where state = p_state;
    return 'pris';
  end if;
  update private.steam_links set steam_id64 = v_sid, request_id = net.http_get(v_ep,
      params := (select jsonb_object_agg(key, value) from jsonb_each_text(p) where key like 'openid.%')
                || jsonb_build_object('openid.mode', 'check_authentication'),
      timeout_milliseconds := 10000)
  where state = p_state;
  return null;
end $$;

-- 3. Réponse de Steam : 'attente' tant qu'elle n'est pas arrivée ; 'ok' = compte lié ; sinon code d'erreur
-- (refuse : signature non confirmée, muet : Steam ne répond pas, pris : SteamID déjà utilisé entre-temps).
create function public.steam_link_finish(p_state text) returns text
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user(); v_link private.steam_links; r record; v_old public.profile_private;
begin
  select * into v_link from private.steam_links where state = p_state and profile_id = v_uid;
  if not found then return 'expire'; end if;
  if v_link.result is not null then return v_link.result; end if;
  if v_link.request_id is null then return 'expire'; end if;
  select status_code, content, error_msg into r from net._http_response where id = v_link.request_id;
  if not found then return 'attente'; end if;
  if r.status_code is distinct from 200 then
    update private.steam_links set result = 'muet' where state = p_state;
    return 'muet';
  end if;
  if r.content !~ '(^|\n)is_valid:true(\n|$)' then
    update private.steam_links set result = 'refuse' where state = p_state;
    return 'refuse';
  end if;
  if exists (select 1 from public.profile_private where steam_id64 = v_link.steam_id64 and id <> v_uid) then
    update private.steam_links set result = 'pris' where state = p_state;
    return 'pris';
  end if;
  select * into v_old from public.profile_private where id = v_uid;
  update public.profile_private set steam_id64 = v_link.steam_id64,
    steam_profile_url = 'https://steamcommunity.com/profiles/' || v_link.steam_id64,
    steam_verified_at = now(), steam_verified_by = null
  where id = v_uid;
  perform private.audit('player.steam_link', 'profile', v_uid, null, jsonb_build_object(
    'before', jsonb_build_object('steam_id64', v_old.steam_id64, 'verified', v_old.steam_verified_at is not null),
    'after', jsonb_build_object('steam_id64', v_link.steam_id64, 'verified', true, 'by', 'Connexion Steam')));
  update private.steam_links set result = 'ok' where state = p_state;
  return 'ok';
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
