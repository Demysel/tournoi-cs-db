-- =============================================================================
-- Moteur interne (schéma private, jamais appelable depuis l'API) :
-- contrôles d'accès, journal, notifications, séries, classement, arbre.
-- =============================================================================

-- --------------------------------------------------------------------------
-- Contrôles d'accès
-- --------------------------------------------------------------------------
create or replace function private.require_user() returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'Vous devez être connecté.'; end if;
  if not exists (select 1 from public.profiles where id = v_uid and is_active) then
    raise exception 'Votre compte est désactivé : contactez l''organisation.';
  end if;
  return v_uid;
end $$;

create or replace function private.require_admin() returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := private.require_user();
begin
  if not public.is_admin() then raise exception 'Action réservée à l''administration.'; end if;
  return v_uid;
end $$;

create or replace function private.require_captain(p_team uuid) returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := private.require_user();
begin
  if not exists (select 1 from public.teams where id = p_team and captain_id = v_uid) then
    raise exception 'Action réservée au capitaine de l''équipe.';
  end if;
  return v_uid;
end $$;

-- Équipe du match dont l'utilisateur est capitaine (null sinon).
create or replace function private.captain_side(p_match public.matches, p_uid uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select t.id from public.teams t
  where t.id in (p_match.team_a_id, p_match.team_b_id) and t.captain_id = p_uid
  limit 1;
$$;

-- --------------------------------------------------------------------------
-- Journal d'audit et notifications
-- --------------------------------------------------------------------------
create or replace function private.audit(p_action text, p_entity_type text, p_entity_id uuid,
                              p_tournament uuid default null, p_details jsonb default '{}'::jsonb)
returns void language sql security definer set search_path = '' as $$
  insert into public.audit_logs (actor_id, action, entity_type, entity_id, tournament_id, details)
  values ((select id from public.profiles where id = auth.uid()), p_action, p_entity_type, p_entity_id, p_tournament,
          coalesce(p_details, '{}'::jsonb));
$$;

create or replace function private.notify(p_user uuid, p_kind text, p_title text, p_body text, p_link text,
                               p_match uuid default null, p_team uuid default null)
returns void language sql security definer set search_path = '' as $$
  insert into public.notifications (user_id, kind, title, body, link, match_id, team_id, created_by)
  select p_user, p_kind, left(p_title, 140), left(coalesce(p_body, ''), 2000), p_link, p_match, p_team,
         (select id from public.profiles where id = auth.uid())
  where p_user is not null;
$$;

-- INSERT … SELECT (et non SELECT f() FROM …) : une fonction SQL ne lirait que la première ligne.
create or replace function private.notify_team(p_team uuid, p_captain_only boolean, p_kind text, p_title text,
                                    p_body text, p_link text, p_match uuid default null)
returns void language sql security definer set search_path = '' as $$
  insert into public.notifications (user_id, kind, title, body, link, match_id, team_id, created_by)
  select u.id, p_kind, left(p_title, 140), left(coalesce(p_body, ''), 2000), p_link, p_match, p_team,
         (select id from public.profiles where id = auth.uid())
  from (
    select t.captain_id as id from public.teams t where t.id = p_team and p_captain_only
    union
    select tm.profile_id from public.team_members tm where tm.team_id = p_team and not p_captain_only
  ) u
  where u.id is not null;
$$;

create or replace function private.notify_admins(p_kind text, p_title text, p_body text, p_link text, p_match uuid default null)
returns void language sql security definer set search_path = '' as $$
  insert into public.notifications (user_id, kind, title, body, link, match_id, created_by)
  select p.id, p_kind, left(p_title, 140), left(coalesce(p_body, ''), 2000), p_link, p_match,
         (select id from public.profiles where id = auth.uid())
  from public.profiles p where p.role = 'admin' and p.is_active;
$$;

-- --------------------------------------------------------------------------
-- Outils
-- --------------------------------------------------------------------------
create or replace function private.paris(p timestamptz) returns text
language sql stable set search_path = '' as $$
  select to_char(p at time zone 'Europe/Paris', 'DD/MM/YYYY à HH24:MI');
$$;

create or replace function private.new_invite_code() returns text
language plpgsql volatile set search_path = '' as $$
declare v text;
begin
  loop
    v := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10));
    exit when not exists (select 1 from public.team_invite_codes where code = v);
  end loop;
  return v;
end $$;

create or replace function private.team_name(p_team uuid) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce((select name from public.teams where id = p_team), 'À déterminer');
$$;

create or replace function private.match_label(p_match uuid) returns text
language sql stable security definer set search_path = '' as $$
  select private.team_name(team_a_id) || ' vs ' || private.team_name(team_b_id)
  from public.matches where id = p_match;
$$;

-- Tournoi « en cours » : le plus récent non terminé, à défaut le plus récent.
create or replace function private.current_tournament() returns uuid
language sql stable security definer set search_path = '' as $$
  select id from public.tournaments
  order by (status = 'finished'), created_at desc limit 1;
$$;

-- Composition figée : équipe inscrite (en attente ou validée) dans un tournoi
-- dont les inscriptions sont closes et qui n'est pas terminé.
create or replace function private.team_locked(p_team uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.tournament_registrations r
    join public.tournaments t on t.id = r.tournament_id
    where r.team_id = p_team and r.status in ('pending', 'approved')
      and t.status in ('registration_closed', 'preparation', 'in_progress')
  );
$$;

create or replace function private.max_substitutes(p_team uuid) returns int
language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select s.max_substitutes from public.tournament_registrations r
       join public.tournaments t on t.id = r.tournament_id
       join public.tournament_settings s on s.tournament_id = t.id
      where r.team_id = p_team and r.status in ('pending', 'approved') and t.status <> 'finished'
      order by t.created_at desc limit 1),
    (select s.max_substitutes from public.tournament_settings s where s.tournament_id = private.current_tournament()),
    2);
$$;

-- Ajoute un joueur à une équipe (titulaire tant qu'il y a moins de 5 titulaires).
create or replace function private.add_member(p_team uuid, p_profile uuid, p_role public.member_role default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_starters int; v_subs int; v_role public.member_role;
begin
  if exists (select 1 from public.team_members where profile_id = p_profile) then
    raise exception 'Ce joueur appartient déjà à une équipe.';
  end if;
  if not exists (select 1 from public.profiles where id = p_profile and is_active) then
    raise exception 'Ce compte est introuvable ou désactivé.';
  end if;
  select count(*) filter (where role = 'starter'), count(*) filter (where role = 'substitute')
    into v_starters, v_subs from public.team_members where team_id = p_team;
  v_role := coalesce(p_role, case when v_starters < 5 then 'starter'::public.member_role else 'substitute'::public.member_role end);
  if v_role = 'starter' and v_starters >= 5 then
    raise exception 'L''équipe a déjà 5 titulaires.';
  end if;
  if v_role = 'substitute' and v_subs >= private.max_substitutes(p_team) then
    raise exception 'L''équipe est complète (5 titulaires et % remplaçant(s) au maximum).', private.max_substitutes(p_team);
  end if;
  insert into public.team_members (team_id, profile_id, role) values (p_team, p_profile, v_role);
  update public.teams set captain_id = p_profile where id = p_team and captain_id is null;
  update public.team_invitations set status = 'cancelled', responded_at = now()
    where profile_id = p_profile and status = 'pending' and team_id <> p_team;
end $$;

-- Retire un joueur ; dissout l'équipe s'il était seul (ou la garde comme archive si elle a déjà joué).
create or replace function private.remove_member(p_team uuid, p_profile uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_left int;
begin
  delete from public.team_members where team_id = p_team and profile_id = p_profile;
  select count(*) into v_left from public.team_members where team_id = p_team;
  if v_left = 0 then
    if exists (select 1 from public.matches where p_team in (team_a_id, team_b_id))
       or exists (select 1 from public.group_teams where team_id = p_team) then
      update public.teams set captain_id = null where id = p_team;
    else
      delete from public.teams where id = p_team;
    end if;
  elsif exists (select 1 from public.teams where id = p_team and captain_id = p_profile) then
    update public.teams set captain_id = null where id = p_team;
  end if;
end $$;

-- --------------------------------------------------------------------------
-- Séries : validation des scores carte par carte
-- maps = [{"map": "Mirage", "a": 13, "b": 9}, ...] (a = équipe A du match)
-- BO1 : score affiché = manches ; BO3/BO5 : score affiché = cartes gagnées.
-- --------------------------------------------------------------------------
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
    if v_a = v_b then
      raise exception 'Égalité impossible sur la carte % : les prolongations doivent désigner un vainqueur.', v_n;
    end if;
    if v_a > v_b then v_wa := v_wa + 1; else v_wb := v_wb + 1; end if;
    rounds_a := rounds_a + v_a; rounds_b := rounds_b + v_b;
    maps := maps || jsonb_build_array(jsonb_build_object(
      'map', nullif(left(btrim(coalesce(v_m ->> 'map', '')), 30), ''), 'a', v_a, 'b', v_b));
  end loop;
  if v_wa <> v_need and v_wb <> v_need then
    raise exception 'Série incomplète : il faut % carte(s) gagnée(s) pour remporter un %.', v_need, upper(p_format::text);
  end if;
  winner_side := case when v_wa = v_need then 'a' else 'b' end;
  if p_format = 'bo1' then score_a := rounds_a; score_b := rounds_b;
  else score_a := v_wa; score_b := v_wb; end if;
end $$;

-- Cartes d'un forfait : le vainqueur gagne chaque carte nécessaire sur le score de forfait.
create or replace function private.forfeit_maps(p_match uuid, p_loser uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_agg(jsonb_build_object(
           'map', 'Forfait',
           'a', case when m.team_a_id = p_loser then 0 else s.forfeit_score end,
           'b', case when m.team_b_id = p_loser then 0 else s.forfeit_score end))
  from public.matches m
  join public.tournament_settings s on s.tournament_id = m.tournament_id
  cross join generate_series(1, case m.format when 'bo1' then 1 when 'bo3' then 2 else 3 end)
  where m.id = p_match;
$$;

-- Date limite d'un match : celle du tour, sinon celle de la phase.
create or replace function private.match_deadline(p_match uuid) returns timestamptz
language sql stable security definer set search_path = '' as $$
  select coalesce(r.deadline, case m.phase when 'groups' then s.group_deadline else s.playoff_deadline end)
  from public.matches m
  join public.tournament_rounds r on r.id = m.round_id
  join public.tournament_settings s on s.tournament_id = m.tournament_id
  where m.id = p_match;
$$;

-- --------------------------------------------------------------------------
-- Classement d'une poule, recalculé intégralement à partir des matchs validés.
-- Départage : points, confrontations directes (mini-classement entre équipes à
-- égalité de points), différence de manches, manches gagnées, départage manuel.
-- --------------------------------------------------------------------------
create or replace function private.refresh_group_standings(p_group uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_tournament uuid; v_pw int; v_pl int;
begin
  select g.tournament_id, s.points_win, s.points_loss into v_tournament, v_pw, v_pl
  from public.groups g join public.tournament_settings s on s.tournament_id = g.tournament_id
  where g.id = p_group;

  delete from public.standings where group_id = p_group;

  insert into public.standings (group_id, team_id, tournament_id, played, wins, losses, forfeits,
                                rounds_for, rounds_against, round_diff, points, h2h_points, rank)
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
  pts as (select per.*, per.wins * v_pw + per.losses * v_pl as pts from per),
  h2h as (
    select p.team_id, sum(case when m.winner_id = p.team_id then v_pw else v_pl end)::int as h
    from pts p
    join m on p.team_id in (m.team_a_id, m.team_b_id)
    join pts o on o.team_id = case when m.team_a_id = p.team_id then m.team_b_id else m.team_a_id end
              and o.pts = p.pts
    group by p.team_id)
  select p_group, p.team_id, v_tournament, p.played, p.wins, p.losses, p.forfeits, p.rf, p.ra, p.rf - p.ra,
         p.pts, coalesce(h.h, 0),
         row_number() over (order by p.pts desc, coalesce(h.h, 0) desc, (p.rf - p.ra) desc, p.rf desc,
                                     p.tiebreak asc nulls last, lower(t.name))::int
  from pts p
  left join h2h h on h.team_id = p.team_id
  join public.teams t on t.id = p.team_id;
end $$;

-- --------------------------------------------------------------------------
-- Poules : matchs aller simple (méthode du cercle)
-- --------------------------------------------------------------------------
create or replace function private.ensure_round(p_tournament uuid, p_phase public.tournament_phase, p_number int,
                                     p_name text, p_format public.match_format)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  insert into public.tournament_rounds (tournament_id, phase, number, name, format)
  values (p_tournament, p_phase, p_number, p_name, p_format)
  on conflict (tournament_id, phase, number) do nothing;
  select id into v_id from public.tournament_rounds
  where tournament_id = p_tournament and phase = p_phase and number = p_number;
  return v_id;
end $$;

create or replace function private.create_group_matches(p_group uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_tournament uuid; v_format public.match_format; v_teams uuid[]; v_n int; v_round uuid; v_a uuid; v_b uuid;
begin
  select g.tournament_id, s.group_format into v_tournament, v_format
  from public.groups g join public.tournament_settings s on s.tournament_id = g.tournament_id where g.id = p_group;
  select array_agg(team_id order by random()) into v_teams from public.group_teams where group_id = p_group;
  v_n := coalesce(array_length(v_teams, 1), 0);
  if v_n < 2 then raise exception 'Une poule doit contenir au moins 2 équipes.'; end if;
  if v_n % 2 = 1 then v_teams := array_append(v_teams, null); v_n := v_n + 1; end if;

  for r in 1 .. v_n - 1 loop
    v_round := private.ensure_round(v_tournament, 'groups', r, 'Journée ' || r, v_format);
    for i in 1 .. v_n / 2 loop
      v_a := v_teams[i]; v_b := v_teams[v_n + 1 - i];
      if v_a is not null and v_b is not null then
        insert into public.matches (tournament_id, phase, round_id, group_id, team_a_id, team_b_id, format)
        values (v_tournament, 'groups', v_round, p_group,
                case when r % 2 = 0 then v_b else v_a end, case when r % 2 = 0 then v_a else v_b end, v_format);
      end if;
    end loop;
    v_teams := array[v_teams[1]] || v_teams[v_n:v_n] || v_teams[2:v_n - 1];
  end loop;
  perform private.refresh_group_standings(p_group);
end $$;

-- --------------------------------------------------------------------------
-- Arbre éliminatoire
-- --------------------------------------------------------------------------
create or replace function private.round_name(p_teams int) returns text
language sql immutable set search_path = '' as $$
  select case p_teams
    when 2 then 'Finale' when 4 then 'Demi-finales' when 8 then 'Quarts de finale'
    when 16 then 'Huitièmes de finale' when 32 then 'Seizièmes de finale'
    else 'Tour à ' || p_teams || ' équipes' end;
$$;

-- Ordre classique des têtes de série : 1-8, 4-5, 2-7, 3-6 pour un tableau de 8.
create or replace function private.seed_order(p_size int) returns int[]
language plpgsql immutable set search_path = '' as $$
declare v int[] := array[1]; v_next int[]; s int;
begin
  while array_length(v, 1) < p_size loop
    v_next := array[]::int[];
    foreach s in array v loop
      v_next := v_next || s || (2 * array_length(v, 1) + 1 - s);
    end loop;
    v := v_next;
  end loop;
  return v;
end $$;

-- Place une équipe dans un emplacement de l'arbre (vainqueur ou perdant d'un match précédent).
create or replace function private.place_in_slot(p_slot uuid, p_side char, p_team uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_m public.matches; v_current uuid;
begin
  select m.* into v_m from public.matches m join public.bracket_slots s on s.match_id = m.id
  where s.id = p_slot for update of m;
  v_current := case p_side when 'a' then v_m.team_a_id else v_m.team_b_id end;
  if v_current is not distinct from p_team then return; end if;
  if v_m.status in ('completed', 'forfeit', 'result_pending', 'disputed')
     or exists (select 1 from public.match_results where match_id = v_m.id and status in ('pending', 'confirmed')) then
    raise exception 'Le match suivant (%) a déjà commencé : corrigez d''abord son résultat.', private.match_label(v_m.id);
  end if;
  update public.matches set
    team_a_id = case when p_side = 'a' then p_team else team_a_id end,
    team_b_id = case when p_side = 'b' then p_team else team_b_id end,
    status = 'to_schedule', previous_status = null, scheduled_at = null
  where id = v_m.id;
  update public.match_scheduling_proposals set status = 'superseded', responded_at = now()
  where match_id = v_m.id and status = 'pending';
  select * into v_m from public.matches where id = v_m.id;
  if v_m.team_a_id is not null and v_m.team_b_id is not null then
    perform private.notify_team(t, true, 'match_ready', 'Prochain match débloqué',
      private.match_label(v_m.id) || ' : proposez vos créneaux.', '/matchs/' || v_m.id, v_m.id)
    from unnest(array[v_m.team_a_id, v_m.team_b_id]) t;
  end if;
end $$;

create or replace function private.maybe_finish_tournament(p_tournament uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_final public.matches; v_third public.matches;
begin
  select m.* into v_final from public.matches m join public.bracket_slots s on s.match_id = m.id
  where s.tournament_id = p_tournament and s.next_slot_id is null and not s.is_third_place;
  if v_final.id is null or v_final.status not in ('completed', 'forfeit') then return; end if;
  select m.* into v_third from public.matches m join public.bracket_slots s on s.match_id = m.id
  where s.tournament_id = p_tournament and s.is_third_place;
  update public.tournaments set champion_team_id = v_final.winner_id where id = p_tournament;
  if v_third.id is null or v_third.status in ('completed', 'forfeit') then
    update public.tournaments set status = 'finished' where id = p_tournament and status <> 'finished';
    perform private.notify(p.id, 'tournament_finished', 'Le tournoi est terminé',
      private.team_name(v_final.winner_id) || ' remporte le tournoi. Bravo à toutes les équipes !', '/palmares')
    from public.profiles p where p.is_active;
  end if;
end $$;

create or replace function private.advance_bracket(p_match uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_slot public.bracket_slots; v_m public.matches; v_loser uuid;
begin
  select * into v_slot from public.bracket_slots where match_id = p_match;
  if not found then return; end if;
  select * into v_m from public.matches where id = p_match;
  v_loser := case when v_m.winner_id = v_m.team_a_id then v_m.team_b_id else v_m.team_a_id end;
  if v_slot.next_slot_id is not null then
    perform private.place_in_slot(v_slot.next_slot_id, v_slot.next_side, v_m.winner_id);
  end if;
  if v_slot.loser_slot_id is not null and v_loser is not null then
    perform private.place_in_slot(v_slot.loser_slot_id, v_slot.loser_side, v_loser);
  end if;
  perform private.maybe_finish_tournament(v_m.tournament_id);
end $$;

-- --------------------------------------------------------------------------
-- Validation définitive d'un match (résultat confirmé, saisi par l'admin ou forfait)
-- --------------------------------------------------------------------------
create or replace function private.finalize_match(p_match uuid, p_maps jsonb, p_forfeit boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare v_m public.matches; v_s record; v_winner uuid;
begin
  select * into v_m from public.matches where id = p_match for update;
  if v_m.team_a_id is null or v_m.team_b_id is null then
    raise exception 'Les deux équipes de ce match ne sont pas encore connues.';
  end if;
  select * into v_s from private.series(v_m.format, p_maps);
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

create or replace function private.forfeit_match(p_match uuid, p_loser uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.matches where id = p_match and p_loser in (team_a_id, team_b_id)) then
    raise exception 'Cette équipe ne joue pas ce match.';
  end if;
  perform private.finalize_match(p_match, private.forfeit_maps(p_match, p_loser), true);
end $$;

-- Statut d'un match après la clôture d'un litige ou le retrait d'une proposition.
create or replace function private.resting_status(p_match uuid) returns public.match_status
language sql stable security definer set search_path = '' as $$
  select case
    when exists (select 1 from public.match_results r where r.match_id = m.id and r.status = 'pending') then 'result_pending'
    when m.scheduled_at is not null then 'scheduled'
    when exists (select 1 from public.match_scheduling_proposals p where p.match_id = m.id and p.status = 'pending' and p.kind = 'slot') then 'proposal_pending'
    else 'to_schedule' end::public.match_status
  from public.matches m where m.id = p_match;
$$;

-- --------------------------------------------------------------------------
-- Modèle de règlement (brouillon créé avec chaque tournoi, à adapter puis publier)
-- --------------------------------------------------------------------------
create or replace function private.default_rules() returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_array(
    jsonb_build_object('key', 'general', 'title', 'Règles générales', 'body',
      'Le tournoi est organisé par les représentants du personnel. Il est ouvert aux salariés des agences participantes.' || chr(10) || chr(10) ||
      'Fair-play et respect sont exigés en toutes circonstances, en jeu comme sur la plateforme.'),
    jsonb_build_object('key', 'participation', 'title', 'Conditions de participation', 'body',
      '- Être salarié d''une agence participante.' || chr(10) || '- Créer un compte personnel avec son identité réelle et son pseudonyme Steam.' || chr(10) || '- Disposer d''un compte Steam et de Counter-Strike 2.'),
    jsonb_build_object('key', 'teams', 'title', 'Règles d''équipe', 'body',
      '- 5 titulaires et jusqu''à 2 remplaçants.' || chr(10) || '- Un joueur ne peut appartenir qu''à une seule équipe.' || chr(10) || '- Le capitaine représente l''équipe auprès de l''organisation.'),
    jsonb_build_object('key', 'matches', 'title', 'Règles de match', 'body',
      '- Format 5 contre 5.' || chr(10) || '- Phase de poules en BO1, phase finale en BO3 (sauf mention contraire).' || chr(10) || '- En cas d''égalité, prolongations jusqu''à désignation d''un vainqueur.'),
    jsonb_build_object('key', 'scheduling', 'title', 'Règles de planification', 'body',
      'Les capitaines conviennent librement de la date et de l''heure de chaque match sur la plateforme, avant la date limite de la phase. Un report doit être accepté par l''adversaire ou validé par l''administration.'),
    jsonb_build_object('key', 'forfeits', 'title', 'Règles de forfait', 'body',
      'Une équipe absente 15 minutes après l''horaire confirmé peut être déclarée forfait par l''administration. Un forfait compte comme une défaite 13–0 sur chaque carte nécessaire.'),
    jsonb_build_object('key', 'disputes', 'title', 'Contestations', 'body',
      'Le résultat est déclaré par un capitaine et confirmé par le capitaine adverse. En cas de désaccord, le match passe en litige et l''administration tranche après examen des preuves (captures d''écran).'),
    jsonb_build_object('key', 'sanctions', 'title', 'Sanctions', 'body',
      'Tout comportement antisportif, triche ou propos déplacé peut entraîner un avertissement, la perte d''un match ou l''exclusion du tournoi.'),
    jsonb_build_object('key', 'technical', 'title', 'Règles techniques CS2', 'body',
      '- Serveurs et cartes convenus entre capitaines (pool de cartes du mode compétitif actif).' || chr(10) || '- MR12, prolongations MR3.' || chr(10) || '- Logiciels de triche, scripts et exploitations de bugs interdits.')
  );
$$;

revoke execute on all functions in schema private from public, anon, authenticated;
grant execute on function
  private.team_of(uuid), private.is_team_member(uuid), private.shares_team_with(uuid),
  private.is_match_participant(uuid), private.is_match_captain(uuid), private.try_uuid(text)
  to anon, authenticated;
