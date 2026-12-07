-- =============================================================================
-- Serveurs de jeu chez Hetzner Cloud : jeton API Hetzner et jetons de serveur Steam (GSLT, un par serveur lancé en
-- même temps) rangés dans le coffre Supabase (Vault), saisis par le super-administrateur, jamais relus ni affichés.
-- Essai du jeton : appel en lecture de l'API Hetzner (liste des emplacements), réponse lue par la page.
-- La création et l'arrêt automatiques des machines viendront après ce premier essai réel.
-- =============================================================================

alter table private.app_config add column hetzner_check_request bigint;

create function private.set_secret(p_name text, p_value text, p_description text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  select id into v_id from vault.secrets where name = p_name;
  if v_id is null then perform vault.create_secret(p_value, p_name, p_description);
  else perform vault.update_secret(v_id, p_value); end if;
  return v_id is not null;
end $$;

create function public.admin_set_hetzner_token(p_token text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_token text := btrim(coalesce(p_token, '')); v_replaced boolean;
begin
  perform private.require_superadmin();
  if v_token !~ '^[A-Za-z0-9]{32,128}$' then
    raise exception 'Jeton non reconnu : collez le jeton API du projet Hetzner Cloud (lettres et chiffres, sans espace).';
  end if;
  v_replaced := private.set_secret('hetzner_api_token', v_token, 'Jeton API Hetzner Cloud (serveurs de jeu du tournoi)');
  update private.app_config set hetzner_check_request = null where true;
  perform private.audit('site.hetzner_token', 'site', null, null, jsonb_build_object('replaced', v_replaced)); -- jamais le jeton
end $$;

-- Jetons GSLT (Steam, application 730) : 32 caractères hexadécimaux, séparés par des espaces, virgules ou retours à la ligne.
create function public.admin_set_gslt_tokens(p_tokens text) returns int
language plpgsql security definer set search_path = '' as $$
declare v_list text[]; v_replaced boolean;
begin
  perform private.require_superadmin();
  v_list := array(select distinct upper(t) from regexp_split_to_table(btrim(coalesce(p_tokens, '')), '[\s,;]+') t where t <> '');
  if cardinality(v_list) = 0 or cardinality(v_list) > 10
     or exists (select 1 from unnest(v_list) t where t !~ '^[0-9A-F]{32}$') then
    raise exception 'Jetons non reconnus : collez de 1 à 10 jetons Steam (32 caractères chacun), un par ligne.';
  end if;
  v_replaced := private.set_secret('steam_gslt_tokens', array_to_string(v_list, ','), 'Jetons de serveur Steam (GSLT, CS2)');
  perform private.audit('site.gslt_tokens', 'site', null, null, jsonb_build_object('replaced', v_replaced, 'count', cardinality(v_list)));
  return cardinality(v_list);
end $$;

-- Essai du jeton : lecture seule, rien n'est créé chez Hetzner.
create function public.admin_check_hetzner() returns void
language plpgsql security definer set search_path = '' as $$
declare v_token text;
begin
  perform private.require_superadmin();
  select decrypted_secret into v_token from vault.decrypted_secrets where name = 'hetzner_api_token';
  if v_token is null then raise exception 'Enregistrez d''abord le jeton API Hetzner.'; end if;
  update private.app_config set hetzner_check_request = net.http_get('https://api.hetzner.cloud/v1/locations',
    headers := jsonb_build_object('Authorization', 'Bearer ' || v_token)) where true;
end $$;

-- État pour la page Serveurs : jeton présent, nombre de GSLT, résultat du dernier essai (jamais les secrets).
create function public.admin_hetzner_state() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r record; v_req bigint := (select hetzner_check_request from private.app_config);
begin
  perform private.require_admin();
  select status_code, content, error_msg into r from net._http_response where id = v_req;
  return jsonb_build_object(
    'token', exists (select 1 from vault.secrets where name = 'hetzner_api_token'),
    'gslt', coalesce((select cardinality(string_to_array(decrypted_secret, ','))
                      from vault.decrypted_secrets where name = 'steam_gslt_tokens'), 0),
    'check', case when v_req is null then null
                  when r is null then 'pending'
                  when r.status_code = 200 then 'ok'
                  else 'Hetzner a répondu ' || coalesce(r.status_code::text, 'sans code') || ' : '
                       || left(coalesce(r.content, r.error_msg, ''), 200) end,
    'locations', case when r.status_code = 200 then
      (select jsonb_agg(l ->> 'name' order by l ->> 'name') from jsonb_array_elements((r.content::jsonb) -> 'locations') l) end);
end $$;

-- ---------------------------------------------------------------------------
-- Droits (identique à la migration précédente).
-- ---------------------------------------------------------------------------
revoke execute on all functions in schema public from public, anon;
grant execute on all functions in schema public to authenticated;
grant execute on function public.is_admin(), public.site_notice(), public.suspended_players(uuid[]), public.team_stats(),
  public.public_matches(), public.public_registrations(), public.server_match_config(int, text),
  public.server_event(int, text, jsonb) to anon;
revoke execute on function public.send_auth_email(jsonb) from authenticated;
grant execute on function public.send_auth_email(jsonb) to supabase_auth_admin;
revoke execute on all functions in schema private from public, anon, authenticated;
grant execute on function private.team_of(uuid), private.is_team_member(uuid), private.shares_team_with(uuid),
  private.is_match_participant(uuid), private.is_match_captain(uuid), private.try_uuid(text),
  private.match_completed(uuid) to anon, authenticated;
