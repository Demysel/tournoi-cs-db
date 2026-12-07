-- =============================================================================
-- Serveurs CS2 : attribution et chargement automatiques (choix de l'utilisateur : à l'heure du match, file
-- d'attente quand aucun serveur n'est libre), lien pour rejoindre sans console.
-- * Un serveur « piloté par DatHost » est attribué seul 15 min avant l'heure du match (veto terminé), le plus
--   tôt d'abord ; sans serveur libre, le match attend le premier qui se libère (tâche planifiée chaque minute).
-- * Le chargement passe par le site (/api/cs2/charger → API DatHost, ligne de console) : la base ne sait pas
--   envoyer le formulaire qu'exige DatHost. Réessayé toutes les 2 min, 5 fois au plus, puis l'administration
--   est prévenue. Le match est « chargé » quand MatchZy lit réellement sa configuration ; les joueurs sont alors
--   prévenus.
-- * Plus de mot de passe de partie : MatchZy expulse tout joueur absent de la configuration (code MatchZy lu :
--   EventPlayerConnectFullHandler), et un lien steam://connect sans mot de passe peut lancer CS2 et rejoindre.
-- =============================================================================
alter table public.game_servers add column dathost boolean not null default false;
alter table private.match_servers
  add column load_tries int not null default 0,
  add column load_sent_at timestamptz,
  add column load_error text,
  add column loaded_at timestamptz;

drop function public.admin_save_game_server(uuid, text, text, int, int);
create function public.admin_save_game_server(p_id uuid, p_label text, p_host text, p_port int, p_tv_port int default null,
  p_dathost boolean default false) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_old public.game_servers; v_new public.game_servers; v_host text := lower(btrim(coalesce(p_host, '')));
begin
  perform private.require_admin();
  if char_length(btrim(coalesce(p_label, ''))) not between 2 and 40 then raise exception 'Nom du serveur : 2 à 40 caractères.'; end if;
  if v_host !~ '^[a-z0-9.-]{1,253}$' then raise exception 'Adresse du serveur : nom d''hôte ou adresse IP, sans « http:// » ni port.'; end if;
  if p_port is null or p_port not between 1 and 65535 or (p_tv_port is not null and p_tv_port not between 1 and 65535) then
    raise exception 'Port invalide (1 à 65535).';
  end if;
  if exists (select 1 from public.game_servers where host = v_host and port = p_port and id is distinct from p_id) then
    raise exception 'Ce serveur (%:%) est déjà déclaré.', v_host, p_port;
  end if;
  if p_id is null then
    insert into public.game_servers (label, host, port, tv_port, dathost)
    values (btrim(p_label), v_host, p_port, p_tv_port, coalesce(p_dathost, false)) returning * into v_new;
  else
    select * into v_old from public.game_servers where id = p_id for update;
    if not found then raise exception 'Serveur introuvable.'; end if;
    update public.game_servers set label = btrim(p_label), host = v_host, port = p_port, tv_port = p_tv_port,
      dathost = coalesce(p_dathost, false) where id = p_id returning * into v_new;
  end if;
  perform private.audit(case when p_id is null then 'server.create' else 'server.update' end, 'server', v_new.id, null,
    jsonb_build_object('before', to_jsonb(v_old), 'after', to_jsonb(v_new)));
  return v_new.id;
end $$;

-- Matchs qui demandent un serveur : heure dans moins de 15 min, veto terminé, aucun serveur encore attribué.
create function private.server_due() returns setof public.matches
language sql stable security definer set search_path = '' as $$
  select m.* from public.matches m
  where m.scheduled_at <= now() + interval '15 minutes' and m.status in ('scheduled', 'in_progress')
    and m.team_a_id is not null and m.team_b_id is not null
    and not exists (select 1 from private.match_servers ms where ms.match_id = m.id)
    and jsonb_array_length(private.server_maps(m.id)) > 0
  order by m.scheduled_at, m.id;
$$;

-- Tâche planifiée (chaque minute) : attribution puis chargement.
create function private.auto_servers() returns int
language plpgsql security definer set search_path = '' as $$
declare v_site text := (select site_url from private.app_config); v_m public.matches; v_s uuid; v_n int := 0; r record;
begin
  if v_site is null then return 0; end if;
  for v_m in select * from private.server_due() loop
    select g.id into v_s from public.game_servers g
    where g.dathost and not exists (select 1 from private.match_servers ms where ms.server_id = g.id and ms.status <> 'finished')
    order by g.label, g.id limit 1;
    exit when v_s is null; -- aucun serveur libre : les matchs suivants attendent (file, par heure de match)
    insert into private.match_servers (match_id, server_id) values (v_m.id, v_s);
    perform private.audit('server.auto_assign', 'match', v_m.id, v_m.tournament_id,
      jsonb_build_object('after', jsonb_build_object('server_id', v_s)));
    v_n := v_n + 1;
  end loop;

  for r in select ms.match_id, ms.no, ms.token from private.match_servers ms join public.game_servers g on g.id = ms.server_id
           where g.dathost and ms.status = 'assigned' and ms.loaded_at is null and ms.load_tries < 5
             and (ms.load_sent_at is null or ms.load_sent_at < now() - interval '2 minutes') loop
    perform net.http_post(v_site || '/api/cs2/charger', jsonb_build_object('matchid', r.no),
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || r.token),
      timeout_milliseconds := 60000); -- le site peut être en veille (réveil 30 à 60 s)
    update private.match_servers set load_tries = load_tries + 1, load_sent_at = now() where match_id = r.match_id;
  end loop;

  -- Cinq essais sans succès : l'administration est prévenue une fois (last_error rempli).
  for r in select ms.match_id, ms.load_error from private.match_servers ms
           where ms.status = 'assigned' and ms.loaded_at is null and ms.load_tries >= 5 and ms.last_error is null
             and ms.load_sent_at < now() - interval '2 minutes' loop
    update private.match_servers set last_error = 'Chargement automatique impossible : '
      || coalesce(r.load_error, 'le site ou DatHost ne répond pas.') || ' Collez la commande dans la console du serveur.'
    where match_id = r.match_id;
    perform private.notify_admins('server', 'Serveur de jeu : à vérifier', private.match_label(r.match_id)
      || ' : chargement automatique impossible, collez la commande de chargement dans la console du serveur.',
      '/admin/matchs?match=' || r.match_id, r.match_id);
  end loop;
  return v_n;
end $$;

select cron.schedule('tournoi-serveurs', '* * * * *', 'select private.auto_servers()');

-- File d'attente, pour l'administration.
create function public.admin_server_queue() returns table (match_id uuid, label text, scheduled_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select d.id, private.match_label(d.id), d.scheduled_at from private.server_due() d where public.is_admin();
$$;

-- Le site, appelé par la tâche planifiée avec le jeton du match : de quoi envoyer la commande à DatHost.
create function public.server_load(p_no int, p_token text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('host', g.host, 'port', g.port,
    'line', format('matchzy_loadmatch_url "%s/api/cs2/matchs/%s" "Authorization" "Bearer %s"',
      (select site_url from private.app_config), ms.no, ms.token))
  from private.match_servers ms join public.game_servers g on g.id = ms.server_id
  where ms.no = p_no and ms.token = p_token and ms.status = 'assigned' and g.dathost;
$$;

-- Réponse de DatHost (null = commande acceptée).
create function public.server_load_result(p_no int, p_token text, p_error text) returns boolean
language sql security definer set search_path = '' as $$
  update private.match_servers set load_error = left(p_error, 300), updated_at = now()
  where no = p_no and token = p_token and status = 'assigned' returning true;
$$;

-- Serveur du match : adresse et état pour les deux équipes ; en plus pour l'administration : CSTV, erreurs,
-- scores reçus, chargement et commande de chargement.
create or replace function public.match_server(p_match uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare r record; v_admin boolean := public.is_admin();
begin
  if not (v_admin or private.is_match_participant(p_match)) then return null; end if;
  select ms.*, g.label, g.host, g.port, g.tv_port, g.dathost into r
  from private.match_servers ms join public.game_servers g on g.id = ms.server_id where ms.match_id = p_match;
  if not found then return null; end if;
  return jsonb_build_object('status', r.status, 'label', r.label, 'host', r.host, 'port', r.port, 'loaded', r.loaded_at is not null)
    || case when v_admin then jsonb_build_object('server_id', r.server_id, 'tv_port', r.tv_port, 'last_error', r.last_error,
         'live_maps', r.live_maps, 'dathost', r.dathost, 'loaded_at', r.loaded_at, 'load_tries', r.load_tries,
         'load_error', r.load_error, 'load', format('matchzy_loadmatch_url "%s/api/cs2/matchs/%s" "Authorization" "Bearer %s"',
           (select site_url from private.app_config), r.no, r.token)) else '{}' end;
end $$;

-- Configuration lue par MatchZy (sans mot de passe de partie) ; la première lecture marque le match chargé.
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
      where p.role in ('admin', 'superadmin') and p.is_active and pp.steam_id64 is not null), '{}')),
    'cvars', jsonb_build_object(
      'hostname', left(private.cvar_text(private.team_name(v_m.team_a_id) || ' vs ' || private.team_name(v_m.team_b_id)), 60),
      'sv_password', '', -- pas de mot de passe : MatchZy expulse qui n'est pas dans la configuration
      'mp_overtime_enable', '1', -- jamais de match nul : prolongations jusqu'au vainqueur
      'matchzy_remote_log_url', v_site || '/api/cs2/evenements',
      'matchzy_remote_log_header_key', 'Authorization',
      'matchzy_remote_log_header_value', 'Bearer ' || r.token));
end $$;


-- Droits (identique aux migrations précédentes, plus le chargement automatique).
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
