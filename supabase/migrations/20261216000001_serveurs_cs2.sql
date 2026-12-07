-- =============================================================================
-- Serveurs de jeu CS2 (plugin MatchZy, https://shobhit-pathak.github.io/MatchZy/) : le site reste la référence.
-- L'administration déclare ses serveurs (hôte, port), en attribue un à un match dont le veto est terminé, puis
-- colle dans la console du serveur la commande de chargement : MatchZy lit alors la configuration du match sur
-- le site (équipes et SteamID, cartes et côtés du veto, prolongations, mot de passe) et renvoie ses événements
-- (début, score de chaque carte avec les statistiques des joueurs, fin de série). La fin de série enregistre le
-- résultat comme une décision : confirmé, corrigeable par l'administration. Rien n'est appliqué sur un match en
-- litige ou déjà terminé : l'administration est prévenue et tranche.
-- Un serveur = hôte + port : une machine par match ou une grosse machine à plusieurs ports, au choix.
-- =============================================================================

-- Nom technique de la carte sur le serveur (de_mirage…). Vide = « de_ » + nom en minuscules sans espaces.
alter table public.maps add column server_name text check (server_name is null or server_name ~ '^[a-z0-9_]{3,40}$');

create function private.map_server_name(p_name text) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce((select server_name from public.maps where lower(name) = lower(p_name)),
                  'de_' || lower(regexp_replace(p_name, '[^A-Za-z0-9]', '', 'g')));
$$;

create function public.admin_set_map_server_name(p_id uuid, p_server_name text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_old public.maps; v_name text := nullif(lower(btrim(coalesce(p_server_name, ''))), '');
begin
  perform private.require_admin();
  if v_name is not null and v_name !~ '^[a-z0-9_]{3,40}$' then
    raise exception 'Nom sur le serveur : 3 à 40 lettres minuscules, chiffres ou « _ » (ex. : de_mirage).';
  end if;
  select * into v_old from public.maps where id = p_id for update;
  if not found then raise exception 'Carte introuvable.'; end if;
  update public.maps set server_name = v_name where id = p_id;
  perform private.audit('map.server_name', 'map', p_id, null, jsonb_build_object(
    'before', jsonb_build_object('server_name', v_old.server_name), 'after', jsonb_build_object('server_name', v_name)));
end $$;

-- Textes passés au serveur (noms d'équipes, pseudos) : MatchZy refuse « " », « ; » et les retours à la ligne.
create function private.cvar_text(p text) returns text
language sql immutable set search_path = '' as $$ select translate(coalesce(p, ''), E'";\\\r\n', '') $$;

-- ---------------------------------------------------------------------------
-- Serveurs déclarés (lus par l'administration seulement).
-- ---------------------------------------------------------------------------
create table public.game_servers (
  id uuid primary key default gen_random_uuid(),
  label text not null check (char_length(label) between 2 and 40),
  host text not null check (host ~ '^[A-Za-z0-9.-]{1,253}$'),
  port int not null check (port between 1 and 65535),
  tv_port int check (tv_port between 1 and 65535), -- CSTV (GOTV), facultatif
  created_at timestamptz not null default now(),
  unique (host, port)
);
alter table public.game_servers enable row level security;
create policy game_servers_admin on public.game_servers for select to authenticated using (public.is_admin());
grant select on public.game_servers to authenticated;

-- Attribution d'un serveur à un match. « no » = identifiant du match pour MatchZy ; jeton = accès du serveur au site
-- (chargement et événements) ; mot de passe = sv_password, donné aux deux équipes. Jamais lisibles directement.
create table private.match_servers (
  match_id uuid primary key references public.matches (id) on delete cascade,
  server_id uuid references public.game_servers (id) on delete set null,
  no int generated always as identity unique,
  token text not null default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  password text not null default left(replace(gen_random_uuid()::text, '-', ''), 10),
  status text not null default 'assigned' check (status in ('assigned', 'live', 'finished')),
  live_maps jsonb not null default '{}', -- scores reçus, par numéro de carte (0, 1…)
  last_error text,
  assigned_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index match_servers_busy on private.match_servers (server_id) where status <> 'finished';

-- Statistiques des joueurs par carte, publiées quand le match est terminé (avant : équipes et administration).
create table public.match_player_stats (
  id bigint generated always as identity primary key,
  match_id uuid not null references public.matches (id) on delete cascade,
  map_number int not null check (map_number between 0 and 4),
  team_id uuid references public.teams (id) on delete cascade,
  profile_id uuid references public.profiles (id) on delete set null,
  player_name text not null,
  kills int not null default 0, deaths int not null default 0, assists int not null default 0,
  damage int not null default 0, headshot_kills int not null default 0, rounds_played int not null default 0,
  mvp int not null default 0
);
create index match_player_stats_match_idx on public.match_player_stats (match_id, map_number);
alter table public.match_player_stats enable row level security;
create function private.match_completed(p_match uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.matches where id = p_match and status = 'completed');
$$;
create policy match_player_stats_read on public.match_player_stats for select to anon, authenticated
  using (private.match_completed(match_id) or public.is_admin() or private.is_match_participant(match_id));
grant select on public.match_player_stats to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Administration des serveurs.
-- ---------------------------------------------------------------------------
create function public.admin_save_game_server(p_id uuid, p_label text, p_host text, p_port int, p_tv_port int default null) returns uuid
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
    insert into public.game_servers (label, host, port, tv_port) values (btrim(p_label), v_host, p_port, p_tv_port) returning * into v_new;
  else
    select * into v_old from public.game_servers where id = p_id for update;
    if not found then raise exception 'Serveur introuvable.'; end if;
    update public.game_servers set label = btrim(p_label), host = v_host, port = p_port, tv_port = p_tv_port where id = p_id returning * into v_new;
  end if;
  perform private.audit(case when p_id is null then 'server.create' else 'server.update' end, 'server', v_new.id, null,
    jsonb_build_object('before', to_jsonb(v_old), 'after', to_jsonb(v_new)));
  return v_new.id;
end $$;

create function public.admin_delete_game_server(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_old public.game_servers;
begin
  perform private.require_admin();
  if exists (select 1 from private.match_servers where server_id = p_id and status <> 'finished') then
    raise exception 'Ce serveur est attribué à un match : libérez-le d''abord.';
  end if;
  delete from public.game_servers where id = p_id returning * into v_old;
  if not found then raise exception 'Serveur introuvable.'; end if;
  perform private.audit('server.delete', 'server', p_id, null, jsonb_build_object('before', to_jsonb(v_old)));
end $$;

-- Cartes du dernier veto terminé du match, dans l'ordre, avec le nom sur le serveur et le côté MatchZy
-- (team1 = équipe A du match ; « knife » sans choix de côté).
create function private.server_maps(p_match uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('map', p.map, 'server', private.map_server_name(p.map),
    'side', case when s.side is null then 'knife'
                 else case when s.team_id = m.team_a_id then 'team1_' else 'team2_' end || lower(s.side) end)
    order by p.step), '[]')
  from public.matches m
  join lateral (select v.id from public.vetoes v where v.match_id = m.id and v.status in ('done', 'validated')
                order by v.game_no desc, v.created_at desc limit 1) v on true
  join public.veto_actions p on p.veto_id = v.id and p.kind in ('pick', 'decider')
  left join public.veto_actions s on s.veto_id = v.id and s.kind = 'side' and s.map = p.map
  where m.id = p_match;
$$;

-- Nouvelle attribution = nouveaux identifiant, jeton et mot de passe (l'ancienne commande ne marche plus).
create function public.admin_assign_server(p_match uuid, p_server uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_m public.matches; v_old private.match_servers;
begin
  perform private.require_admin();
  select * into v_m from public.matches where id = p_match for update;
  if not found then raise exception 'Match introuvable.'; end if;
  if v_m.team_a_id is null or v_m.team_b_id is null then raise exception 'Les deux équipes de ce match ne sont pas encore connues.'; end if;
  if v_m.status in ('completed', 'forfeit') then raise exception 'Ce match est terminé.'; end if;
  if (select site_url from private.app_config) is null then
    raise exception 'Renseignez l''adresse du site (Administration → Site) : le serveur y lit le match et y envoie les scores.';
  end if;
  if jsonb_array_length(private.server_maps(p_match)) = 0 then
    raise exception 'Le veto des cartes de ce match doit être terminé avant de lui attribuer un serveur.';
  end if;
  if not exists (select 1 from public.game_servers where id = p_server) then raise exception 'Serveur introuvable.'; end if;
  if exists (select 1 from private.match_servers where server_id = p_server and status <> 'finished' and match_id <> p_match) then
    raise exception 'Ce serveur est déjà attribué à un autre match.';
  end if;
  select * into v_old from private.match_servers where match_id = p_match for update;
  if v_old.status = 'live' then raise exception 'La partie est en cours sur le serveur actuel : libérez-le d''abord.'; end if;
  delete from private.match_servers where match_id = p_match;
  insert into private.match_servers (match_id, server_id) values (p_match, p_server);
  perform private.audit('server.assign', 'match', p_match, v_m.tournament_id, jsonb_build_object(
    'before', jsonb_build_object('server_id', v_old.server_id), 'after', jsonb_build_object('server_id', p_server)));
end $$;

-- Libère le serveur (panne, changement de machine) ; un serveur qui a transmis son résultat reste dans l'historique.
create function public.admin_release_server(p_match uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_old private.match_servers;
begin
  perform private.require_admin();
  delete from private.match_servers where match_id = p_match and status <> 'finished' returning * into v_old;
  if not found then raise exception 'Aucun serveur attribué à ce match.'; end if;
  perform private.audit('server.release', 'match', p_match, null, jsonb_build_object(
    'before', jsonb_build_object('server_id', v_old.server_id, 'status', v_old.status)));
end $$;

-- Serveurs occupés (match en attente ou en cours), pour l'administration.
create function public.admin_busy_servers() returns table (server_id uuid, match_id uuid, status text)
language sql stable security definer set search_path = '' as $$
  select ms.server_id, ms.match_id, ms.status from private.match_servers ms where public.is_admin() and ms.status <> 'finished';
$$;

-- Serveur du match : adresse et mot de passe pour les deux équipes ; en plus pour l'administration : CSTV,
-- état, erreur et commande de chargement (avec le jeton). Rien pour les autres.
create function public.match_server(p_match uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare r record; v_admin boolean := public.is_admin();
begin
  if not (v_admin or private.is_match_participant(p_match)) then return null; end if;
  select ms.*, g.label, g.host, g.port, g.tv_port into r
  from private.match_servers ms join public.game_servers g on g.id = ms.server_id where ms.match_id = p_match;
  if not found then return null; end if;
  return jsonb_build_object('status', r.status, 'label', r.label, 'host', r.host, 'port', r.port, 'password', r.password)
    || case when v_admin then jsonb_build_object('server_id', r.server_id, 'tv_port', r.tv_port, 'last_error', r.last_error,
         'live_maps', r.live_maps, 'load', format('matchzy_loadmatch_url "%s/api/cs2/matchs/%s" "Authorization" "Bearer %s"',
           (select site_url from private.app_config), r.no, r.token)) else '{}' end;
end $$;

-- ---------------------------------------------------------------------------
-- Accès du serveur (route /api/cs2/…, clé publique du site + jeton du match).
-- ---------------------------------------------------------------------------
create function private.server_team(p_team uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', t.id::text, 'name', private.cvar_text(t.name),
    'players', coalesce((select jsonb_object_agg(pp.steam_id64, private.cvar_text(p.steam_name))
      from public.team_members tm join public.profiles p on p.id = tm.profile_id join public.profile_private pp on pp.id = p.id
      where tm.team_id = t.id and pp.steam_id64 is not null
        and p.id <> all (public.suspended_players(array(select profile_id from public.team_members where team_id = t.id)))), '{}'))
  from public.teams t where t.id = p_team;
$$;

-- Configuration du match au format MatchZy (documentation « Match Setup ») ; null si le jeton ne correspond pas.
create function public.server_match_config(p_no int, p_token text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare r private.match_servers; v_m public.matches; v_maps jsonb; v_site text := (select site_url from private.app_config);
begin
  select * into r from private.match_servers where no = p_no and token = p_token and status <> 'finished';
  if not found then return null; end if;
  select * into v_m from public.matches where id = r.match_id;
  v_maps := private.server_maps(r.match_id);
  return jsonb_build_object(
    'matchid', r.no,
    'team1', private.server_team(v_m.team_a_id),
    'team2', private.server_team(v_m.team_b_id),
    'num_maps', case v_m.format when 'bo1' then 1 when 'bo3' then 3 else 5 end,
    'maplist', (select jsonb_agg(x ->> 'server' order by o) from jsonb_array_elements(v_maps) with ordinality e(x, o)),
    'map_sides', (select jsonb_agg(x ->> 'side' order by o) from jsonb_array_elements(v_maps) with ordinality e(x, o)),
    'skip_veto', true,
    'clinch_series', true,
    'players_per_team', 5,
    'spectators', jsonb_build_object('players', coalesce((select jsonb_object_agg(pp.steam_id64, private.cvar_text(p.steam_name))
      from public.profiles p join public.profile_private pp on pp.id = p.id
      where p.role in ('admin', 'superadmin') and p.is_active and pp.steam_id64 is not null), '{}')),
    'cvars', jsonb_build_object(
      'hostname', left(private.cvar_text(private.team_name(v_m.team_a_id) || ' vs ' || private.team_name(v_m.team_b_id)), 60),
      'sv_password', r.password,
      'mp_overtime_enable', '1', -- jamais de match nul : prolongations jusqu'au vainqueur
      'matchzy_remote_log_url', v_site || '/api/cs2/evenements',
      'matchzy_remote_log_header_key', 'Authorization',
      'matchzy_remote_log_header_value', 'Bearer ' || r.token));
end $$;

-- Événement MatchZy. Renvoie false si le jeton ne correspond pas. Une erreur de traitement ne fait jamais échouer
-- l'appel : elle est gardée (last_error) et l'administration est prévenue.
create function public.server_event(p_no int, p_token text, p_event jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  r private.match_servers; v_m public.matches; v_ev text := p_event ->> 'event'; v_maps jsonb; v_n int;
  v_s record; v_winner uuid; v_game int;
begin
  select * into r from private.match_servers where no = p_no and token = p_token for update;
  if not found then return false; end if;
  if r.status = 'finished' then return true; end if; -- envoi en double : ignoré
  select * into v_m from public.matches where id = r.match_id for update;
  begin
    if v_ev = 'going_live' then
      update private.match_servers set status = 'live', updated_at = now() where match_id = r.match_id;
      if v_m.status in ('to_schedule', 'proposal_pending', 'scheduled', 'postponed', 'replay_needed') then
        update public.matches set status = 'in_progress' where id = v_m.id;
      end if;

    elsif v_ev = 'map_result' then
      v_n := (p_event ->> 'map_number')::int;
      v_maps := private.server_maps(r.match_id);
      if v_n is null or v_n < 0 or v_n >= jsonb_array_length(v_maps) then
        raise exception 'Numéro de carte inattendu : %.', p_event ->> 'map_number';
      end if;
      update private.match_servers set status = 'live', updated_at = now(), live_maps = live_maps || jsonb_build_object(v_n::text,
        jsonb_build_object('map', v_maps -> v_n ->> 'map', 'a', (p_event #>> '{team1,score}')::int, 'b', (p_event #>> '{team2,score}')::int,
          'side_a', case upper(p_event #>> '{team1,starting_side}') when 'CT' then 'CT' when 'T' then 'T' end))
      where match_id = r.match_id;
      delete from public.match_player_stats where match_id = r.match_id and map_number = v_n;
      insert into public.match_player_stats (match_id, map_number, team_id, profile_id, player_name,
        kills, deaths, assists, damage, headshot_kills, rounds_played, mvp)
      select r.match_id, v_n, case t.k when 'team1' then v_m.team_a_id else v_m.team_b_id end, pp.id,
        left(coalesce(p.steam_name, nullif(btrim(pl ->> 'name'), ''), '?'), 32),
        coalesce((pl #>> '{stats,kills}')::int, 0), coalesce((pl #>> '{stats,deaths}')::int, 0),
        coalesce((pl #>> '{stats,assists}')::int, 0), coalesce((pl #>> '{stats,damage}')::int, 0),
        coalesce((pl #>> '{stats,headshot_kills}')::int, 0), coalesce((pl #>> '{stats,rounds_played}')::int, 0),
        coalesce((pl #>> '{stats,mvp}')::int, 0)
      from (values ('team1'), ('team2')) t(k)
      cross join lateral jsonb_array_elements(case jsonb_typeof(p_event -> t.k -> 'players') when 'array' then p_event -> t.k -> 'players' else '[]' end) pl
      left join public.profile_private pp on pp.steam_id64 = pl ->> 'steamid'
      left join public.profiles p on p.id = pp.id;

    elsif v_ev = 'series_end' then
      if v_m.status in ('completed', 'forfeit', 'disputed') then
        raise exception 'Résultat du serveur non appliqué : le match est %. Scores reçus : voir la fiche du match.',
          case v_m.status when 'disputed' then 'en litige' else 'déjà terminé sur le site' end;
      end if;
      select jsonb_agg(x order by k::int) into v_maps from jsonb_each(r.live_maps) e(k, x);
      select * into v_s from private.series(v_m.format, v_maps);
      perform private.check_maps(r.match_id, v_s.maps);
      if v_s.winner_side is null then raise exception 'Match nul transmis par le serveur : partie de départage à organiser.'; end if;
      v_winner := case v_s.winner_side when 'a' then v_m.team_a_id else v_m.team_b_id end;
      perform private.finalize_match(r.match_id, v_s.maps, false);
      update public.match_results set status = 'superseded'
      where match_id = r.match_id and (status = 'pending' or (status = 'confirmed' and winner_id is not null));
      v_game := private.drawn_games(r.match_id) + 1;
      insert into public.match_results (match_id, team_id, declared_by, maps, score_a, score_b, rounds_a, rounds_b, winner_id,
                                        status, comment, responded_at, game_no)
      values (r.match_id, null, null, v_s.maps, v_s.score_a, v_s.score_b, v_s.rounds_a, v_s.rounds_b, v_winner,
              'confirmed', 'Résultat transmis par le serveur de jeu.', now(), v_game);
      update private.match_servers set status = 'finished', last_error = null, updated_at = now() where match_id = r.match_id;
      perform private.audit('result.server', 'match', r.match_id, v_m.tournament_id, jsonb_build_object(
        'before', jsonb_build_object('status', v_m.status, 'maps', v_m.maps),
        'after', jsonb_build_object('maps', v_s.maps, 'winner_id', v_winner, 'game_no', v_game)));
    end if;
  exception when others then
    update private.match_servers set last_error = left(sqlerrm, 500), updated_at = now(),
      status = case when v_ev = 'series_end' then 'finished' else status end
    where match_id = r.match_id;
    perform private.notify_admins('server', 'Serveur de jeu : à vérifier', private.match_label(r.match_id) || ' : ' || sqlerrm,
      '/admin/matchs?match=' || r.match_id, r.match_id);
  end;
  return true;
end $$;

-- ---------------------------------------------------------------------------
-- Droits (identique aux migrations précédentes, plus l'accès des serveurs de jeu).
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
