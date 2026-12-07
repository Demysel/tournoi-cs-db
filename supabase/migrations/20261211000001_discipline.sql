-- =============================================================================
-- Addendum 2, §4 : discipline et sanctions.
-- Décisions : avertissement, sanction sportive (retrait de points ou autre), forfait décidé par
-- l'administration, disqualification, suspension, exclusion du tournoi. Toujours prises par
-- l'administration (rien d'automatique), motivées, inscrites au journal, notifiées, avec l'historique
-- de leurs modifications et de leur recours. Choix de l'utilisateur :
-- - effet immédiat : forfait = match choisi perdu par forfait ; disqualification = équipe retirée de
--   l'édition, matchs restants perdus par forfait, résultats joués conservés ; exclusion = joueur retiré
--   de son équipe, qui ne peut plus rejoindre d'équipe dans l'édition ;
-- - suspension d'un joueur : date de fin facultative (sans date : jusqu'à levée), valable pour toutes les
--   éditions tant qu'elle court ; le joueur ne peut ni rejoindre ni changer d'équipe, ni agir comme
--   capitaine (il peut encore transférer le capitanat) ;
-- - recours : un par décision, dans les 7 jours, par le joueur visé ou le capitaine de l'équipe visée,
--   non suspensif, réponse motivée (maintenue, modifiée, annulée) ;
-- - « suspendu » visible dans l'effectif, y compris en public ; le détail des décisions reste privé.
-- Annuler un forfait, une disqualification ou une exclusion ne rejoue pas les matchs ni ne réinscrit
-- personne : l'administration corrige avec les outils existants (décision de résultat, inscription, effectif).
-- =============================================================================

alter table public.sanctions drop constraint sanctions_kind_check;
alter table public.sanctions add constraint sanctions_kind_check
  check (kind in ('warning', 'points', 'other', 'forfeit', 'disqualification', 'suspension', 'exclusion'));
-- La cible est contrôlée à la création ; la suppression d'un compte laisse la décision, sans nom.
alter table public.sanctions drop constraint sanctions_check;
alter table public.sanctions
  add column status text not null default 'active' check (status in ('active', 'lifted', 'annulled')),
  add column ends_at timestamptz,
  add column updated_at timestamptz not null default now(),
  add constraint sanctions_ends_check check (ends_at is null or kind = 'suspension');
create index sanctions_profile_idx on public.sanctions (profile_id) where profile_id is not null;

-- Historique d'une décision (création, modifications, recours, réponse), lisible par qui voit la décision.
create table public.sanction_events (
  id bigint generated always as identity primary key,
  sanction_id uuid not null references public.sanctions (id) on delete cascade,
  kind text not null check (kind in ('create', 'update', 'appeal', 'answer')),
  actor uuid references public.profiles (id) on delete set null,
  before jsonb,
  after jsonb,
  note text check (note is null or char_length(note) <= 2000),
  created_at timestamptz not null default now()
);
create index sanction_events_idx on public.sanction_events (sanction_id, id);
alter table public.sanction_events enable row level security;
create policy sanction_events_read on public.sanction_events for select to authenticated
  using (exists (select 1 from public.sanctions s where s.id = sanction_id));
grant select on public.sanction_events to authenticated;

insert into public.sanction_events (sanction_id, kind, actor, after, note, created_at)
select id, 'create', created_by, jsonb_build_object('status', status, 'points', points, 'ends_at', ends_at), reason, created_at
from public.sanctions;

-- Recours : un seul par décision.
create table public.sanction_appeals (
  id uuid primary key default gen_random_uuid(),
  sanction_id uuid not null unique references public.sanctions (id) on delete cascade,
  filed_by uuid references public.profiles (id) on delete set null,
  body text not null check (char_length(body) between 10 and 2000),
  created_at timestamptz not null default now(),
  outcome text check (outcome in ('upheld', 'modified', 'annulled')),
  answer text check (answer is null or char_length(answer) between 10 and 2000),
  answered_by uuid references public.profiles (id) on delete set null,
  answered_at timestamptz,
  check ((outcome is null) = (answered_at is null))
);
alter table public.sanction_appeals enable row level security;
create policy sanction_appeals_read on public.sanction_appeals for select to authenticated
  using (exists (select 1 from public.sanctions s where s.id = sanction_id));
grant select on public.sanction_appeals to authenticated;

-- ---------------------------------------------------------------------------
-- Outils
-- ---------------------------------------------------------------------------
create function private.sanction_label(p_s public.sanctions) returns text
language sql stable security definer set search_path = '' as $$
  select case p_s.kind
    when 'warning' then 'Avertissement'
    when 'points' then 'Sanction sportive : retrait de ' || p_s.points || ' point' || case when p_s.points > 1 then 's' else '' end
    when 'other' then 'Sanction sportive'
    when 'forfeit' then 'Forfait décidé par l''administration'
    when 'disqualification' then 'Disqualification'
    when 'suspension' then 'Suspension ' || case when p_s.ends_at is null then 'jusqu''à nouvel ordre' else 'jusqu''au ' || private.paris(p_s.ends_at) end
    when 'exclusion' then 'Exclusion du tournoi' end;
$$;

create function private.sanction_state(p_s public.sanctions) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_object('status', p_s.status, 'points', p_s.points, 'ends_at', p_s.ends_at);
$$;

create function private.sanction_event(p_sanction uuid, p_kind text, p_before jsonb, p_after jsonb, p_note text) returns void
language sql security definer set search_path = '' as $$
  insert into public.sanction_events (sanction_id, kind, actor, before, after, note)
  values (p_sanction, p_kind, (select id from public.profiles where id = auth.uid()), p_before, p_after, left(p_note, 2000));
$$;

-- Équipe visée (tous ses membres) et joueur visé, une seule fois chacun.
create function private.sanction_notify(p_s public.sanctions, p_title text, p_body text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_s.team_id is not null then
    perform private.notify_team(p_s.team_id, false, 'sanction', p_title, p_body, '/espace#discipline', p_s.match_id);
  end if;
  if p_s.profile_id is not null
     and not exists (select 1 from public.team_members where team_id = p_s.team_id and profile_id = p_s.profile_id) then
    perform private.notify(p_s.profile_id, 'sanction', p_title, p_body, '/espace#discipline', p_s.match_id, p_s.team_id);
  end if;
end $$;

-- Fin de la suspension en cours d'un joueur : null = pas suspendu, infinity = jusqu'à levée.
create function private.suspended_until(p_uid uuid) returns timestamptz
language sql stable security definer set search_path = '' as $$
  select max(coalesce(ends_at, 'infinity'::timestamptz)) from public.sanctions
  where profile_id = p_uid and kind = 'suspension' and status = 'active' and (ends_at is null or ends_at > now());
$$;

create function private.require_not_suspended(p_uid uuid, p_self boolean, p_what text) returns void
language plpgsql stable security definer set search_path = '' as $$
declare v_end timestamptz := private.suspended_until(p_uid);
begin
  if v_end is null then return; end if;
  raise exception '% suspendu % : %.', case when p_self then 'Vous êtes' else 'Ce joueur est' end,
    case when v_end = 'infinity' then 'jusqu''à nouvel ordre' else 'jusqu''au ' || private.paris(v_end) end, p_what;
end $$;

-- « Suspendu » dans l'effectif public : seulement le fait, jamais le motif ni la décision.
create function public.suspended_players(p_ids uuid[]) returns uuid[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(distinct profile_id), '{}') from public.sanctions
  where profile_id = any (p_ids[1:500]) and kind = 'suspension' and status = 'active' and (ends_at is null or ends_at > now());
$$;

-- ---------------------------------------------------------------------------
-- Suspension bloquante : rejoindre ou changer d'équipe, agir comme capitaine.
-- ---------------------------------------------------------------------------
create or replace function private.require_captain(p_team uuid) returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := private.require_user();
begin
  if not exists (select 1 from public.teams where id = p_team and captain_id = v_uid) then
    raise exception 'Action réservée au capitaine de l''équipe.';
  end if;
  if private.edition_closed(p_team) then
    raise exception 'Cette édition est terminée : l''équipe ne se modifie plus.';
  end if;
  perform private.require_not_suspended(v_uid, true, 'impossible d''agir comme capitaine (vous pouvez transférer le capitanat)');
  return v_uid;
end $$;

-- Actions des capitaines sur un match (créneaux, résultats, signalements, code de partie).
create or replace function private.captain_side(p_match public.matches, p_uid uuid) returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare v_team uuid;
begin
  select t.id into v_team from public.teams t
  where t.id in (p_match.team_a_id, p_match.team_b_id) and t.captain_id = p_uid
  limit 1;
  if v_team is not null then
    perform private.require_not_suspended(p_uid, true, 'impossible d''agir comme capitaine (créneaux, résultats, veto)');
  end if;
  return v_team;
end $$;

-- Veto : les fonctions du veto vérifient le capitaine directement ; garde-fou sur les tables.
create function private.guard_suspended_captain() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is not null and not public.is_admin() then
    perform private.require_not_suspended(auth.uid(), true, 'impossible d''agir comme capitaine (créneaux, résultats, veto)');
  end if;
  return new;
end $$;
create trigger vetoes_suspension before insert on public.vetoes
  for each row execute function private.guard_suspended_captain();
create trigger veto_actions_suspension before insert on public.veto_actions
  for each row execute function private.guard_suspended_captain();

-- Rejoindre une équipe (code, invitation, création, ajout par l'administration) : suspension et exclusion.
create function private.guard_member_discipline() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_self boolean := coalesce(new.profile_id = auth.uid(), false);
begin
  perform private.require_not_suspended(new.profile_id, v_self, 'impossible de rejoindre ou de changer d''équipe');
  if exists (select 1 from public.sanctions s join public.teams t on t.tournament_id = s.tournament_id
             where t.id = new.team_id and s.profile_id = new.profile_id and s.kind = 'exclusion' and s.status = 'active') then
    raise exception '% exclu de cette édition par l''administration : impossible de rejoindre une équipe.',
      case when v_self then 'Vous êtes' else 'Ce joueur est' end;
  end if;
  return new;
end $$;
create trigger team_members_discipline before insert or update of team_id on public.team_members
  for each row execute function private.guard_member_discipline();

-- Un capitaine suspendu peut encore passer la main (pas de private.require_captain ici) ;
-- un joueur suspendu ne peut pas devenir capitaine.
create or replace function public.transfer_captaincy(p_team uuid, p_profile uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user();
begin
  if not exists (select 1 from public.teams where id = p_team and captain_id = v_uid) then
    raise exception 'Action réservée au capitaine de l''équipe.';
  end if;
  if private.edition_closed(p_team) then
    raise exception 'Cette édition est terminée : l''équipe ne se modifie plus.';
  end if;
  if not exists (select 1 from public.team_members where team_id = p_team and profile_id = p_profile) then
    raise exception 'Le nouveau capitaine doit faire partie de l''équipe.';
  end if;
  perform private.require_not_suspended(p_profile, false, 'il ne peut pas devenir capitaine');
  update public.teams set captain_id = p_profile where id = p_team;
  perform private.notify(p_profile, 'team_captain', 'Vous êtes capitaine',
    'Vous êtes désormais capitaine de ' || private.team_name(p_team) || '.', '/espace/equipe', null, p_team);
  perform private.audit('team.captain', 'team', p_team, null, jsonb_build_object('from', v_uid, 'to', p_profile));
end $$;

-- Classement : seuls les retraits de points en vigueur comptent (une décision annulée rend les points).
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
          where tournament_id = v_tournament and kind = 'points' and status = 'active' and team_id is not null group by team_id),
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

-- ---------------------------------------------------------------------------
-- Décisions de l'administration
-- ---------------------------------------------------------------------------
drop function public.admin_add_sanction(uuid, uuid, uuid, uuid, text, int, text);
create function public.admin_add_sanction(p_tournament uuid, p_team uuid, p_profile uuid, p_match uuid,
                                          p_kind text, p_points int, p_reason text, p_ends_at text default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_admin(); v_s public.sanctions; v_m public.matches; v_g uuid; v_reg uuid; v_member uuid;
  v_end timestamptz := private.paris_ts(p_ends_at); v_reason text := btrim(coalesce(p_reason, '')); v_n int := 0;
begin
  if not exists (select 1 from public.tournaments where id = p_tournament) then raise exception 'Édition introuvable.'; end if;
  perform private.require_open_edition(p_tournament);
  if p_kind is null or p_kind not in ('warning', 'points', 'other', 'forfeit', 'disqualification', 'suspension', 'exclusion') then
    raise exception 'Choisissez le type de décision.';
  end if;
  if p_team is null and p_profile is null then raise exception 'Choisissez l''équipe ou le joueur sanctionné.'; end if;
  if p_team is not null and not exists (select 1 from public.teams where id = p_team and tournament_id = p_tournament) then
    raise exception 'Cette équipe ne participe pas à cette édition.';
  end if;
  if p_profile is not null and not exists (select 1 from public.profiles where id = p_profile) then
    raise exception 'Joueur introuvable.';
  end if;
  if char_length(v_reason) < 5 then raise exception 'Justifiez la sanction (5 caractères minimum).'; end if;
  if p_kind in ('points', 'forfeit', 'disqualification') and p_team is null then
    raise exception 'Cette décision vise une équipe : choisissez-la.';
  end if;
  if p_kind in ('suspension', 'exclusion') and (p_profile is null or p_team is not null) then
    raise exception 'Une suspension ou une exclusion vise un joueur seul : choisissez le joueur et laissez l''équipe vide.';
  end if;
  if v_end is not null and p_kind <> 'suspension' then raise exception 'Seule une suspension a une date de fin.'; end if;
  if v_end is not null and v_end <= now() then raise exception 'La fin de la suspension doit être dans le futur.'; end if;

  if p_kind = 'forfeit' then
    select * into v_m from public.matches where id = p_match and tournament_id = p_tournament for update;
    if not found then raise exception 'Choisissez le match perdu par forfait.'; end if;
    if v_m.is_bye then raise exception 'Une exemption n''a pas de résultat.'; end if;
    if p_team not in (v_m.team_a_id, v_m.team_b_id) then raise exception 'Cette équipe ne joue pas ce match.'; end if;
  elsif p_match is not null and not exists (select 1 from public.matches where id = p_match and tournament_id = p_tournament) then
    raise exception 'Ce match n''appartient pas à cette édition.';
  end if;
  if p_kind = 'disqualification' then
    select id into v_reg from public.tournament_registrations
    where tournament_id = p_tournament and team_id = p_team and status in ('pending', 'approved') for update;
    if v_reg is null then raise exception 'Cette équipe n''est pas inscrite à cette édition.'; end if;
  end if;
  if p_kind = 'exclusion' then
    select team_id into v_member from public.team_members where profile_id = p_profile and tournament_id = p_tournament;
    if exists (select 1 from public.teams where id = v_member and captain_id = p_profile)
       and exists (select 1 from public.team_members where team_id = v_member and profile_id <> p_profile) then
      raise exception 'Ce joueur est capitaine : nommez d''abord un autre capitaine.';
    end if;
  end if;

  begin
    insert into public.sanctions (tournament_id, team_id, profile_id, match_id, kind, points, reason, ends_at, created_by)
    values (p_tournament, p_team, p_profile, p_match, p_kind, coalesce(p_points, 0), left(v_reason, 2000), v_end, v_uid)
    returning * into v_s;
  exception when check_violation then
    raise exception 'Sanction invalide : un retrait de points demande 1 à 99 points, les autres sanctions aucun.';
  end;

  -- Effet immédiat, décidé par l'administration
  if p_kind = 'points' then
    for v_g in select group_id from public.group_teams where team_id = p_team loop
      perform private.refresh_group_standings(v_g);
    end loop;
  elsif p_kind = 'forfeit' then
    perform private.forfeit_match(p_match, p_team);
    perform private.close_disputes(p_match, v_reason);
  elsif p_kind = 'disqualification' then
    update public.tournament_registrations
    set status = 'withdrawn', note = left('Disqualification : ' || v_reason, 500), decided_at = now(), decided_by = v_uid
    where id = v_reg;
    for v_m in
      select * from public.matches
      where tournament_id = p_tournament and p_team in (team_a_id, team_b_id)
        and team_a_id is not null and team_b_id is not null and status not in ('completed', 'forfeit')
      order by created_at
    loop
      perform private.forfeit_match(v_m.id, p_team);
      v_n := v_n + 1;
    end loop;
  elsif p_kind = 'exclusion' and v_member is not null then
    perform private.remove_member(v_member, p_profile);
    perform private.notify_team(v_member, false, 'team_removed', 'Joueur exclu du tournoi',
      (select steam_name from public.profiles where id = p_profile) || ' a été exclu du tournoi par décision de l''administration.', '/espace/equipe');
  elsif p_kind = 'suspension' then
    perform private.notify(tm.profile_id, 'sanction', 'Capitaine suspendu',
      'Votre capitaine est suspendu : ses actions de capitaine sont bloquées. Il peut transférer le capitanat, ou l''administration nommer un autre capitaine.',
      '/espace/equipe', null, t.id)
    from public.teams t join public.team_members tm on tm.team_id = t.id
    where t.captain_id = p_profile and tm.profile_id <> p_profile and not private.edition_closed(t.id);
  end if;

  perform private.sanction_event(v_s.id, 'create', null, private.sanction_state(v_s), v_reason);
  perform private.sanction_notify(v_s, 'Décision de l''administration : ' || private.sanction_label(v_s),
    'Motif : ' || v_reason || E'\nRecours possible pendant 7 jours depuis Mon espace (joueur visé ou capitaine de l''équipe).');
  perform private.audit('sanction.create', 'sanction', v_s.id, p_tournament, jsonb_build_object('team_id', p_team, 'profile_id', p_profile,
    'match_id', p_match, 'after', jsonb_build_object('kind', p_kind, 'points', v_s.points, 'ends_at', v_end, 'forfeits', v_n), 'reason', v_reason));
  return v_s.id;
end $$;

-- Modification d'une décision (statut, points, fin de suspension), toujours justifiée et historisée.
create function private.sanction_apply(p_sanction uuid, p_status text, p_points int, p_ends_at timestamptz,
                                       p_reason text, p_notify boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare v_old public.sanctions; v_new public.sanctions; v_g uuid;
begin
  select * into v_old from public.sanctions where id = p_sanction for update;
  if not found then raise exception 'Décision introuvable.'; end if;
  perform private.require_open_edition(v_old.tournament_id);
  if char_length(btrim(coalesce(p_reason, ''))) < 5 then raise exception 'Justifiez la modification (5 caractères minimum).'; end if;
  if p_status is null or p_status not in ('active', 'lifted', 'annulled') then raise exception 'Choisissez le statut de la décision.'; end if;
  if p_status = 'lifted' and v_old.kind not in ('suspension', 'exclusion') then
    raise exception 'Seules une suspension ou une exclusion se lèvent : annulez les autres décisions.';
  end if;
  v_new := v_old;
  v_new.status := p_status;
  if v_old.kind = 'points' then v_new.points := coalesce(p_points, v_old.points); end if;
  if v_old.kind = 'suspension' then v_new.ends_at := p_ends_at; end if;
  if (v_new.status, v_new.points, v_new.ends_at) is not distinct from (v_old.status, v_old.points, v_old.ends_at) then
    raise exception 'Aucune modification.';
  end if;
  begin
    update public.sanctions set status = v_new.status, points = v_new.points, ends_at = v_new.ends_at, updated_at = now()
    where id = p_sanction;
  exception when check_violation then
    raise exception 'Un retrait de points va de 1 à 99 points.';
  end;
  if v_old.kind = 'points' then
    for v_g in select group_id from public.group_teams where team_id = v_old.team_id loop
      perform private.refresh_group_standings(v_g);
    end loop;
  end if;
  perform private.sanction_event(p_sanction, 'update', private.sanction_state(v_old), private.sanction_state(v_new), btrim(p_reason));
  perform private.audit('sanction.update', 'sanction', p_sanction, v_old.tournament_id, jsonb_build_object(
    'team_id', v_old.team_id, 'profile_id', v_old.profile_id, 'match_id', v_old.match_id,
    'before', private.sanction_state(v_old), 'after', private.sanction_state(v_new), 'reason', btrim(p_reason)));
  if p_notify then
    perform private.sanction_notify(v_new, case v_new.status when 'annulled' then 'Décision annulée : ' when 'lifted' then 'Décision levée : '
      else 'Décision modifiée : ' end || private.sanction_label(v_new), 'Motif : ' || btrim(p_reason));
  end if;
end $$;

-- Fin de suspension vide = jusqu'à levée (le formulaire envoie toujours la valeur en cours).
create function public.admin_update_sanction(p_sanction uuid, p_status text, p_points int, p_ends_at text, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_admin();
  perform private.sanction_apply(p_sanction, p_status, p_points, private.paris_ts(p_ends_at), p_reason, true);
end $$;

-- ---------------------------------------------------------------------------
-- Recours
-- ---------------------------------------------------------------------------
create function public.file_appeal(p_sanction uuid, p_body text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user(); v_s public.sanctions; v_id uuid; v_body text := btrim(coalesce(p_body, ''));
begin
  select * into v_s from public.sanctions where id = p_sanction for update;
  if not found or not (coalesce(v_s.profile_id = v_uid, false)
                       or exists (select 1 from public.teams where id = v_s.team_id and captain_id = v_uid)) then
    raise exception 'Seul le joueur visé ou le capitaine de l''équipe visée peut déposer un recours.';
  end if;
  perform private.require_open_edition(v_s.tournament_id);
  if v_s.status = 'annulled' then raise exception 'Cette décision est annulée : aucun recours n''est nécessaire.'; end if;
  if now() > v_s.created_at + interval '7 days' then
    raise exception 'Le délai de recours (7 jours après la décision) est dépassé.';
  end if;
  if exists (select 1 from public.sanction_appeals where sanction_id = p_sanction) then
    raise exception 'Un recours a déjà été déposé contre cette décision.';
  end if;
  if char_length(v_body) < 10 then raise exception 'Motivez votre recours (10 caractères minimum).'; end if;
  insert into public.sanction_appeals (sanction_id, filed_by, body) values (p_sanction, v_uid, left(v_body, 2000)) returning id into v_id;
  perform private.sanction_event(p_sanction, 'appeal', null, null, v_body);
  perform private.notify_admins('appeal', 'Nouveau recours',
    (select steam_name from public.profiles where id = v_uid) || ' conteste : ' || private.sanction_label(v_s) || '.', '/admin/discipline');
  perform private.audit('appeal.file', 'sanction', p_sanction, v_s.tournament_id, jsonb_build_object(
    'appeal_id', v_id, 'team_id', v_s.team_id, 'profile_id', v_s.profile_id, 'comment', v_body));
  return v_id;
end $$;

create function public.admin_answer_appeal(p_appeal uuid, p_outcome text, p_answer text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_a public.sanction_appeals; v_s public.sanctions;
  v_answer text := btrim(coalesce(p_answer, ''));
begin
  select * into v_a from public.sanction_appeals where id = p_appeal for update;
  if not found then raise exception 'Recours introuvable.'; end if;
  if v_a.answered_at is not null then raise exception 'Ce recours a déjà reçu une réponse.'; end if;
  select * into v_s from public.sanctions where id = v_a.sanction_id;
  perform private.require_open_edition(v_s.tournament_id);
  if p_outcome is null or p_outcome not in ('upheld', 'modified', 'annulled') then raise exception 'Choisissez l''issue du recours.'; end if;
  if char_length(v_answer) < 10 then raise exception 'Motivez la réponse (10 caractères minimum).'; end if;
  if p_outcome = 'modified' and not exists (select 1 from public.sanction_events
                                            where sanction_id = v_s.id and kind = 'update' and id > (
                                              select max(id) from public.sanction_events where sanction_id = v_s.id and kind = 'appeal')) then
    raise exception 'Modifiez d''abord la décision (statut, points ou durée), puis répondez « modifiée ».';
  end if;
  if p_outcome = 'annulled' and v_s.status <> 'annulled' then
    perform private.sanction_apply(v_s.id, 'annulled', v_s.points, v_s.ends_at, 'Recours accepté : ' || v_answer, false);
  end if;
  update public.sanction_appeals set outcome = p_outcome, answer = left(v_answer, 2000), answered_by = v_uid, answered_at = now()
  where id = p_appeal;
  perform private.sanction_event(v_s.id, 'answer', null, jsonb_build_object('outcome', p_outcome), v_answer);
  perform private.audit('appeal.answer', 'sanction', v_s.id, v_s.tournament_id, jsonb_build_object(
    'appeal_id', p_appeal, 'team_id', v_s.team_id, 'profile_id', v_s.profile_id, 'after', jsonb_build_object('outcome', p_outcome),
    'comment', v_answer));
  select * into v_s from public.sanctions where id = v_a.sanction_id;
  perform private.sanction_notify(v_s, 'Réponse à votre recours : décision '
    || case p_outcome when 'upheld' then 'maintenue' when 'modified' then 'modifiée' else 'annulée' end, v_answer);
end $$;

-- ---------------------------------------------------------------------------
-- Droits (identique aux migrations précédentes) ; le badge « suspendu » se lit sans connexion.
-- ---------------------------------------------------------------------------
revoke execute on all functions in schema public from public, anon;
grant execute on all functions in schema public to authenticated;
grant execute on function public.is_admin(), public.site_notice(), public.suspended_players(uuid[]) to anon;
revoke execute on function public.send_auth_email(jsonb) from authenticated;
revoke execute on all functions in schema private from public, anon, authenticated;
grant execute on function private.team_of(uuid), private.is_team_member(uuid), private.shares_team_with(uuid),
  private.is_match_participant(uuid), private.is_match_captain(uuid), private.try_uuid(text) to anon, authenticated;
