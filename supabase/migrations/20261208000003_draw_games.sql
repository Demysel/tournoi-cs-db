-- =============================================================================
-- Addendum 2/3 : annonces, clôture des inscriptions, tirage au sort (aperçu, relance,
-- modification, validation), lancement par l'administration, parties (matchs nuls et parties
-- de départage), salon de match (messages, code du match privé), sanctions, classement
-- paramétrable, règlement verrouillé après le lancement.
-- Les parties se jouent en match privé Valve dans CS2 : le site organise, partage le code,
-- planifie et enregistre les résultats ; il ne crée aucune partie CS2.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Annonces : consultables par tous sur le site, et envoyées en notification (donc par e-mail).
-- ---------------------------------------------------------------------------
create table public.announcements (
  id uuid primary key default gen_random_uuid(),
  tournament_id uuid references public.tournaments (id) on delete set null,
  title text not null check (char_length(title) between 1 and 140),
  body text not null default '' check (char_length(body) <= 4000),
  link text check (link is null or link ~ '^/'),
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);
create index announcements_created_idx on public.announcements (created_at desc);
alter table public.announcements enable row level security;
create policy announcements_public_read on public.announcements for select to anon, authenticated using (true);
grant select on public.announcements to anon, authenticated;

create function private.announce(p_tournament uuid, p_title text, p_body text, p_link text) returns void
language sql security definer set search_path = '' as $$
  insert into public.announcements (tournament_id, title, body, link, created_by)
  values (p_tournament, left(p_title, 140), left(coalesce(p_body, ''), 4000), p_link, (select id from public.profiles where id = auth.uid()));
  insert into public.notifications (user_id, kind, title, body, link, created_by)
  select p.id, 'announcement', left(p_title, 140), left(coalesce(p_body, ''), 2000), p_link,
         (select id from public.profiles where id = auth.uid())
  from public.profiles p where p.is_active;
$$;

-- Notifications manuelles : « all » devient une annonce publique.
create or replace function public.admin_send_notification(p_audience text, p_target uuid, p_title text, p_body text, p_link text default null)
returns int language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_n int; v_link text := nullif(btrim(coalesce(p_link, '')), '');
begin
  if p_audience not in ('all', 'team', 'captain', 'match') then raise exception 'Destinataires inconnus.'; end if;
  if char_length(btrim(coalesce(p_title, ''))) not between 1 and 140 then raise exception 'Le titre est obligatoire (140 caractères maximum).'; end if;
  if v_link is not null and v_link !~ '^/' then raise exception 'Le lien doit être une adresse interne commençant par « / ».'; end if;
  if p_audience = 'all' then
    perform private.announce(private.current_tournament(), btrim(p_title), p_body, v_link);
    select count(*) into v_n from public.profiles where is_active;
  else
    insert into public.notifications (user_id, kind, title, body, link, match_id, team_id, created_by)
    select distinct u, 'announcement', btrim(p_title), left(coalesce(p_body, ''), 2000), v_link,
           case when p_audience = 'match' then p_target end, case when p_audience in ('team', 'captain') then p_target end, v_uid
    from (
      select tm.profile_id as u from public.team_members tm where p_audience = 'team' and tm.team_id = p_target
      union all select t.captain_id from public.teams t where p_audience = 'captain' and t.id = p_target
      union all select tm.profile_id from public.matches m join public.team_members tm on tm.team_id in (m.team_a_id, m.team_b_id)
                where p_audience = 'match' and m.id = p_target
    ) x where u is not null;
    get diagnostics v_n = row_count;
  end if;
  perform private.audit('notification.send', 'notification', p_target, null,
    jsonb_build_object('after', jsonb_build_object('audience', p_audience, 'title', p_title, 'body', p_body, 'count', v_n),
                       'team_id', case when p_audience in ('team', 'captain') then p_target end,
                       'match_id', case when p_audience = 'match' then p_target end));
  return v_n;
end $$;

-- ---------------------------------------------------------------------------
-- Statut de l'édition : l'administration garde la main (ouverture, clôture, lancement).
-- ---------------------------------------------------------------------------
create or replace function public.admin_set_tournament_status(p_tournament uuid, p_status public.tournament_status) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_t public.tournaments;
begin
  select * into v_t from public.tournaments where id = p_tournament for update;
  if not found then raise exception 'Tournoi introuvable.'; end if;
  perform private.require_open_edition(p_tournament);
  if v_t.status = p_status then return; end if;
  if p_status = 'in_progress' and v_t.phase is null then
    raise exception 'Validez d''abord le tirage au sort des poules (ou créez l''arbre éliminatoire), puis lancez la compétition.';
  end if;
  if p_status in ('upcoming', 'registration_open', 'registration_closed', 'preparation') and v_t.phase is not null then
    raise exception 'Les poules ou l''arbre existent : réinitialisez-les d''abord.';
  end if;
  if p_status in ('registration_open', 'in_progress')
     and not exists (select 1 from public.rules where tournament_id = p_tournament and status = 'published') then
    raise exception 'Publiez d''abord le règlement : il doit être connu avant les inscriptions et le lancement.';
  end if;
  update public.tournaments set status = p_status where id = p_tournament;
  if p_status = 'registration_open' then
    perform private.announce(p_tournament, 'Les inscriptions sont ouvertes', 'Inscrivez votre équipe à ' || v_t.name || ' !', '/tournoi');
  elsif p_status = 'registration_closed' then
    perform private.announce(p_tournament, 'Inscriptions clôturées',
      'Les inscriptions à ' || v_t.name || ' sont closes. Le tirage au sort des poules suivra.', '/tournoi');
  elsif p_status = 'in_progress' then
    perform private.announce(p_tournament, 'La compétition est lancée',
      v_t.name || ' commence : capitaines, proposez vos créneaux à vos adversaires.', '/calendrier');
  end if;
  perform private.audit('tournament.status', 'tournament', p_tournament, p_tournament,
    jsonb_build_object('from', v_t.status, 'to', p_status));
end $$;

-- Bilan des inscriptions : validées, en attente, équipes incomplètes (titulaires manquants).
create function private.registration_summary(p_tournament uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'approved', count(*) filter (where r.status = 'approved'),
    'pending', count(*) filter (where r.status = 'pending'),
    'incomplete', coalesce(jsonb_agg(jsonb_build_object('team_id', t.id, 'name', t.name, 'starters', x.n, 'required', s.starters))
                    filter (where r.status in ('pending', 'approved') and x.n < s.starters), '[]'::jsonb))
  from public.tournament_registrations r
  join public.teams t on t.id = r.team_id
  join public.tournament_settings s on s.tournament_id = r.tournament_id
  cross join lateral (select count(*)::int as n from public.team_members tm where tm.team_id = t.id and tm.role = 'starter') x
  where r.tournament_id = p_tournament;
$$;

-- Commande de clôture des inscriptions : renvoie le bilan à traiter avant le tirage.
create function public.admin_close_registrations(p_tournament uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin();
begin
  if (select status from public.tournaments where id = p_tournament) is distinct from 'registration_open' then
    raise exception 'Les inscriptions ne sont pas ouvertes.';
  end if;
  perform public.admin_set_tournament_status(p_tournament, 'registration_closed');
  return private.registration_summary(p_tournament);
end $$;

create function public.admin_registration_summary(p_tournament uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_admin();
  return private.registration_summary(p_tournament);
end $$;

-- ---------------------------------------------------------------------------
-- Tirage au sort des poules : brouillon visible de l'administration seule, relançable et
-- modifiable ; la validation crée les poules et les matchs. Chaque étape est journalisée.
-- ---------------------------------------------------------------------------
create table public.draws (
  tournament_id uuid primary key references public.tournaments (id) on delete cascade,
  groups jsonb not null check (jsonb_typeof(groups) = 'array'),
  runs int not null default 1,
  validated_at timestamptz,
  updated_by uuid references public.profiles (id) on delete set null,
  updated_at timestamptz not null default now()
);
alter table public.draws enable row level security;
create policy draws_admin_read on public.draws for select to authenticated using (public.is_admin());
grant select on public.draws to authenticated;

create function private.check_draw_allowed(p_tournament uuid) returns void
language plpgsql stable security definer set search_path = '' as $$
declare v_t public.tournaments; v_pending int;
begin
  select * into v_t from public.tournaments where id = p_tournament;
  if not found then raise exception 'Tournoi introuvable.'; end if;
  perform private.require_open_edition(p_tournament);
  if v_t.status not in ('registration_closed', 'preparation') then
    raise exception 'Clôturez d''abord les inscriptions : le tirage au sort se fait après la clôture.';
  end if;
  if v_t.phase is not null then raise exception 'Le tirage est déjà validé (les poules ou l''arbre existent).'; end if;
  select count(*) into v_pending from public.tournament_registrations where tournament_id = p_tournament and status = 'pending';
  if v_pending > 0 then raise exception 'Statuez d''abord sur % inscription(s) en attente.', v_pending; end if;
end $$;

-- p_groups = [{"name": "Poule A", "teams": ["uuid", ...]}, ...] : chaque équipe validée une fois.
create function private.check_groups(p_tournament uuid, p_groups jsonb) returns void
language plpgsql stable security definer set search_path = '' as $$
declare v_ids uuid[]; v_approved uuid[]; v_g jsonb;
begin
  select coalesce(array_agg(team_id), '{}') into v_approved from public.tournament_registrations
  where tournament_id = p_tournament and status = 'approved';
  if coalesce(array_length(v_approved, 1), 0) < 2 then raise exception 'Il faut au moins 2 équipes validées.'; end if;
  if jsonb_typeof(p_groups) is distinct from 'array' or jsonb_array_length(p_groups) = 0 then raise exception 'Aucune poule fournie.'; end if;
  for v_g in select value from jsonb_array_elements(p_groups) loop
    if jsonb_typeof(v_g -> 'teams') is distinct from 'array' or jsonb_array_length(v_g -> 'teams') < 2 then
      raise exception 'Chaque poule doit contenir au moins 2 équipes.';
    end if;
  end loop;
  select coalesce(array_agg(private.try_uuid(x)), '{}') into v_ids
  from jsonb_array_elements(p_groups) g, jsonb_array_elements_text(g -> 'teams') x;
  if cardinality(v_ids) <> (select count(distinct x) from unnest(v_ids) x) then
    raise exception 'Une équipe apparaît dans plusieurs poules.';
  end if;
  if exists (select 1 from unnest(v_ids) x where x is null or not x = any (v_approved))
     or exists (select 1 from unnest(v_approved) a where not a = any (v_ids)) then
    raise exception 'Chaque équipe validée doit figurer dans exactement une poule.';
  end if;
end $$;

-- Tirage : répartition aléatoire équilibrée, équipes d'une même agence séparées autant que possible.
create function public.admin_run_draw(p_tournament uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_s public.tournament_settings; v_n int; v_g int; v_groups jsonb; v_runs int;
begin
  perform private.check_draw_allowed(p_tournament);
  select * into v_s from public.tournament_settings where tournament_id = p_tournament;
  select count(*) into v_n from public.tournament_registrations where tournament_id = p_tournament and status = 'approved';
  if v_n < 2 then raise exception 'Il faut au moins 2 équipes validées.'; end if;
  v_g := coalesce(v_s.group_count, greatest(1, least(round(v_n::numeric / v_s.group_size)::int, v_n / 3)));
  if v_g > v_n / 2 then raise exception 'Trop de poules (%) pour % équipes : 2 équipes minimum par poule.', v_g, v_n; end if;
  with t as (
    select r.team_id, coalesce(tm.agency_id::text, tm.id::text) as k, random() as rnd
    from public.tournament_registrations r join public.teams tm on tm.id = r.team_id
    where r.tournament_id = p_tournament and r.status = 'approved'),
  a as (select k, count(*) as c, random() as ar from t group by k),
  o as (select t.team_id, (((row_number() over (order by a.c desc, a.ar, t.rnd)) - 1) % v_g)::int as g from t join a using (k))
  select jsonb_agg(jsonb_build_object('name', 'Poule ' || case when v_g <= 26 then chr(65 + g) else (g + 1)::text end, 'teams', teams) order by g)
    into v_groups
  from (select g, jsonb_agg(team_id) as teams from o group by g) x;
  insert into public.draws (tournament_id, groups, runs, updated_by) values (p_tournament, v_groups, 1, v_uid)
  on conflict (tournament_id) do update set groups = excluded.groups, runs = public.draws.runs + 1, validated_at = null,
    updated_by = v_uid, updated_at = now()
  returning runs into v_runs;
  perform private.audit('draw.run', 'tournament', p_tournament, p_tournament,
    jsonb_build_object('after', v_groups, 'comment', 'Tirage n° ' || v_runs));
  return jsonb_build_object('groups', v_groups, 'runs', v_runs, 'summary', private.registration_summary(p_tournament));
end $$;

create function public.admin_edit_draw(p_tournament uuid, p_groups jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_old jsonb; v_new jsonb;
begin
  perform private.check_draw_allowed(p_tournament);
  select groups into v_old from public.draws where tournament_id = p_tournament for update;
  if v_old is null then raise exception 'Lancez d''abord le tirage au sort.'; end if;
  perform private.check_groups(p_tournament, p_groups);
  select jsonb_agg(jsonb_build_object('name', coalesce(nullif(left(btrim(g ->> 'name'), 30), ''), 'Poule ' || o), 'teams', g -> 'teams') order by o)
    into v_new from jsonb_array_elements(p_groups) with ordinality x(g, o);
  update public.draws set groups = v_new, updated_by = v_uid, updated_at = now() where tournament_id = p_tournament;
  perform private.audit('draw.edit', 'tournament', p_tournament, p_tournament, jsonb_build_object('before', v_old, 'after', v_new));
end $$;

create function private.create_groups(p_tournament uuid, p_groups jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare v_g jsonb; v_pos int := 0; v_gid uuid;
begin
  for v_g in select value from jsonb_array_elements(p_groups) loop
    v_pos := v_pos + 1;
    insert into public.groups (tournament_id, name, position)
    values (p_tournament, coalesce(nullif(left(btrim(v_g ->> 'name'), 30), ''), 'Poule ' || v_pos), v_pos)
    returning id into v_gid;
    insert into public.group_teams (group_id, team_id, tournament_id)
    select v_gid, x::uuid, p_tournament from jsonb_array_elements_text(v_g -> 'teams') x;
    perform private.create_group_matches(v_gid);
  end loop;
  -- Les matchs existent ; ils se jouent quand l'administration lance la compétition.
  update public.tournaments set phase = 'groups', status = 'preparation' where id = p_tournament;
  perform private.notify_team(r.team_id, false, 'groups', 'Tirage au sort validé',
    'Découvrez votre poule. Les matchs se planifient dès le lancement de la compétition par l''administration.', '/poules')
  from public.tournament_registrations r where r.tournament_id = p_tournament and r.status = 'approved';
end $$;

create function public.admin_validate_draw(p_tournament uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_d public.draws;
begin
  perform private.check_draw_allowed(p_tournament);
  select * into v_d from public.draws where tournament_id = p_tournament for update;
  if not found then raise exception 'Lancez d''abord le tirage au sort.'; end if;
  perform private.check_groups(p_tournament, v_d.groups); -- les inscriptions ont pu changer depuis le tirage
  perform private.create_groups(p_tournament, v_d.groups);
  update public.draws set validated_at = now(), updated_by = v_uid, updated_at = now() where tournament_id = p_tournament;
  perform private.audit('draw.validate', 'tournament', p_tournament, p_tournament,
    jsonb_build_object('after', v_d.groups, 'comment', 'Tirage n° ' || v_d.runs || ' validé'));
end $$;

-- Les poules ne se créent plus qu'en validant un tirage.
drop function public.admin_create_groups(uuid, jsonb);

create or replace function public.admin_reset_groups(p_tournament uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin();
begin
  if (select phase from public.tournaments where id = p_tournament) is distinct from 'groups' then
    raise exception 'Seule une phase de poules non suivie de l''arbre peut être réinitialisée.';
  end if;
  if exists (select 1 from public.groups g where g.tournament_id = p_tournament and private.group_has_results(g.id)) then
    raise exception 'Des résultats existent déjà : réinitialisation impossible.';
  end if;
  delete from public.matches where tournament_id = p_tournament and phase = 'groups';
  delete from public.groups where tournament_id = p_tournament;
  delete from public.tournament_rounds where tournament_id = p_tournament and phase = 'groups';
  update public.tournaments set phase = null, status = 'preparation' where id = p_tournament;
  update public.draws set validated_at = null where tournament_id = p_tournament;
  perform private.audit('groups.reset', 'tournament', p_tournament, p_tournament);
end $$;

-- ---------------------------------------------------------------------------
-- Arbre éliminatoire : sans phase de poules, il est créé en préparation et lancé par l'administration.
-- ---------------------------------------------------------------------------
create or replace function public.admin_create_bracket(p_tournament uuid, p_seeds uuid[], p_force boolean default false) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_admin(); v_t public.tournaments; v_s public.tournament_settings;
  v_n int := coalesce(array_length(p_seeds, 1), 0); v_size int := 2; v_rounds int := 1; v_left int;
  v_order int[]; v_round uuid; v_match uuid; v_third uuid; v_a uuid; v_b uuid; v_sa int; v_sb int; v_bye record;
begin
  select * into v_t from public.tournaments where id = p_tournament for update;
  if not found then raise exception 'Tournoi introuvable.'; end if;
  perform private.require_open_edition(p_tournament);
  select * into v_s from public.tournament_settings where tournament_id = p_tournament;
  if v_t.phase = 'playoffs' then raise exception 'L''arbre existe déjà.'; end if;
  if v_t.phase is null and v_t.status not in ('registration_closed', 'preparation') then
    raise exception 'Clôturez d''abord les inscriptions.';
  end if;
  if v_t.phase = 'groups' and not p_force then
    select count(*) into v_left from public.matches where tournament_id = p_tournament and phase = 'groups' and status not in ('completed', 'forfeit');
    if v_left > 0 then raise exception '% match(s) de poule restent à terminer (cochez « forcer » pour passer outre).', v_left; end if;
  end if;
  if v_n < 2 then raise exception 'Il faut au moins 2 équipes qualifiées.'; end if;
  if v_n <> (select count(distinct x) from unnest(p_seeds) x) then raise exception 'Une équipe apparaît deux fois.'; end if;
  if exists (select 1 from unnest(p_seeds) x where not exists (
      select 1 from public.tournament_registrations r where r.tournament_id = p_tournament and r.team_id = x and r.status = 'approved')) then
    raise exception 'Seules les équipes validées peuvent être qualifiées.';
  end if;

  while v_size < v_n loop v_size := v_size * 2; v_rounds := v_rounds + 1; end loop;
  v_order := private.seed_order(v_size);

  for r in 1 .. v_rounds loop
    v_round := private.ensure_round(p_tournament, 'playoffs', r, private.round_name(v_size / (2 ^ (r - 1))::int),
                                    case when r = v_rounds then v_s.final_format else v_s.playoff_format end);
    for pos in 0 .. (v_size / (2 ^ r)::int) - 1 loop
      v_a := null; v_b := null; v_sa := null; v_sb := null;
      if r = 1 then
        v_sa := v_order[2 * pos + 1]; v_sb := v_order[2 * pos + 2];
        if v_sa <= v_n then v_a := p_seeds[v_sa]; end if;
        if v_sb <= v_n then v_b := p_seeds[v_sb]; end if;
      end if;
      insert into public.matches (tournament_id, phase, round_id, team_a_id, team_b_id, format, is_bye, status, winner_id, completed_at)
      values (p_tournament, 'playoffs', v_round, coalesce(v_a, v_b), case when v_a is null then null else v_b end,
              case when r = v_rounds then v_s.final_format else v_s.playoff_format end,
              r = 1 and (v_a is null or v_b is null),
              case when r = 1 and (v_a is null or v_b is null) then 'completed'::public.match_status else 'to_schedule'::public.match_status end,
              case when r = 1 and (v_a is null or v_b is null) then coalesce(v_a, v_b) end,
              case when r = 1 and (v_a is null or v_b is null) then now() end)
      returning id into v_match;
      insert into public.bracket_slots (tournament_id, round_id, position, match_id, seed_a, seed_b)
      values (p_tournament, v_round, pos, v_match,
              case when v_a is null then v_sb else v_sa end, case when v_a is null or v_b is null then null else v_sb end);
    end loop;
  end loop;

  update public.bracket_slots s set next_slot_id = n.id, next_side = case when s.position % 2 = 0 then 'a' else 'b' end
  from public.tournament_rounds r1, public.tournament_rounds r2, public.bracket_slots n
  where s.round_id = r1.id and r1.tournament_id = p_tournament and r1.phase = 'playoffs'
    and r2.tournament_id = p_tournament and r2.phase = 'playoffs' and r2.number = r1.number + 1
    and n.round_id = r2.id and n.position = s.position / 2 and not n.is_third_place;

  if v_s.third_place_match and v_rounds >= 2 then
    select id into v_round from public.tournament_rounds where tournament_id = p_tournament and phase = 'playoffs' and number = v_rounds;
    insert into public.matches (tournament_id, phase, round_id, format)
    values (p_tournament, 'playoffs', v_round, v_s.final_format) returning id into v_match;
    insert into public.bracket_slots (tournament_id, round_id, position, is_third_place, match_id)
    values (p_tournament, v_round, 0, true, v_match) returning id into v_third;
    update public.bracket_slots s set loser_slot_id = v_third, loser_side = case when s.position % 2 = 0 then 'a' else 'b' end
    from public.tournament_rounds r1
    where s.round_id = r1.id and r1.tournament_id = p_tournament and r1.phase = 'playoffs' and r1.number = v_rounds - 1;
  end if;

  update public.tournaments set phase = 'playoffs',
    status = case when v_t.status = 'in_progress' then 'in_progress'::public.tournament_status else 'preparation'::public.tournament_status end
  where id = p_tournament;

  for v_bye in select m.id from public.matches m where m.tournament_id = p_tournament and m.phase = 'playoffs' and m.is_bye loop
    perform private.advance_bracket(v_bye.id);
  end loop;

  perform private.notify_team(x, false, 'playoffs', 'Qualifiés pour la phase finale !',
    'Votre équipe est qualifiée. Consultez l''arbre et préparez votre prochain match.', '/playoffs')
  from unnest(p_seeds) x;
  perform private.audit('bracket.create', 'tournament', p_tournament, p_tournament, jsonb_build_object('seeds', p_seeds, 'size', v_size));
end $$;

-- Les capitaines n'agissent sur les matchs qu'une fois la compétition lancée.
create function private.require_launched(p_tournament uuid) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if (select status from public.tournaments where id = p_tournament) is distinct from 'in_progress' then
    raise exception 'La compétition n''est pas encore lancée par l''administration.';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Parties. Chaque déclaration de résultat est une partie, gardée dans l'historique.
-- BO1 : une partie par déclaration ; un match nul est enregistré comme tel et la rencontre
-- reste ouverte (« Match nul — départage nécessaire ») jusqu'à une partie gagnée.
-- BO3/BO5 : une carte nulle se rejoue et ne compte pas.
-- Les scores de plusieurs parties ne s'additionnent jamais : seule la partie décisive compte.
-- ---------------------------------------------------------------------------
alter table public.match_results alter column winner_id drop not null; -- null = match nul
alter table public.match_results alter column team_id drop not null;   -- null = saisie de l'administration
alter table public.match_results add column game_no int not null default 1 check (game_no >= 1);

create or replace function private.series(p_format public.match_format, p_maps jsonb,
  out score_a int, out score_b int, out rounds_a int, out rounds_b int, out winner_side text, out maps jsonb)
language plpgsql immutable set search_path = '' as $$
declare
  v_need int := case p_format when 'bo1' then 1 when 'bo3' then 2 else 3 end;
  v_m jsonb; v_a int; v_b int; v_n int := 0; v_wa int := 0; v_wb int := 0;
begin
  rounds_a := 0; rounds_b := 0; maps := '[]'::jsonb;
  if p_maps is null or jsonb_typeof(p_maps) <> 'array' or jsonb_array_length(p_maps) = 0 then
    raise exception 'Saisissez le score d''au moins une carte.';
  end if;
  if p_format = 'bo1' and jsonb_array_length(p_maps) > 1 then
    raise exception 'Un BO1 se déclare partie par partie : une seule carte (une partie rejouée après un match nul se déclare à part).';
  end if;
  for v_m in select value from jsonb_array_elements(p_maps) loop
    v_n := v_n + 1;
    if v_wa = v_need or v_wb = v_need then
      raise exception 'Trop de cartes : la série était déjà gagnée après la carte %.', v_n - 1;
    end if;
    begin
      v_a := (v_m ->> 'a')::int; v_b := (v_m ->> 'b')::int;
    exception when others then
      raise exception 'Score invalide sur la carte %.', v_n;
    end;
    if v_a is null or v_b is null or v_a < 0 or v_b < 0 or v_a > 99 or v_b > 99 then
      raise exception 'Score invalide sur la carte %.', v_n;
    end if;
    if v_a > v_b then v_wa := v_wa + 1; elsif v_b > v_a then v_wb := v_wb + 1; end if;
    -- Carte nulle d'une série : ni victoire ni manches (elle est rejouée).
    if v_a <> v_b or p_format = 'bo1' then rounds_a := rounds_a + v_a; rounds_b := rounds_b + v_b; end if;
    maps := maps || jsonb_build_array(jsonb_build_object(
      'map', nullif(left(btrim(coalesce(v_m ->> 'map', '')), 30), ''), 'a', v_a, 'b', v_b));
  end loop;
  if p_format = 'bo1' and v_wa = 0 and v_wb = 0 then
    winner_side := null; score_a := rounds_a; score_b := rounds_b; -- match nul
    return;
  end if;
  if v_wa <> v_need and v_wb <> v_need then
    raise exception 'Série incomplète : il faut % carte(s) gagnée(s) pour remporter un % (une carte nulle se rejoue).', v_need, upper(p_format::text);
  end if;
  winner_side := case when v_wa = v_need then 'a' else 'b' end;
  if p_format = 'bo1' then score_a := rounds_a; score_b := rounds_b;
  else score_a := v_wa; score_b := v_wb; end if;
end $$;

-- Carte obligatoire pour chaque partie, prise dans le pool de l'édition s'il est défini.
create function private.check_maps(p_match uuid, p_maps jsonb) returns void
language plpgsql stable security definer set search_path = '' as $$
declare v_pool text[]; v_m jsonb; v_name text;
begin
  select s.map_pool into v_pool from public.matches m
  join public.tournament_settings s on s.tournament_id = m.tournament_id where m.id = p_match;
  for v_m in select value from jsonb_array_elements(p_maps) loop
    v_name := btrim(coalesce(v_m ->> 'map', ''));
    if v_name = '' then raise exception 'Indiquez la carte jouée pour chaque partie.'; end if;
    if cardinality(v_pool) > 0 and not v_name = any (v_pool) then
      raise exception 'La carte « % » ne fait pas partie du pool de cartes de l''édition.', v_name;
    end if;
  end loop;
end $$;

create function private.drawn_games(p_match uuid) returns int
language sql stable security definer set search_path = '' as $$
  select count(*)::int from public.match_results where match_id = p_match and status = 'confirmed' and winner_id is null;
$$;

-- Match nul validé : la rencontre reste ouverte, une partie de départage est à planifier.
create function private.record_draw(p_match uuid, p_game int) returns void
language plpgsql security definer set search_path = '' as $$
declare v_m public.matches;
begin
  select * into v_m from public.matches where id = p_match for update;
  update public.matches set status = 'replay_needed', previous_status = null, scheduled_at = null where id = p_match;
  update public.match_scheduling_proposals set status = 'superseded', responded_at = now()
  where match_id = p_match and status = 'pending';
  perform private.notify_team(t, false, 'match_draw', 'Match nul — départage nécessaire',
    private.match_label(p_match) || ' : la partie n° ' || p_game || ' s''est terminée sur un match nul. '
    || 'Capitaines, planifiez une partie de départage : seule la partie décisive comptera.', '/matchs/' || p_match, p_match)
  from unnest(array[v_m.team_a_id, v_m.team_b_id]) t;
  perform private.audit('match.replay', 'match', p_match, v_m.tournament_id, jsonb_build_object(
    'before', jsonb_build_object('status', v_m.status),
    'after', jsonb_build_object('status', 'replay_needed', 'game_no', p_game + 1),
    'comment', 'Partie de départage n° ' || (p_game + 1) || ' créée après un match nul.'));
end $$;

create or replace function private.resting_status(p_match uuid) returns public.match_status
language sql stable security definer set search_path = '' as $$
  select case
    when exists (select 1 from public.match_results r where r.match_id = m.id and r.status = 'pending') then 'result_pending'
    when m.scheduled_at is not null then 'scheduled'
    when exists (select 1 from public.match_scheduling_proposals p where p.match_id = m.id and p.status = 'pending' and p.kind = 'slot') then 'proposal_pending'
    when private.drawn_games(m.id) > 0 then 'replay_needed'
    else 'to_schedule' end::public.match_status
  from public.matches m where m.id = p_match;
$$;

-- Validation définitive : seulement par une partie gagnée (ou un forfait).
create or replace function private.finalize_match(p_match uuid, p_maps jsonb, p_forfeit boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare v_m public.matches; v_s record; v_winner uuid;
begin
  select * into v_m from public.matches where id = p_match for update;
  if v_m.team_a_id is null or v_m.team_b_id is null then
    raise exception 'Les deux équipes de ce match ne sont pas encore connues.';
  end if;
  select * into v_s from private.series(v_m.format, p_maps);
  if v_s.winner_side is null then raise exception 'Un match nul ne termine pas la rencontre : une partie de départage est nécessaire.'; end if;
  v_winner := case v_s.winner_side when 'a' then v_m.team_a_id else v_m.team_b_id end;

  update public.matches set
    status = case when p_forfeit then 'forfeit'::public.match_status else 'completed'::public.match_status end,
    previous_status = null, score_a = v_s.score_a, score_b = v_s.score_b,
    rounds_a = v_s.rounds_a, rounds_b = v_s.rounds_b, maps = v_s.maps,
    winner_id = v_winner, is_forfeit = p_forfeit, completed_at = now()
  where id = p_match;

  update public.match_results set status = 'superseded' where match_id = p_match and status = 'pending';
  update public.match_scheduling_proposals set status = 'superseded', responded_at = now()
  where match_id = p_match and status = 'pending';

  if v_m.phase = 'groups' then
    perform private.refresh_group_standings(v_m.group_id);
  else
    perform private.advance_bracket(p_match);
  end if;

  perform private.notify_team(t, false, 'match_result', 'Résultat validé',
    private.team_name(v_m.team_a_id) || ' ' || v_s.score_a || ' – ' || v_s.score_b || ' ' || private.team_name(v_m.team_b_id)
      || case when p_forfeit then ' (forfait)' else '' end,
    '/matchs/' || p_match, p_match)
  from unnest(array[v_m.team_a_id, v_m.team_b_id]) t;
end $$;

create or replace function public.declare_result(p_match uuid, p_maps jsonb, p_comment text default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user(); v_m public.matches; v_team uuid; v_other uuid; v_s record;
  v_pending public.match_results; v_id uuid; v_game int; v_winner uuid;
begin
  select * into v_m from public.matches where id = p_match for update;
  if not found then raise exception 'Match introuvable.'; end if;
  v_team := private.captain_side(v_m, v_uid);
  if v_team is null then raise exception 'Seul le capitaine d''une des deux équipes peut déclarer le résultat.'; end if;
  if v_m.team_a_id is null or v_m.team_b_id is null or v_m.is_bye then raise exception 'Ce match ne se joue pas.'; end if;
  perform private.require_launched(v_m.tournament_id);
  if v_m.status in ('completed', 'forfeit') then raise exception 'Ce match est déjà terminé.'; end if;
  if v_m.status = 'disputed' then raise exception 'Ce match est en litige : l''administration va trancher.'; end if;
  select * into v_pending from public.match_results where match_id = p_match and status = 'pending';
  if v_pending.id is not null then
    if v_pending.team_id is distinct from v_team then
      raise exception 'L''adversaire a déjà déclaré un résultat : confirmez-le ou contestez-le.';
    end if;
    update public.match_results set status = 'superseded' where id = v_pending.id; -- correction de sa propre déclaration
  end if;
  select * into v_s from private.series(v_m.format, p_maps);
  perform private.check_maps(p_match, v_s.maps);
  v_game := private.drawn_games(p_match) + 1;
  v_winner := case v_s.winner_side when 'a' then v_m.team_a_id when 'b' then v_m.team_b_id end;
  insert into public.match_results (match_id, team_id, declared_by, maps, score_a, score_b, rounds_a, rounds_b, winner_id, comment, game_no)
  values (p_match, v_team, v_uid, v_s.maps, v_s.score_a, v_s.score_b, v_s.rounds_a, v_s.rounds_b, v_winner,
          nullif(left(btrim(coalesce(p_comment, '')), 1000), ''), v_game)
  returning id into v_id;
  update public.matches set
    previous_status = case when status = 'result_pending' then previous_status else status end,
    status = 'result_pending'
  where id = p_match;
  update public.match_scheduling_proposals set status = 'superseded', responded_at = now()
  where match_id = p_match and status = 'pending';
  v_other := case when v_team = v_m.team_a_id then v_m.team_b_id else v_m.team_a_id end;
  perform private.notify_team(v_other, true, 'result_to_confirm', 'Résultat à confirmer',
    private.team_name(v_team) || ' déclare (partie n° ' || v_game || ') : ' || private.team_name(v_m.team_a_id) || ' ' || v_s.score_a || ' – ' ||
    v_s.score_b || ' ' || private.team_name(v_m.team_b_id) || case when v_winner is null then ' (match nul)' else '' end
    || '. Confirmez ou contestez.', '/matchs/' || p_match, p_match);
  perform private.audit('result.declare', 'match', p_match, v_m.tournament_id,
    jsonb_build_object('result_id', v_id, 'team_id', v_team,
      'after', jsonb_build_object('maps', v_s.maps, 'game_no', v_game, 'draw', v_winner is null, 'winner_id', v_winner)));
  return v_id;
end $$;

create or replace function public.respond_result(p_result uuid, p_confirm boolean, p_comment text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user(); v_r public.match_results; v_m public.matches; v_side uuid; v_dispute uuid;
begin
  select * into v_r from public.match_results where id = p_result for update;
  if not found then raise exception 'Résultat introuvable.'; end if;
  if v_r.status <> 'pending' then raise exception 'Ce résultat a déjà été traité.'; end if;
  select * into v_m from public.matches where id = v_r.match_id for update;
  v_side := private.captain_side(v_m, v_uid);
  if v_side is null or v_side = v_r.team_id then
    raise exception 'Seul le capitaine adverse peut confirmer ou contester ce résultat.';
  end if;
  if p_confirm then
    update public.match_results set status = 'confirmed', responded_by = v_uid, responded_at = now(),
      response_comment = nullif(left(btrim(coalesce(p_comment, '')), 1000), '') where id = p_result;
    if v_r.winner_id is null then
      perform private.record_draw(v_m.id, v_r.game_no);
    else
      perform private.finalize_match(v_m.id, v_r.maps, false);
    end if;
    perform private.audit('result.confirm', 'match', v_m.id, v_m.tournament_id, jsonb_build_object('result_id', p_result, 'team_id', v_side,
      'after', jsonb_build_object('game_no', v_r.game_no, 'draw', v_r.winner_id is null, 'maps', v_r.maps), 'comment', p_comment));
  else
    if char_length(btrim(coalesce(p_comment, ''))) < 5 then
      raise exception 'Expliquez la raison de la contestation (5 caractères minimum).';
    end if;
    update public.match_results set status = 'contested', responded_by = v_uid, responded_at = now(),
      response_comment = left(btrim(p_comment), 1000) where id = p_result;
    insert into public.match_disputes (match_id, result_id, team_id, opened_by, kind, reason)
    values (v_m.id, p_result, v_side, v_uid, 'result', left(btrim(p_comment), 2000)) returning id into v_dispute;
    update public.matches set status = 'disputed' where id = v_m.id; -- previous_status garde le statut d'avant la déclaration
    perform private.notify_admins('dispute', 'Résultat contesté', private.match_label(v_m.id) || ' : ' || left(btrim(p_comment), 200),
      '/admin/litiges', v_m.id);
    perform private.notify_team(v_r.team_id, true, 'dispute', 'Résultat contesté',
      'L''adversaire conteste votre déclaration. L''administration va trancher.', '/matchs/' || v_m.id, v_m.id);
    perform private.audit('result.contest', 'match', v_m.id, v_m.tournament_id, jsonb_build_object('result_id', p_result,
      'dispute_id', v_dispute, 'team_id', v_side, 'before', jsonb_build_object('maps', v_r.maps), 'comment', p_comment));
  end if;
end $$;

-- Décision de l'administration : une partie (gagnée ou nulle), toujours justifiée.
create or replace function public.admin_set_result(p_match uuid, p_maps jsonb, p_note text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_m public.matches; v_s record; v_game int; v_winner uuid;
begin
  select * into v_m from public.matches where id = p_match for update;
  if not found then raise exception 'Match introuvable.'; end if;
  if v_m.is_bye then raise exception 'Une exemption n''a pas de résultat.'; end if;
  if char_length(btrim(coalesce(p_note, ''))) < 3 then raise exception 'Justifiez la décision (3 caractères minimum).'; end if;
  select * into v_s from private.series(v_m.format, p_maps);
  perform private.check_maps(p_match, v_s.maps);
  if v_s.winner_side is null and v_m.status in ('completed', 'forfeit') then
    raise exception 'Ce match est terminé : pour le corriger, saisissez une partie gagnée.';
  end if;
  v_winner := case v_s.winner_side when 'a' then v_m.team_a_id when 'b' then v_m.team_b_id end;
  if v_winner is not null then
    perform private.finalize_match(p_match, v_s.maps, false); -- vérifie aussi l'arbre (match suivant déjà commencé)
  end if;
  update public.match_results set status = 'superseded'
  where match_id = p_match and (status = 'pending' or (status = 'confirmed' and winner_id is not null));
  v_game := private.drawn_games(p_match) + 1;
  insert into public.match_results (match_id, team_id, declared_by, maps, score_a, score_b, rounds_a, rounds_b, winner_id,
                                    status, comment, responded_by, responded_at, game_no)
  values (p_match, null, v_uid, v_s.maps, v_s.score_a, v_s.score_b, v_s.rounds_a, v_s.rounds_b, v_winner,
          'confirmed', left(btrim(p_note), 1000), v_uid, now(), v_game);
  if v_winner is null then perform private.record_draw(p_match, v_game); end if;
  perform private.close_disputes(p_match, btrim(p_note));
  perform private.audit('result.admin_set', 'match', p_match, v_m.tournament_id, jsonb_build_object(
    'before', jsonb_build_object('status', v_m.status, 'score_a', v_m.score_a, 'score_b', v_m.score_b, 'maps', v_m.maps),
    'after', jsonb_build_object('maps', v_s.maps, 'winner_id', v_winner, 'draw', v_winner is null, 'game_no', v_game),
    'note', p_note));
end $$;

create or replace function public.admin_forfeit(p_match uuid, p_forfeiting_team uuid, p_note text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_m public.matches;
begin
  select * into v_m from public.matches where id = p_match for update;
  if not found then raise exception 'Match introuvable.'; end if;
  if v_m.is_bye then raise exception 'Une exemption n''a pas de résultat.'; end if;
  if char_length(btrim(coalesce(p_note, ''))) < 3 then raise exception 'Justifiez le forfait (3 caractères minimum).'; end if;
  perform private.forfeit_match(p_match, p_forfeiting_team);
  perform private.close_disputes(p_match, btrim(p_note));
  perform private.audit('match.forfeit', 'match', p_match, v_m.tournament_id,
    jsonb_build_object('team_id', p_forfeiting_team, 'note', p_note,
      'before', jsonb_build_object('status', v_m.status), 'after', jsonb_build_object('status', 'forfeit', 'forfeiting_team', p_forfeiting_team)));
end $$;

-- ---------------------------------------------------------------------------
-- Planification : propositions possibles après un match nul ; rien avant le lancement.
-- ---------------------------------------------------------------------------
create or replace function public.propose_slot(p_match uuid, p_slot_local timestamp, p_message text default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user(); v_m public.matches; v_team uuid; v_other uuid; v_id uuid;
  v_slot timestamptz := p_slot_local at time zone 'Europe/Paris';
begin
  select * into v_m from public.matches where id = p_match for update;
  if not found then raise exception 'Match introuvable.'; end if;
  v_team := private.captain_side(v_m, v_uid);
  if v_team is null then raise exception 'Seuls les capitaines des deux équipes peuvent proposer un créneau.'; end if;
  if v_m.team_a_id is null or v_m.team_b_id is null then raise exception 'L''adversaire n''est pas encore connu.'; end if;
  perform private.require_launched(v_m.tournament_id);
  if v_m.status = 'scheduled' then raise exception 'La date est déjà confirmée : demandez un report si nécessaire.'; end if;
  if v_m.status not in ('to_schedule', 'proposal_pending', 'postponed', 'replay_needed') then raise exception 'Ce match ne peut plus être planifié.'; end if;
  perform private.check_slot(p_match, v_slot);
  if (select count(*) from public.match_scheduling_proposals where match_id = p_match and team_id = v_team and status = 'pending') >= 5 then
    raise exception 'Vous avez déjà 5 propositions en attente pour ce match.';
  end if;
  if exists (select 1 from public.match_scheduling_proposals where match_id = p_match and status = 'pending' and slot_at = v_slot) then
    raise exception 'Ce créneau est déjà proposé.';
  end if;
  insert into public.match_scheduling_proposals (match_id, team_id, proposed_by, kind, slot_at, message)
  values (p_match, v_team, v_uid, 'slot', v_slot, nullif(left(btrim(coalesce(p_message, '')), 500), ''))
  returning id into v_id;
  update public.matches set status = 'proposal_pending' where id = p_match;
  v_other := case when v_team = v_m.team_a_id then v_m.team_b_id else v_m.team_a_id end;
  perform private.notify_team(v_other, true, 'proposal', 'Nouveau créneau proposé',
    private.team_name(v_team) || ' propose le ' || private.paris(v_slot) || '.', '/matchs/' || p_match, p_match);
  perform private.audit('match.propose', 'match', p_match, v_m.tournament_id,
    jsonb_build_object('team_id', v_team, 'after', jsonb_build_object('slot', v_slot), 'comment', p_message));
  return v_id;
end $$;

create or replace function public.request_postponement(p_match uuid, p_slot_local timestamp default null, p_message text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user(); v_m public.matches; v_team uuid; v_other uuid; v_id uuid;
  v_slot timestamptz := p_slot_local at time zone 'Europe/Paris';
begin
  select * into v_m from public.matches where id = p_match for update;
  if not found then raise exception 'Match introuvable.'; end if;
  v_team := private.captain_side(v_m, v_uid);
  if v_team is null then raise exception 'Seuls les capitaines des deux équipes peuvent demander un report.'; end if;
  perform private.require_launched(v_m.tournament_id);
  if v_m.status not in ('scheduled', 'in_progress') then raise exception 'Un report ne concerne qu''un match dont la date est confirmée.'; end if;
  if char_length(btrim(coalesce(p_message, ''))) < 5 then raise exception 'Expliquez la raison du report (5 caractères minimum).'; end if;
  if v_slot is not null then perform private.check_slot(p_match, v_slot); end if;
  if exists (select 1 from public.match_scheduling_proposals where match_id = p_match and status = 'pending' and kind = 'postpone') then
    raise exception 'Une demande de report est déjà en attente.';
  end if;
  insert into public.match_scheduling_proposals (match_id, team_id, proposed_by, kind, slot_at, message)
  values (p_match, v_team, v_uid, 'postpone', v_slot, left(btrim(p_message), 500)) returning id into v_id;
  v_other := case when v_team = v_m.team_a_id then v_m.team_b_id else v_m.team_a_id end;
  perform private.notify_team(v_other, true, 'postpone', 'Demande de report',
    private.team_name(v_team) || ' demande à reporter le match' ||
    coalesce(' au ' || private.paris(v_slot), '') || '.', '/matchs/' || p_match, p_match);
  perform private.audit('match.postpone_request', 'match', p_match, v_m.tournament_id,
    jsonb_build_object('team_id', v_team, 'after', jsonb_build_object('slot', v_slot), 'reason', p_message));
  return v_id;
end $$;

create or replace function public.admin_set_match_schedule(p_match uuid, p_slot_local text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_m public.matches; v_slot timestamptz := private.paris_ts(p_slot_local);
begin
  select * into v_m from public.matches where id = p_match for update;
  if not found then raise exception 'Match introuvable.'; end if;
  if v_m.status in ('completed', 'forfeit') then raise exception 'Ce match est terminé.'; end if;
  if v_m.team_a_id is null or v_m.team_b_id is null then raise exception 'Les deux équipes ne sont pas encore connues.'; end if;
  update public.match_scheduling_proposals set status = 'superseded', responded_at = now(), responded_by = v_uid
  where match_id = p_match and status = 'pending';
  update public.matches set scheduled_at = v_slot where id = p_match;
  update public.matches set status = case when status in ('result_pending', 'disputed') then status else private.resting_status(id) end
  where id = p_match;
  perform private.notify_team(t, true, 'schedule', 'Date fixée par l''administration',
    private.match_label(p_match) || coalesce(' : ' || private.paris(v_slot), ' : date annulée, à replanifier') || '.', '/matchs/' || p_match, p_match)
  from unnest(array[v_m.team_a_id, v_m.team_b_id]) t;
  perform private.audit('match.admin_schedule', 'match', p_match, v_m.tournament_id,
    jsonb_build_object('from', v_m.scheduled_at, 'to', v_slot));
end $$;

-- ---------------------------------------------------------------------------
-- Salon de match : messages entre les deux équipes et l'administration, code du match privé.
-- ---------------------------------------------------------------------------
create table public.match_messages (
  id uuid primary key default gen_random_uuid(),
  match_id uuid not null references public.matches (id) on delete cascade,
  author_id uuid references public.profiles (id) on delete set null,
  team_id uuid references public.teams (id) on delete set null, -- null : administration
  body text not null check (char_length(body) between 1 and 2000),
  is_code boolean not null default false,
  created_at timestamptz not null default now()
);
create index match_messages_match_idx on public.match_messages (match_id, created_at);
alter table public.match_messages enable row level security;
create policy match_messages_read on public.match_messages for select to authenticated
  using (private.is_match_participant(match_id) or public.is_admin());
grant select on public.match_messages to authenticated;

create function public.post_match_message(p_match uuid, p_body text, p_is_code boolean default false) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user(); v_m public.matches; v_team uuid; v_admin boolean := public.is_admin();
  v_id uuid; v_body text := btrim(coalesce(p_body, ''));
begin
  select * into v_m from public.matches where id = p_match;
  if not found then raise exception 'Match introuvable.'; end if;
  perform private.require_open_edition(v_m.tournament_id);
  select tm.team_id into v_team from public.team_members tm
  where tm.profile_id = v_uid and tm.team_id in (v_m.team_a_id, v_m.team_b_id);
  if v_team is null and not v_admin then
    raise exception 'Seuls les joueurs des deux équipes et l''administration écrivent dans ce salon.';
  end if;
  if p_is_code then
    if private.captain_side(v_m, v_uid) is null and not v_admin then raise exception 'Seuls les capitaines partagent le code du match privé.'; end if;
    if char_length(v_body) not between 3 and 200 then raise exception 'Le code du match privé fait de 3 à 200 caractères.'; end if;
  elsif char_length(v_body) not between 1 and 2000 then
    raise exception 'Message vide ou trop long (2000 caractères maximum).';
  end if;
  insert into public.match_messages (match_id, author_id, team_id, body, is_code)
  values (p_match, v_uid, v_team, v_body, coalesce(p_is_code, false)) returning id into v_id;
  if p_is_code or v_team is null then
    -- Code ou message de l'administration : tous les joueurs des deux équipes (le code n'est jamais envoyé par e-mail).
    perform private.notify_team(t, false, 'match_message',
      case when p_is_code then 'Code du match privé partagé' else 'Message de l''administration' end,
      private.match_label(p_match) || ' : ' || case when p_is_code then 'le code est disponible dans le salon du match.' else left(v_body, 300) end,
      '/matchs/' || p_match, p_match)
    from unnest(array[v_m.team_a_id, v_m.team_b_id]) t where t is not null;
  else
    perform private.notify_team(case when v_team = v_m.team_a_id then v_m.team_b_id else v_m.team_a_id end, true, 'match_message',
      'Nouveau message', private.team_name(v_team) || ' : ' || left(v_body, 300), '/matchs/' || p_match, p_match);
  end if;
  if v_team is null then
    perform private.audit('match.admin_message', 'match', p_match, v_m.tournament_id,
      jsonb_build_object('after', jsonb_build_object('body', v_body, 'is_code', coalesce(p_is_code, false))));
  end if;
  return v_id;
end $$;

-- ---------------------------------------------------------------------------
-- Signalements des capitaines : seuls résultat, absence et demande de forfait bloquent le match ;
-- « équipe qui ne répond pas », planification, comportement et autre le laissent planifiable.
-- Aucun forfait ni résultat n'est jamais attribué automatiquement.
-- ---------------------------------------------------------------------------
create or replace function public.open_dispute(p_match uuid, p_kind public.dispute_kind, p_reason text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user(); v_m public.matches; v_team uuid; v_other uuid; v_id uuid;
begin
  select * into v_m from public.matches where id = p_match for update;
  if not found then raise exception 'Match introuvable.'; end if;
  v_team := private.captain_side(v_m, v_uid);
  if v_team is null then raise exception 'Seuls les capitaines des deux équipes peuvent saisir l''administration.'; end if;
  perform private.require_open_edition(v_m.tournament_id);
  if char_length(btrim(coalesce(p_reason, ''))) < 5 then raise exception 'Décrivez le problème (5 caractères minimum).'; end if;
  if exists (select 1 from public.match_disputes where match_id = p_match and status = 'open' and team_id = v_team) then
    raise exception 'Votre équipe a déjà un signalement en cours pour ce match.';
  end if;
  insert into public.match_disputes (match_id, team_id, opened_by, kind, reason)
  values (p_match, v_team, v_uid, p_kind, left(btrim(p_reason), 2000)) returning id into v_id;
  if p_kind in ('result', 'no_show', 'forfeit_request') and v_m.status not in ('completed', 'forfeit', 'disputed') then
    update public.matches set previous_status = status, status = 'disputed' where id = p_match;
  end if;
  v_other := case when v_team = v_m.team_a_id then v_m.team_b_id else v_m.team_a_id end;
  perform private.notify_admins('dispute',
    case p_kind when 'unresponsive' then 'Équipe qui ne répond pas' when 'forfeit_request' then 'Demande de forfait'
                when 'no_show' then 'Absence signalée' else 'Nouveau signalement' end,
    private.match_label(p_match) || ' : ' || left(btrim(p_reason), 200), '/admin/litiges', p_match);
  perform private.notify_team(v_other, true, 'dispute', 'Signalement à l''administration',
    private.team_name(v_team) || ' a saisi l''administration au sujet de votre match.', '/matchs/' || p_match, p_match);
  perform private.audit('dispute.open', 'match', p_match, v_m.tournament_id,
    jsonb_build_object('dispute_id', v_id, 'team_id', v_team, 'after', jsonb_build_object('kind', p_kind), 'reason', p_reason));
  return v_id;
end $$;

-- ---------------------------------------------------------------------------
-- Sanctions (avertissement, retrait de points, autre), toujours justifiées.
-- Le forfait et l'exclusion passent par admin_forfeit et admin_remove_registration.
-- ---------------------------------------------------------------------------
create table public.sanctions (
  id uuid primary key default gen_random_uuid(),
  tournament_id uuid not null references public.tournaments (id) on delete cascade,
  team_id uuid references public.teams (id) on delete cascade,
  profile_id uuid references public.profiles (id) on delete set null,
  match_id uuid references public.matches (id) on delete set null,
  kind text not null check (kind in ('warning', 'points', 'other')),
  points int not null default 0 check (points between 0 and 99),
  reason text not null check (char_length(reason) between 5 and 2000),
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  check (team_id is not null or profile_id is not null),
  check ((kind = 'points') = (points > 0))
);
create index sanctions_tournament_idx on public.sanctions (tournament_id, team_id);
alter table public.sanctions enable row level security;
create policy sanctions_read on public.sanctions for select to authenticated
  using (private.is_team_member(team_id) or profile_id = auth.uid() or public.is_admin());
grant select on public.sanctions to authenticated;

alter table public.standings add column penalty int not null default 0;

-- Clé de tri d'une équipe selon les critères choisis (ordre de l'édition, publié avant le début).
create function private.rank_key(p_crit text[], p_wins int, p_points int, p_diff int, p_rounds int, p_h2h int, p_tiebreak int)
returns int[] language plpgsql immutable set search_path = '' as $$
declare c text; k int[] := '{}';
begin
  foreach c in array coalesce(p_crit, '{}') loop
    k := k || case c when 'wins' then p_wins when 'points' then p_points when 'round_diff' then p_diff
                     when 'rounds_for' then p_rounds when 'h2h' then p_h2h
                     when 'tiebreak' then -coalesce(p_tiebreak, 999999) end;
  end loop;
  return k;
end $$;

-- Classement d'une poule, recalculé à partir des seules rencontres validées (une rencontre =
-- sa partie décisive ; les matchs nuls ne comptent ni comme victoire ni comme défaite).
-- Confrontation directe : victoires dans les rencontres entre équipes à égalité sur tous les
-- critères qui la précèdent (mini-classement, valable pour 2 équipes ou plus).
create or replace function private.refresh_group_standings(p_group uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_tournament uuid; v_pw int; v_pl int; v_crit text[]; v_k int;
begin
  select g.tournament_id, s.points_win, s.points_loss, s.ranking_criteria into v_tournament, v_pw, v_pl, v_crit
  from public.groups g join public.tournament_settings s on s.tournament_id = g.tournament_id
  where g.id = p_group;
  v_k := coalesce(array_position(v_crit, 'h2h'), 0);

  delete from public.standings where group_id = p_group;

  insert into public.standings (group_id, team_id, tournament_id, played, wins, losses, forfeits,
                                rounds_for, rounds_against, round_diff, points, h2h_points, penalty, rank)
  with gt as (select team_id, tiebreak from public.group_teams where group_id = p_group),
  m as (select * from public.matches where group_id = p_group and status in ('completed', 'forfeit')),
  per as (
    select gt.team_id, gt.tiebreak,
      count(m.id)::int as played,
      count(m.id) filter (where m.winner_id = gt.team_id)::int as wins,
      count(m.id) filter (where m.winner_id <> gt.team_id)::int as losses,
      count(m.id) filter (where m.is_forfeit and m.winner_id <> gt.team_id)::int as forfeits,
      coalesce(sum(case when m.team_a_id = gt.team_id then m.rounds_a else m.rounds_b end), 0)::int as rf,
      coalesce(sum(case when m.team_a_id = gt.team_id then m.rounds_b else m.rounds_a end), 0)::int as ra
    from gt left join m on gt.team_id in (m.team_a_id, m.team_b_id)
    group by gt.team_id, gt.tiebreak),
  pen as (select team_id, sum(points)::int as p from public.sanctions
          where tournament_id = v_tournament and kind = 'points' and team_id is not null group by team_id),
  pts as (select per.*, coalesce(pen.p, 0) as penalty, per.wins * v_pw + per.losses * v_pl - coalesce(pen.p, 0) as pts
          from per left join pen using (team_id)),
  pre as (select pts.*, private.rank_key(v_crit[1:v_k - 1], pts.wins, pts.pts, pts.rf - pts.ra, pts.rf, 0, pts.tiebreak) as prefix
          from pts),
  h2h as (
    select p.team_id, count(*) filter (where m.winner_id = p.team_id)::int as h
    from pre p
    join m on p.team_id in (m.team_a_id, m.team_b_id)
    join pre o on o.team_id = case when m.team_a_id = p.team_id then m.team_b_id else m.team_a_id end
              and o.prefix = p.prefix
    group by p.team_id),
  fin as (select p.*, coalesce(h.h, 0) as h2h,
                 private.rank_key(v_crit, p.wins, p.pts, p.rf - p.ra, p.rf, coalesce(h.h, 0), p.tiebreak) as k
          from pre p left join h2h h using (team_id))
  select p_group, f.team_id, v_tournament, f.played, f.wins, f.losses, f.forfeits, f.rf, f.ra, f.rf - f.ra,
         f.pts, f.h2h, f.penalty, row_number() over (order by f.k desc, lower(t.name))::int
  from fin f join public.teams t on t.id = f.team_id;
end $$;

create function public.admin_add_sanction(p_tournament uuid, p_team uuid, p_profile uuid, p_match uuid,
                                          p_kind text, p_points int, p_reason text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_id uuid; v_g uuid;
begin
  perform private.require_open_edition(p_tournament);
  if p_team is null and p_profile is null then raise exception 'Choisissez l''équipe ou le joueur sanctionné.'; end if;
  if p_team is not null and not exists (select 1 from public.teams where id = p_team and tournament_id = p_tournament) then
    raise exception 'Cette équipe ne participe pas à cette édition.';
  end if;
  if char_length(btrim(coalesce(p_reason, ''))) < 5 then raise exception 'Justifiez la sanction (5 caractères minimum).'; end if;
  begin
    insert into public.sanctions (tournament_id, team_id, profile_id, match_id, kind, points, reason, created_by)
    values (p_tournament, p_team, p_profile, p_match, p_kind, coalesce(p_points, 0), left(btrim(p_reason), 2000), v_uid)
    returning id into v_id;
  exception when check_violation then
    raise exception 'Sanction invalide : un retrait de points demande 1 à 99 points, les autres sanctions aucun.';
  end;
  for v_g in select group_id from public.group_teams where team_id = p_team loop
    perform private.refresh_group_standings(v_g);
  end loop;
  if p_team is not null then
    perform private.notify_team(p_team, false, 'sanction', 'Sanction de l''administration',
      case p_kind when 'warning' then 'Avertissement' when 'points' then 'Retrait de ' || p_points || ' point(s)' else 'Sanction' end
      || ' : ' || btrim(p_reason), '/espace/equipe', p_match);
  end if;
  if p_profile is not null then
    perform private.notify(p_profile, 'sanction', 'Sanction de l''administration', btrim(p_reason), '/espace', p_match, p_team);
  end if;
  perform private.audit('sanction.create', 'sanction', v_id, p_tournament, jsonb_build_object('team_id', p_team, 'profile_id', p_profile,
    'match_id', p_match, 'after', jsonb_build_object('kind', p_kind, 'points', p_points), 'reason', p_reason));
  return v_id;
end $$;

-- ---------------------------------------------------------------------------
-- Règlement : publié avant le début, verrouillé ensuite. Une modification exceptionnelle
-- après le lancement exige une justification, journalisée et annoncée à tous.
-- ---------------------------------------------------------------------------
alter table public.rules add column change_note text check (change_note is null or char_length(change_note) <= 1000);

create or replace function public.admin_save_rules(p_tournament uuid, p_sections jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_id uuid; v_sec jsonb;
begin
  perform private.require_open_edition(p_tournament);
  if jsonb_typeof(p_sections) <> 'array' or jsonb_array_length(p_sections) = 0 then raise exception 'Le règlement est vide.'; end if;
  for v_sec in select value from jsonb_array_elements(p_sections) loop
    if char_length(btrim(coalesce(v_sec ->> 'title', ''))) not between 1 and 120 then raise exception 'Chaque section doit avoir un titre (120 caractères maximum).'; end if;
    if char_length(coalesce(v_sec ->> 'body', '')) > 20000 then raise exception 'Une section dépasse 20 000 caractères.'; end if;
  end loop;
  select id into v_id from public.rules where tournament_id = p_tournament and status = 'draft';
  if v_id is null then
    insert into public.rules (tournament_id, sections, created_by, updated_by) values (p_tournament, p_sections, v_uid, v_uid) returning id into v_id;
  else
    update public.rules set sections = p_sections, updated_by = v_uid where id = v_id;
  end if;
  perform private.audit('rules.save', 'rules', v_id, p_tournament);
  return v_id;
end $$;

drop function public.admin_publish_rules(uuid);
create function public.admin_publish_rules(p_tournament uuid, p_justification text default null) returns int
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_id uuid; v_version int; v_started boolean; v_note text := nullif(btrim(coalesce(p_justification, '')), '');
begin
  perform private.require_open_edition(p_tournament);
  v_started := (select status in ('in_progress', 'finished') from public.tournaments where id = p_tournament);
  if v_started and char_length(coalesce(v_note, '')) < 10 then
    raise exception 'L''édition a commencé : le règlement est verrouillé. Une modification exceptionnelle doit être justifiée (10 caractères minimum) ; la justification est annoncée à tous.';
  end if;
  select id into v_id from public.rules where tournament_id = p_tournament and status = 'draft' for update;
  if v_id is null then raise exception 'Aucun brouillon à publier : enregistrez d''abord vos modifications.'; end if;
  select coalesce(max(version), 0) + 1 into v_version from public.rules where tournament_id = p_tournament and status = 'published';
  update public.rules set status = 'published', version = v_version, published_at = now(), updated_by = v_uid,
    change_note = left(v_note, 1000) where id = v_id;
  perform private.announce(p_tournament,
    case when v_started then 'Modification exceptionnelle du règlement' else 'Règlement mis à jour' end,
    'La version ' || v_version || ' du règlement est en ligne.' || coalesce(' Motif : ' || v_note, ''), '/reglement');
  perform private.audit(case when v_started then 'rules.exceptional_change' else 'rules.publish' end, 'rules', v_id, p_tournament,
    jsonb_build_object('after', jsonb_build_object('version', v_version), 'justification', v_note));
  return v_version;
end $$;

-- Modèle de règlement des nouvelles éditions (à adapter puis publier).
create or replace function private.default_rules() returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_array(
    jsonb_build_object('key', 'general', 'title', 'Règles générales', 'body',
      'Le tournoi est organisé par les représentants du personnel. Il est ouvert aux salariés des agences participantes.' || chr(10) || chr(10) ||
      'Fair-play et respect sont exigés en toutes circonstances, en jeu comme sur la plateforme.'),
    jsonb_build_object('key', 'participation', 'title', 'Conditions de participation', 'body',
      '- Être salarié d''une agence participante.' || chr(10) || '- Créer un compte personnel avec son identité réelle, son pseudonyme Steam, son SteamID64 et le lien de son profil Steam.' || chr(10) || '- Disposer d''un compte Steam et de Counter-Strike 2.'),
    jsonb_build_object('key', 'teams', 'title', 'Règles d''équipe', 'body',
      '- Nombre de titulaires et de remplaçants : voir les paramètres de l''édition ci-dessus.' || chr(10) || '- Un joueur ne peut appartenir qu''à une seule équipe par édition.' || chr(10) || '- Le capitaine représente l''équipe auprès de l''organisation. Après la date limite des effectifs, tout changement passe par une demande validée par l''administration.'),
    jsonb_build_object('key', 'matches', 'title', 'Règles de match', 'body',
      '- Les parties se jouent en match privé Valve dans Counter-Strike 2 : un capitaine crée la partie dans le jeu et partage son code dans le salon du match.' || chr(10) || '- Le site organise les rencontres et enregistre les résultats ; il ne crée aucune partie CS2.' || chr(10) || '- Match nul : la rencontre reste ouverte, une partie de départage est planifiée et jouée jusqu''à un vainqueur. Seule la partie décisive compte ; les scores ne s''additionnent pas.'),
    jsonb_build_object('key', 'scheduling', 'title', 'Règles de planification', 'body',
      'Les capitaines conviennent librement de la date et de l''heure de chaque partie sur la plateforme, avant la date limite de la phase. Un report doit être accepté par l''adversaire ou validé par l''administration.'),
    jsonb_build_object('key', 'results', 'title', 'Résultats et contestations', 'body',
      'Un capitaine saisit le score final et la carte jouée ; le capitaine adverse confirme ou conteste. Le résultat n''est officiel qu''après ces deux étapes. En cas de contestation, l''administration examine le dossier (captures, messages, historique) et rend une décision motivée.'),
    jsonb_build_object('key', 'forfeits', 'title', 'Absences et forfaits', 'body',
      'Une absence, une équipe qui ne répond pas ou une demande de forfait se signalent sur la page du match. Aucun forfait n''est automatique : l''administration examine chaque demande et décide.'),
    jsonb_build_object('key', 'sanctions', 'title', 'Sanctions', 'body',
      'Tout comportement antisportif, triche ou propos déplacé peut entraîner un avertissement, un retrait de points, la perte d''un match ou l''exclusion du tournoi. Chaque sanction est motivée.'),
    jsonb_build_object('key', 'technical', 'title', 'Règles techniques CS2', 'body',
      '- Cartes : pool de l''édition (voir ci-dessus).' || chr(10) || '- Logiciels de triche, scripts et exploitations de bugs interdits.')
  );
$$;

-- ---------------------------------------------------------------------------
-- Droits : fonctions RPC réservées aux connectés ; schéma private fermé.
-- ---------------------------------------------------------------------------
revoke execute on all functions in schema public from public, anon;
grant execute on all functions in schema public to authenticated;
grant execute on function public.is_admin() to anon;
revoke execute on function public.send_auth_email(jsonb) from authenticated;
revoke execute on all functions in schema private from public, anon, authenticated;
grant execute on function
  private.team_of(uuid), private.is_team_member(uuid), private.shares_team_with(uuid),
  private.is_match_participant(uuid), private.is_match_captain(uuid), private.try_uuid(text)
  to anon, authenticated;
