-- =============================================================================
-- Audit « modération » (demande de l'utilisateur, après qu'un capitaine administrateur a pu accepter son propre créneau).
-- * Un administrateur qui joue un match (membre d'une des deux équipes) n'utilise pas ses droits d'arbitre dans les
--   actions de ce match côté joueurs : accepter un créneau ou un report, agir à la place de l'adversaire dans le veto,
--   choisir l'équipe qui commence, valider ou annuler le veto, déposer une preuve hors capitaine. Il agit comme joueur.
-- * Un administrateur membre d'une équipe ne change plus les titulaires de sa propre équipe une fois l'effectif figé.
-- * Salon du match : 5 messages par minute au plus (chaque message prévient l'adversaire).
-- * Pseudonymes uniques (sans tenir compte des majuscules) : plus d'usurpation du nom d'un autre joueur.
-- * Preuve : le résultat indiqué doit appartenir au match.
-- =============================================================================

-- Vrai si l'utilisateur connecté fait partie d'une des deux équipes du match.
create or replace function private.plays_in(p_match public.matches) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.team_members where profile_id = auth.uid() and team_id in (p_match.team_a_id, p_match.team_b_id))
      or exists (select 1 from public.teams where captain_id = auth.uid() and id in (p_match.team_a_id, p_match.team_b_id));
$$;

-- Administrateur qui peut arbitrer ce match : il ne le joue pas.
create or replace function private.arbiter(p_match public.matches) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.is_admin() and not private.plays_in(p_match);
$$;

create or replace function public.respond_proposal(p_proposal uuid, p_accept boolean, p_comment text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user(); v_p public.match_scheduling_proposals; v_m public.matches; v_side uuid;
begin
  select * into v_p from public.match_scheduling_proposals where id = p_proposal for update;
  if not found then raise exception 'Proposition introuvable.'; end if;
  if v_p.status <> 'pending' then raise exception 'Cette proposition a déjà été traitée.'; end if;
  select * into v_m from public.matches where id = v_p.match_id for update;
  v_side := private.captain_side(v_m, v_uid);
  -- Le capitaine adverse, ou un administrateur qui ne joue pas ce match (jamais l'équipe qui a proposé, même admin).
  if not ((v_side is not null and v_side <> v_p.team_id) or (v_side is null and public.is_admin() and not private.plays_in(v_m))) then
    raise exception 'Seul le capitaine adverse peut répondre à cette proposition.';
  end if;
  if p_accept then
    if v_m.status in ('completed', 'forfeit', 'result_pending', 'disputed') then
      raise exception 'Ce match ne peut plus être replanifié.';
    end if;
    if v_p.slot_at is not null and v_p.slot_at <= now() then raise exception 'Ce créneau est déjà passé.'; end if;
    update public.match_scheduling_proposals set status = 'accepted', responded_at = now(), responded_by = v_uid,
      response = nullif(left(btrim(coalesce(p_comment, '')), 500), '') where id = p_proposal;
    update public.match_scheduling_proposals set status = 'superseded', responded_at = now()
      where match_id = v_m.id and status = 'pending' and id <> p_proposal;
    update public.matches set scheduled_at = v_p.slot_at,
      status = case when v_p.slot_at is null then 'postponed'::public.match_status else 'scheduled'::public.match_status end
    where id = v_m.id;
    perform private.notify_team(t, true, 'proposal_accepted',
      case v_p.kind when 'slot' then 'Date du match confirmée' else 'Report accepté' end,
      private.match_label(v_m.id) || coalesce(' : ' || private.paris(v_p.slot_at), ' : nouvelle date à convenir') || '.',
      '/matchs/' || v_m.id, v_m.id)
    from unnest(array[v_m.team_a_id, v_m.team_b_id]) t;
  else
    update public.match_scheduling_proposals set status = 'rejected', responded_at = now(), responded_by = v_uid,
      response = nullif(left(btrim(coalesce(p_comment, '')), 500), '') where id = p_proposal;
    if v_m.status = 'proposal_pending' then
      update public.matches set status = private.resting_status(v_m.id) where id = v_m.id;
    end if;
    perform private.notify_team(v_p.team_id, true, 'proposal_rejected',
      case v_p.kind when 'slot' then 'Créneau refusé' else 'Report refusé' end,
      coalesce(private.paris(v_p.slot_at) || ' refusé', 'Demande refusée') || coalesce(' : ' || nullif(btrim(p_comment), ''), '.'),
      '/matchs/' || v_m.id, v_m.id);
  end if;
  perform private.audit(case when p_accept then 'match.proposal_accept' else 'match.proposal_reject' end,
    'match', v_m.id, v_m.tournament_id, jsonb_build_object('proposal_id', p_proposal, 'slot', v_p.slot_at, 'kind', v_p.kind));
end $$;

create or replace function public.veto_act(p_veto uuid, p_step int, p_map text default null, p_side text default null, p_note text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user(); v_v public.vetoes; v_m public.matches; v_step jsonb; v_team uuid; v_next int;
  v_admin boolean := false; v_map text; v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  select * into v_v from public.vetoes where id = p_veto for update; -- une action à la fois
  if not found then raise exception 'Veto introuvable.'; end if;
  select * into v_m from public.matches where id = v_v.match_id;
  perform private.require_open_edition(v_m.tournament_id);
  if not exists (select 1 from public.teams where id in (v_v.team_a, v_v.team_b) and captain_id = v_uid) and not private.arbiter(v_m) then
    raise exception 'Seuls les capitaines des deux équipes agissent sur le veto.';
  end if;
  if v_v.status <> 'in_progress' then raise exception 'Ce veto n''est plus en cours.'; end if;
  v_next := private.veto_next(p_veto);
  if p_step is distinct from v_next then raise exception 'Cette étape a déjà été jouée : la page se met à jour.'; end if;
  v_step := v_v.plan -> (v_next - 1);
  v_team := case v_step ->> 'team' when 'A' then v_v.team_a else v_v.team_b end;
  if not exists (select 1 from public.teams where id = v_team and captain_id = v_uid) then
    if not private.arbiter(v_m) then
      raise exception 'Ce n''est pas votre tour : % doit %.', private.team_name(v_team),
        case v_step ->> 'action' when 'ban' then 'bannir une carte' when 'pick' then 'choisir une carte' else 'choisir son côté' end;
    end if;
    if char_length(coalesce(v_note, '')) < 5 then
      raise exception 'Intervention de l''administration à la place d''un capitaine : justifiez-la (5 caractères minimum).';
    end if;
    v_admin := true;
  end if;

  if v_step ->> 'action' in ('ban', 'pick') then
    select x into v_map from unnest(private.veto_remaining(p_veto)) x where lower(x) = lower(btrim(coalesce(p_map, '')));
    if v_map is null then raise exception 'Cette carte n''est plus disponible (déjà bannie ou choisie, ou hors du pool du veto).'; end if;
    insert into public.veto_actions (veto_id, step, kind, team_id, map, actor, by_admin, note)
    values (p_veto, v_next, v_step ->> 'action', v_team, v_map, v_uid, v_admin, v_note);
  else
    if p_side is null or p_side not in ('CT', 'T') then raise exception 'Choisissez le côté de départ : CT ou T.'; end if;
    insert into public.veto_actions (veto_id, step, kind, team_id, map, side, actor, by_admin, note)
    values (p_veto, v_next, 'side', v_team,
            (select map from public.veto_actions where veto_id = p_veto and step = (v_step ->> 'of')::int), p_side, v_uid, v_admin, v_note);
  end if;
  if v_admin then
    perform private.audit('veto.admin_act', 'match', v_v.match_id, v_m.tournament_id, jsonb_build_object(
      'veto', p_veto, 'step', v_next, 'team', v_team, 'map', v_map, 'side', p_side, 'comment', v_note));
  end if;
  perform private.veto_advance(p_veto);
end $$;

create or replace function public.start_veto(p_match uuid, p_starter uuid default null, p_note text default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user(); v_admin boolean; v_m public.matches; s public.tournament_settings;
  v_game int; v_pool text[]; v_seq text; v_problem text; v_first uuid; v_prev public.vetoes; v_id uuid;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  select * into v_m from public.matches where id = p_match for update;
  if not found then raise exception 'Match introuvable.'; end if;
  v_admin := private.arbiter(v_m);
  if private.captain_side(v_m, v_uid) is null and not v_admin then
    raise exception 'Seuls les capitaines des deux équipes et l''administration ouvrent le veto.';
  end if;
  perform private.require_open_edition(v_m.tournament_id);
  perform private.require_launched(v_m.tournament_id);
  select * into s from public.tournament_settings where tournament_id = v_m.tournament_id;
  if not s.veto_enabled then raise exception 'Le veto des cartes n''est pas activé pour cette édition.'; end if;
  if v_m.team_a_id is null or v_m.team_b_id is null or v_m.is_bye then raise exception 'Ce match ne se joue pas (adversaire inconnu ou exemption).'; end if;
  if v_m.status in ('completed', 'forfeit') then raise exception 'Ce match est terminé.'; end if;
  if v_m.status = 'disputed' then raise exception 'Ce match est en litige : l''administration va trancher.'; end if;
  v_game := private.drawn_games(p_match) + 1;
  if exists (select 1 from public.match_results where match_id = p_match and game_no = v_game and status in ('pending', 'confirmed')) then
    raise exception 'Un résultat est déjà déclaré pour la partie n° % : le veto n''est plus possible.', v_game;
  end if;
  if exists (select 1 from public.vetoes where match_id = p_match and game_no = v_game and status <> 'cancelled') then
    raise exception 'Le veto de la partie n° % est déjà ouvert.', v_game;
  end if;
  v_pool := private.phase_pool(v_m.tournament_id, v_m.phase);
  v_seq := s.veto_sequences ->> v_m.format::text;
  v_problem := private.veto_problem(v_pool, v_seq, v_m.format);
  if v_problem is not null then
    raise exception 'Veto impossible : % L''administration doit corriger le pool ou la séquence (Administration → Cartes et veto).', v_problem;
  end if;

  -- Équipe qui commence : règle d'égalité pour une partie de départage, sinon tête de série.
  select * into v_prev from public.vetoes where match_id = p_match and game_no = v_game - 1 and status <> 'cancelled';
  if v_prev.id is not null then
    v_first := case when s.veto_replay_starter = 'same' then v_prev.team_a else v_prev.team_b end;
  else
    v_first := v_m.team_a_id; -- poules : première équipe du calendrier
    if v_m.phase = 'playoffs' and coalesce(private.bracket_seed(v_m.tournament_id, v_m.team_b_id), 1000)
                                  < coalesce(private.bracket_seed(v_m.tournament_id, v_m.team_a_id), 1000) then
      v_first := v_m.team_b_id;
    end if;
    if s.veto_starter = 'other' then
      v_first := case when v_first = v_m.team_a_id then v_m.team_b_id else v_m.team_a_id end;
    end if;
  end if;
  if p_starter is not null and p_starter <> v_first then
    if not v_admin then raise exception 'Seule l''administration peut changer l''équipe qui commence.'; end if;
    if p_starter not in (v_m.team_a_id, v_m.team_b_id) then raise exception 'L''équipe qui commence doit être l''une des deux équipes du match.'; end if;
    if char_length(coalesce(v_note, '')) < 5 then raise exception 'Justifiez le changement de l''équipe qui commence (5 caractères minimum).'; end if;
    v_first := p_starter;
  end if;

  insert into public.vetoes (match_id, game_no, format, pool, plan, team_a, team_b, created_by)
  values (p_match, v_game, v_m.format, v_pool, private.veto_plan(private.veto_parse(v_seq), s.veto_side_rule), v_first,
          case when v_first = v_m.team_a_id then v_m.team_b_id else v_m.team_a_id end, v_uid)
  returning id into v_id;
  perform private.veto_notify(v_id, 'Veto des cartes ouvert',
    'partie n° ' || v_game || ', ' || private.team_name(v_first) || ' commence. Ouvrez la page du match pour bannir et choisir les cartes.');
  perform private.audit('veto.start', 'match', p_match, v_m.tournament_id, jsonb_build_object(
    'veto', v_id, 'game_no', v_game, 'starter', v_first, 'pool', v_pool, 'comment', v_note));
  perform private.veto_advance(v_id);
  return v_id;
end $$;

create or replace function public.veto_validate(p_veto uuid, p_note text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user(); v_v public.vetoes; v_m public.matches; v_team uuid;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  select * into v_v from public.vetoes where id = p_veto for update;
  if not found then raise exception 'Veto introuvable.'; end if;
  select * into v_m from public.matches where id = v_v.match_id;
  perform private.require_open_edition(v_m.tournament_id);
  if v_v.status = 'validated' then raise exception 'Ce veto est déjà validé.'; end if;
  if v_v.status <> 'done' then raise exception 'Le veto n''est pas terminé.'; end if;
  select id into v_team from public.teams where id in (v_v.team_a, v_v.team_b) and captain_id = v_uid;
  if v_team is not null then
    if exists (select 1 from public.veto_actions where veto_id = p_veto and kind = 'validate' and team_id = v_team) then
      raise exception 'Vous avez déjà validé ce veto.';
    end if;
    insert into public.veto_actions (veto_id, kind, team_id, actor) values (p_veto, 'validate', v_team, v_uid);
  elsif private.arbiter(v_m) then
    if char_length(coalesce(v_note, '')) < 5 then
      raise exception 'Validation par l''administration à la place des capitaines : justifiez-la (5 caractères minimum).';
    end if;
    insert into public.veto_actions (veto_id, kind, team_id, actor, by_admin, note)
    select p_veto, 'validate', t, v_uid, true, v_note from unnest(array[v_v.team_a, v_v.team_b]) t
    where not exists (select 1 from public.veto_actions where veto_id = p_veto and kind = 'validate' and team_id = t);
    perform private.audit('veto.admin_validate', 'match', v_v.match_id, v_m.tournament_id, jsonb_build_object('veto', p_veto, 'comment', v_note));
  else
    raise exception 'Seuls les capitaines des deux équipes valident le veto.';
  end if;
  if (select count(distinct team_id) from public.veto_actions where veto_id = p_veto and kind = 'validate') = 2 then
    update public.vetoes set status = 'validated', closed_at = now() where id = p_veto;
    perform private.veto_notify(p_veto, 'Veto validé', 'cartes ' || private.veto_maps(p_veto)
      || '. Créez la partie privée dans CS2 avec ces cartes ; tout écart sera signalé à la déclaration du résultat.');
  end if;
end $$;

create or replace function public.veto_cancel(p_veto uuid, p_reason text default null) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user(); v_v public.vetoes; v_m public.matches; v_team uuid; v_req public.veto_actions;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  select * into v_v from public.vetoes where id = p_veto for update;
  if not found then raise exception 'Veto introuvable.'; end if;
  select * into v_m from public.matches where id = v_v.match_id;
  perform private.require_open_edition(v_m.tournament_id);
  if v_v.status = 'cancelled' then raise exception 'Ce veto est déjà annulé.'; end if;
  if exists (select 1 from public.match_results where match_id = v_v.match_id and game_no = v_v.game_no and status in ('pending', 'confirmed')) then
    raise exception 'Un résultat est déjà déclaré pour cette partie : le veto ne s''annule plus.';
  end if;
  select id into v_team from public.teams where id in (v_v.team_a, v_v.team_b) and captain_id = v_uid;
  if v_team is not null then
    select * into v_req from public.veto_actions where veto_id = p_veto and kind = 'cancel_request' order by id desc limit 1;
    if v_req.id is null or v_req.team_id = v_team then
      if v_req.id is not null then raise exception 'Votre demande d''annulation attend déjà la réponse de l''adversaire.'; end if;
      if char_length(coalesce(v_reason, '')) < 5 then raise exception 'Indiquez le motif de l''annulation (5 caractères minimum).'; end if;
      insert into public.veto_actions (veto_id, kind, team_id, actor, note) values (p_veto, 'cancel_request', v_team, v_uid, v_reason);
      perform private.notify_team(case when v_team = v_v.team_a then v_v.team_b else v_v.team_a end, true, 'veto',
        'Demande d''annulation du veto', private.match_label(v_v.match_id) || ' : ' || private.team_name(v_team)
          || ' demande l''annulation du veto (« ' || v_reason || ' »). Acceptez-la sur la page du match, ou contactez l''organisation.',
        '/matchs/' || v_v.match_id, v_v.match_id);
      return 'requested';
    end if;
    insert into public.veto_actions (veto_id, kind, team_id, actor, note) values (p_veto, 'cancel', v_team, v_uid, coalesce(v_reason, v_req.note));
  elsif private.arbiter(v_m) then
    if char_length(coalesce(v_reason, '')) < 5 then raise exception 'Justifiez l''annulation du veto (5 caractères minimum).'; end if;
    insert into public.veto_actions (veto_id, kind, actor, by_admin, note) values (p_veto, 'cancel', v_uid, true, v_reason);
  else
    raise exception 'Seuls les capitaines des deux équipes et l''administration annulent un veto.';
  end if;
  update public.vetoes set status = 'cancelled', closed_at = now() where id = p_veto;
  perform private.veto_notify(p_veto, 'Veto annulé', 'le veto de la partie n° ' || v_v.game_no || ' est annulé ; un nouveau veto peut être ouvert.');
  perform private.audit('veto.cancel', 'match', v_v.match_id, v_m.tournament_id, jsonb_build_object(
    'veto', p_veto, 'game_no', v_v.game_no, 'by_admin', v_team is null, 'reason', coalesce(v_reason, v_req.note)));
  return 'cancelled';
end $$;

create or replace function public.set_member_role(p_team uuid, p_profile uuid, p_role public.member_role) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user(); v_starters int; v_subs int; v_old public.member_role; v_max int := private.starters(p_team);
begin
  if public.is_admin() and not private.is_team_member(p_team) then
    perform private.require_open_edition((select tournament_id from public.teams where id = p_team));
  else
    perform private.require_captain(p_team);
    if private.team_locked(p_team) then
      raise exception 'La composition est figée : passez par une demande de changement d''effectif.';
    end if;
  end if;
  select role into v_old from public.team_members where team_id = p_team and profile_id = p_profile;
  if v_old is null then raise exception 'Ce joueur ne fait pas partie de l''équipe.'; end if;
  select count(*) filter (where role = 'starter' and profile_id <> p_profile),
         count(*) filter (where role = 'substitute' and profile_id <> p_profile)
    into v_starters, v_subs from public.team_members where team_id = p_team;
  if p_role = 'starter' and v_starters >= v_max then
    raise exception 'Il y a déjà % titulaires : passez d''abord un titulaire en remplaçant.', v_max;
  end if;
  if p_role = 'substitute' and v_subs >= private.max_substitutes(p_team) then
    raise exception 'Nombre maximal de remplaçants atteint (%).', private.max_substitutes(p_team);
  end if;
  update public.team_members set role = p_role where team_id = p_team and profile_id = p_profile;
  perform private.audit('team.set_role', 'team', p_team, null,
    jsonb_build_object('profile_id', p_profile, 'before', jsonb_build_object('role', v_old), 'after', jsonb_build_object('role', p_role)));
end $$;

create or replace function public.add_match_evidence(p_match uuid, p_path text, p_result uuid default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user(); v_m public.matches; v_team uuid; v_id uuid;
begin
  select * into v_m from public.matches where id = p_match;
  if not found then raise exception 'Match introuvable.'; end if;
  v_team := private.captain_side(v_m, v_uid);
  if v_team is null and not private.arbiter(v_m) then raise exception 'Seuls les capitaines peuvent ajouter une preuve.'; end if;
  if p_result is not null and not exists (select 1 from public.match_results where id = p_result and match_id = p_match) then
    raise exception 'Ce résultat ne concerne pas ce match.';
  end if;
  if p_path is null or split_part(p_path, '/', 1) <> p_match::text or p_path ~ '\.\.' then
    raise exception 'Chemin de fichier invalide.';
  end if;
  if (select count(*) from public.match_evidence where match_id = p_match) >= 20 then
    raise exception 'Nombre maximal de captures atteint pour ce match.';
  end if;
  insert into public.match_evidence (match_id, result_id, team_id, uploaded_by, storage_path)
  values (p_match, p_result, v_team, v_uid, p_path) returning id into v_id;
  return v_id;
end $$;

create or replace function public.post_match_message(p_match uuid, p_body text, p_is_code boolean default false) returns uuid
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
  -- Anti-inondation : chaque message prévient l'adversaire (et parfois par e-mail).
  if (select count(*) from public.match_messages where match_id = p_match and author_id = v_uid and created_at > now() - interval '1 minute') >= 5 then
    raise exception 'Trop de messages d''affilée : patientez une minute.';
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

create or replace function public.update_my_profile(p_steam_name text, p_agency_id uuid, p_first_name text, p_last_name text,
                                         p_steam_id64 text default null, p_steam_profile_url text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user(); v_team uuid := private.team_of(v_uid);
begin
  p_steam_name := btrim(coalesce(p_steam_name, ''));
  p_first_name := btrim(coalesce(p_first_name, '')); p_last_name := btrim(coalesce(p_last_name, ''));
  p_steam_id64 := nullif(btrim(coalesce(p_steam_id64, '')), '');
  p_steam_profile_url := nullif(btrim(coalesce(p_steam_profile_url, '')), '');
  if char_length(p_steam_name) not between 2 and 32 then raise exception 'Le pseudonyme Steam doit faire entre 2 et 32 caractères.'; end if;
  if char_length(p_first_name) not between 1 and 60 or char_length(p_last_name) not between 1 and 60 then
    raise exception 'Le prénom et le nom sont obligatoires (60 caractères maximum).';
  end if;
  if exists (select 1 from public.profiles where lower(steam_name) = lower(p_steam_name) and id <> v_uid) then
    raise exception 'Ce pseudonyme est déjà utilisé par un autre joueur.';
  end if;
  perform private.check_steam(v_uid, p_steam_id64, p_steam_profile_url);
  if p_agency_id is not null and not exists (select 1 from public.agencies where id = p_agency_id) then
    raise exception 'Agence inconnue.';
  end if;
  if v_team is not null and private.team_locked(v_team)
     and p_agency_id is distinct from (select agency_id from public.profiles where id = v_uid) then
    raise exception 'Votre équipe est engagée dans le tournoi : le changement d''agence passe par l''administration.';
  end if;
  update public.profiles set steam_name = p_steam_name, agency_id = p_agency_id where id = v_uid;
  update public.profile_private set first_name = p_first_name, last_name = p_last_name where id = v_uid;
  perform private.save_steam(v_uid, p_steam_id64, p_steam_profile_url);
end $$;

create or replace function private.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  m jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  v_agency uuid := private.try_uuid(m ->> 'agency_id');
  v_steam text := left(btrim(coalesce(m ->> 'steam_name', '')), 32);
  v_sid text := btrim(coalesce(m ->> 'steam_id64', ''));
  v_url text := btrim(coalesce(m ->> 'steam_profile_url', ''));
begin
  if v_agency is not null and not exists (select 1 from public.agencies where id = v_agency) then
    v_agency := null;
  end if;
  if char_length(v_steam) < 2 then v_steam := 'Joueur'; end if;
  -- Pseudonyme déjà pris : suffixe court (jamais deux joueurs avec le même nom affiché), modifiable dans le profil.
  if exists (select 1 from public.profiles where lower(steam_name) = lower(v_steam)) then
    v_steam := left(v_steam, 27) || '-' || left(replace(new.id::text, '-', ''), 4);
  end if;
  -- SteamID64 invalide ou déjà pris : laissé vide, à compléter dans le profil (message clair à cet endroit).
  if v_sid !~ '^7656119[0-9]{10}$' or exists (select 1 from public.profile_private where steam_id64 = v_sid) then v_sid := null; end if;
  if v_url !~ '^https://steamcommunity\.com/(id|profiles)/[A-Za-z0-9_-]{2,64}/?$' then v_url := null; end if;

  insert into public.profiles (id, steam_name, agency_id) values (new.id, v_steam, v_agency);
  insert into public.profile_private (id, first_name, last_name, steam_id64, steam_profile_url)
  values (new.id,
          left(btrim(coalesce(m ->> 'first_name', '')), 60),
          left(btrim(coalesce(m ->> 'last_name', '')), 60),
          v_sid, v_url);
  return new;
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
