-- Arbre des playoffs créé dès la validation du tirage (choix de l'utilisateur, façon Coupe du monde) :
-- cases « 1er Poule A », « 2e Poule B », « Meilleur 3e » ; une case se remplit quand sa poule est terminée (tous
-- ses matchs validés, aucun litige), les meilleurs 3es quand toutes les poules le sont (moyenne par match).
-- Croisements classiques : deux équipes d'une même poule ne se retrouvent qu'en finale. Résultat de poule corrigé :
-- l'arbre se recale si le match de playoffs n'a pas commencé, sinon l'administration est prévenue.

alter table public.bracket_slots
  add column src_a jsonb, -- origine de l'équipe A : {"group": id, "rank": 1} ou {"best": 3, "n": 1}
  add column src_b jsonb,
  add column alert text;  -- dernier écart signalé à l'administration (évite de répéter l'alerte)

-- Arbre automatique d'une compétition à poules (sans équipe : les cases se remplissent avec les classements).
create function private.build_auto_bracket(p_tournament uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_s public.tournament_settings; v_g uuid[]; v_n int; v_q int; v_pairs jsonb := '[]'; v_seeds jsonb := '[]';
  v_size int := 2; v_rounds int := 1; v_order int[]; v_round uuid; v_match uuid; v_third uuid; v_a jsonb; v_b jsonb;
  src constant text := '{"group": "%s", "rank": %s}';
begin
  select * into v_s from public.tournament_settings where tournament_id = p_tournament;
  select array_agg(id order by position) into v_g from public.groups where tournament_id = p_tournament;
  v_n := coalesce(array_length(v_g, 1), 0); v_q := v_s.qualifiers_per_group;
  if v_n = 0 then return; end if;
  -- Croisements classiques (2 qualifiés par poule), sinon têtes de série 1ers puis 2es… complétées par les meilleurs suivants.
  if v_q = 2 and v_n between 1 and 4 then
    v_pairs := case v_n
      when 1 then jsonb_build_array(jsonb_build_array(format(src, v_g[1], 1)::jsonb, format(src, v_g[1], 2)::jsonb))
      when 2 then jsonb_build_array(
        jsonb_build_array(format(src, v_g[1], 1)::jsonb, format(src, v_g[2], 2)::jsonb),
        jsonb_build_array(format(src, v_g[2], 1)::jsonb, format(src, v_g[1], 2)::jsonb))
      when 3 then jsonb_build_array( -- 1ers, 2es et les 2 meilleurs 3es (quarts à 8)
        jsonb_build_array(format(src, v_g[1], 1)::jsonb, '{"best": 3, "n": 1}'::jsonb),
        jsonb_build_array(format(src, v_g[2], 2)::jsonb, format(src, v_g[3], 2)::jsonb),
        jsonb_build_array(format(src, v_g[2], 1)::jsonb, '{"best": 3, "n": 2}'::jsonb),
        jsonb_build_array(format(src, v_g[3], 1)::jsonb, format(src, v_g[1], 2)::jsonb))
      else jsonb_build_array(
        jsonb_build_array(format(src, v_g[1], 1)::jsonb, format(src, v_g[2], 2)::jsonb),
        jsonb_build_array(format(src, v_g[3], 1)::jsonb, format(src, v_g[4], 2)::jsonb),
        jsonb_build_array(format(src, v_g[2], 1)::jsonb, format(src, v_g[1], 2)::jsonb),
        jsonb_build_array(format(src, v_g[4], 1)::jsonb, format(src, v_g[3], 2)::jsonb)) end;
  else
    for r in 1 .. v_q loop
      for g in 1 .. v_n loop v_seeds := v_seeds || jsonb_build_array(format(src, v_g[g], r)::jsonb); end loop;
    end loop;
    while v_size < v_n * v_q loop v_size := v_size * 2; end loop;
    for k in 1 .. v_size - v_n * v_q loop v_seeds := v_seeds || jsonb_build_array(jsonb_build_object('best', v_q + 1, 'n', k)); end loop;
    v_order := private.seed_order(v_size);
    for i in 0 .. v_size / 2 - 1 loop
      v_pairs := v_pairs || jsonb_build_array(jsonb_build_array(v_seeds -> (v_order[2 * i + 1] - 1), v_seeds -> (v_order[2 * i + 2] - 1)));
    end loop;
  end if;
  v_size := 2 * jsonb_array_length(v_pairs);
  while (2 ^ v_rounds)::int < v_size loop v_rounds := v_rounds + 1; end loop;

  for r in 1 .. v_rounds loop
    v_round := private.ensure_round(p_tournament, 'playoffs', r, private.round_name(v_size / (2 ^ (r - 1))::int),
                                    case when r = v_rounds then v_s.final_format else v_s.playoff_format end);
    for pos in 0 .. (v_size / (2 ^ r)::int) - 1 loop
      v_a := case when r = 1 then v_pairs -> pos -> 0 end; v_b := case when r = 1 then v_pairs -> pos -> 1 end;
      insert into public.matches (tournament_id, phase, round_id, format)
      values (p_tournament, 'playoffs', v_round, case when r = v_rounds then v_s.final_format else v_s.playoff_format end)
      returning id into v_match;
      -- Tête de série (ordre du veto) : 1ers de poule, puis 2es…, puis meilleurs suivants.
      insert into public.bracket_slots (tournament_id, round_id, position, match_id, seed_a, seed_b, src_a, src_b)
      values (p_tournament, v_round, pos, v_match, private.src_seed(v_a, v_g, v_q), private.src_seed(v_b, v_g, v_q), v_a, v_b);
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
end $$;

create function private.src_seed(p_src jsonb, p_groups uuid[], p_q int) returns int
language sql immutable set search_path = '' as $$
  select case when p_src ? 'best' then p_q * cardinality(p_groups) + (p_src ->> 'n')::int
              when p_src ? 'group' then ((p_src ->> 'rank')::int - 1) * cardinality(p_groups)
                                        + array_position(p_groups, (p_src ->> 'group')::uuid) end;
$$;

-- Poule terminée : tous ses matchs validés (aucun litige, aucun résultat en attente).
create function private.group_finished(p_group uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.matches where group_id = p_group)
     and not exists (select 1 from public.matches where group_id = p_group and status not in ('completed', 'forfeit'));
$$;

-- Match de playoffs commencé : créneau en discussion ou fixé, veto, résultat.
create function private.match_started(p_match uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.matches where id = p_match and status not in ('to_schedule'))
      or exists (select 1 from public.vetoes where match_id = p_match)
      or exists (select 1 from public.match_results where match_id = p_match);
$$;

-- Remplit (ou recale) les cases de l'arbre d'après les classements des poules terminées.
create function private.fill_bracket(p_tournament uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_all boolean; s record; v_want uuid; v_have uuid; v_side char; v_src jsonb; v_key text;
  v_best uuid[]; v_bgrp uuid[]; v_slots record; v_bs uuid[] := '{}'; v_bside char[] := '{}'; v_opp uuid[] := '{}';
  v_tmp uuid; v_changed boolean; v_wants uuid[];
begin
  if not exists (select 1 from public.bracket_slots where tournament_id = p_tournament and (src_a is not null or src_b is not null)) then
    return;
  end if;
  v_all := not exists (select 1 from public.groups g where g.tournament_id = p_tournament and not private.group_finished(g.id));

  -- Meilleurs suivants (ex. 3es) : seulement quand toutes les poules sont terminées, comparés en moyenne par match.
  if v_all then
    for v_slots in
      select x.slot, x.side, x.src, x.opp from (
        select id as slot, 'a'::char as side, src_a as src, src_b as opp, position from public.bracket_slots where tournament_id = p_tournament and src_a ? 'best'
        union all
        select id, 'b'::char, src_b, src_a, position from public.bracket_slots where tournament_id = p_tournament and src_b ? 'best') x
      order by (x.src ->> 'n')::int
    loop
      v_bs := v_bs || v_slots.slot; v_bside := v_bside || v_slots.side;
      v_opp := v_opp || case when v_slots.opp ? 'group' then (v_slots.opp ->> 'group')::uuid end;
    end loop;
    if cardinality(v_bs) > 0 then
      select array_agg(team_id order by k), array_agg(group_id order by k) into v_best, v_bgrp from (
        select st.team_id, st.group_id, row_number() over (order by
                 st.points::numeric / nullif(st.played, 0) desc nulls last, st.round_diff::numeric / nullif(st.played, 0) desc nulls last,
                 st.rounds_for::numeric / nullif(st.played, 0) desc nulls last, lower(t.name)) as k
        from public.standings st join public.teams t on t.id = st.team_id
        where st.tournament_id = p_tournament
          and st.rank = (select (coalesce(src_a ->> 'best', src_b ->> 'best'))::int from public.bracket_slots
                         where id = v_bs[1])) r
      where k <= cardinality(v_bs);
      -- Un repêché ne rencontre pas une équipe de sa poule : échanges deux à deux tant que ça améliore.
      loop
        v_changed := false;
        for i in 1 .. coalesce(cardinality(v_best), 0) loop
          for j in i + 1 .. cardinality(v_best) loop
            if (v_bgrp[i] = v_opp[i] or v_bgrp[j] = v_opp[j])
               and v_bgrp[j] is distinct from v_opp[i] and v_bgrp[i] is distinct from v_opp[j] then
              v_tmp := v_best[i]; v_best[i] := v_best[j]; v_best[j] := v_tmp;
              v_tmp := v_bgrp[i]; v_bgrp[i] := v_bgrp[j]; v_bgrp[j] := v_tmp; v_changed := true;
            end if;
          end loop;
        end loop;
        exit when not v_changed;
      end loop;
    end if;
  end if;

  for s in
    select b.*, m.team_a_id, m.team_b_id from public.bracket_slots b join public.matches m on m.id = b.match_id
    where b.tournament_id = p_tournament and (b.src_a is not null or b.src_b is not null) and not m.is_bye
  loop
    v_wants := '{}';
    foreach v_side in array array['a', 'b']::char[] loop
      v_src := case v_side when 'a' then s.src_a else s.src_b end;
      v_want := case v_side when 'a' then s.team_a_id else s.team_b_id end; -- côté sans origine : inchangé
      if v_src ? 'group' then
        v_want := null;
        if private.group_finished((v_src ->> 'group')::uuid) then
          select team_id into v_want from public.standings where group_id = (v_src ->> 'group')::uuid and rank = (v_src ->> 'rank')::int;
        end if;
      elsif v_src ? 'best' then
        v_want := null;
        if v_all then
          for i in 1 .. cardinality(v_bs) loop
            if v_bs[i] = s.id and v_bside[i] = v_side then v_want := v_best[i]; end if;
          end loop;
        end if;
      end if;
      v_wants := v_wants || v_want;
    end loop;
    continue when v_wants[1] is not distinct from s.team_a_id and v_wants[2] is not distinct from s.team_b_id;
    if private.match_started(s.match_id) then
      v_key := coalesce(v_wants[1]::text, '-') || ':' || coalesce(v_wants[2]::text, '-');
      if s.alert is distinct from v_key then -- une alerte par changement, pas à chaque recalcul
        update public.bracket_slots set alert = v_key where id = s.id;
        perform private.notify_admins('bracket', 'Arbre des playoffs : classement de poule modifié',
          private.match_label(s.match_id) || ' a déjà commencé alors que le classement des poules a changé (il devrait opposer '
          || coalesce((select name from public.teams where id = v_wants[1]), 'une équipe à déterminer') || ' et '
          || coalesce((select name from public.teams where id = v_wants[2]), 'une équipe à déterminer') || '). Vérifiez et corrigez l''arbre.',
          '/admin/playoffs', s.match_id);
      end if;
    else
      -- Côtés vidés d'abord : un échange 1er / 2e ne met jamais la même équipe des deux côtés.
      if v_wants[1] is distinct from s.team_a_id then perform private.place_in_slot(s.id, 'a', null); end if;
      if v_wants[2] is distinct from s.team_b_id then perform private.place_in_slot(s.id, 'b', null); end if;
      perform private.place_in_slot(s.id, 'a', v_wants[1]);
      perform private.place_in_slot(s.id, 'b', v_wants[2]);
      update public.bracket_slots set alert = null where id = s.id and alert is not null;
      perform private.notify_team(x, false, 'playoffs', 'Qualifiés pour les playoffs',
        'Votre équipe rejoint l''arbre : ' || private.match_label(s.match_id) || '.', '/playoffs')
      from unnest(v_wants) x where x is not null and x is distinct from s.team_a_id and x is distinct from s.team_b_id;
    end if;
  end loop;

  if v_all then
    -- Case restée vide (ex. pas assez de 3es) : l'autre équipe passe le tour.
    for s in
      select b.id, b.match_id, m.team_a_id, m.team_b_id from public.bracket_slots b join public.matches m on m.id = b.match_id
      where b.tournament_id = p_tournament and (b.src_a is not null or b.src_b is not null) and not m.is_bye
        and (m.team_a_id is null) <> (m.team_b_id is null) and not private.match_started(m.id)
    loop
      update public.matches set is_bye = true, status = 'completed', winner_id = coalesce(s.team_a_id, s.team_b_id),
        completed_at = now() where id = s.match_id;
      perform private.advance_bracket(s.match_id);
    end loop;
    update public.tournaments set phase = 'playoffs' where id = p_tournament and phase = 'groups';
  end if;
end $$;

-- Déclencheurs différés (fin de transaction, classements à jour) : classement recalculé, litige ouvert ou levé.
create function private.fill_bracket_trigger() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.fill_bracket(new.tournament_id);
  return null;
end $$;
create constraint trigger fill_bracket_standings after insert on public.standings
  deferrable initially deferred for each row execute function private.fill_bracket_trigger();
create constraint trigger fill_bracket_matches after update of status on public.matches
  deferrable initially deferred for each row when (new.phase = 'groups' and new.status is distinct from old.status)
  execute function private.fill_bracket_trigger();

-- Tirage validé : poules, matchs de poule et arbre (cases à remplir).
create or replace function private.create_groups(p_tournament uuid, p_groups jsonb) returns void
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
  perform private.build_auto_bracket(p_tournament);
  -- Les matchs existent ; ils se jouent quand l'administration lance la compétition.
  update public.tournaments set phase = 'groups', status = 'preparation' where id = p_tournament;
  perform private.notify_team(r.team_id, false, 'groups', 'Tirage au sort validé',
    'Découvrez votre poule et l''arbre des playoffs. Les matchs se planifient dès le lancement de la compétition par l''administration.', '/poules')
  from public.tournament_registrations r where r.tournament_id = p_tournament and r.status = 'approved';
end $$;

-- Administration : créer l'arbre automatique (édition dont les poules existent déjà, ou après réinitialisation).
create function public.admin_auto_bracket(p_tournament uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin();
begin
  perform private.require_open_edition(p_tournament);
  if not exists (select 1 from public.groups where tournament_id = p_tournament) then
    raise exception 'Pas de poules : créez l''arbre à la main (qualifiés et ordre).';
  end if;
  if exists (select 1 from public.bracket_slots where tournament_id = p_tournament) then
    raise exception 'L''arbre existe déjà.';
  end if;
  perform private.build_auto_bracket(p_tournament);
  perform private.fill_bracket(p_tournament);
  perform private.audit('bracket.auto', 'tournament', p_tournament, p_tournament);
end $$;

-- Arbre manuel : refusé s'il existe déjà (créé au tirage) ; réinitialisation possible dès qu'il existe.
create or replace function public.admin_reset_bracket(p_tournament uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin();
begin
  if not exists (select 1 from public.bracket_slots where tournament_id = p_tournament) then
    raise exception 'Aucun arbre à réinitialiser.';
  end if;
  if exists (select 1 from public.matches m where m.tournament_id = p_tournament and m.phase = 'playoffs' and not m.is_bye
             and (m.status in ('result_pending', 'completed', 'forfeit', 'disputed')
                  or exists (select 1 from public.match_results r where r.match_id = m.id))) then
    raise exception 'Des résultats existent déjà dans l''arbre : réinitialisation impossible.';
  end if;
  delete from public.matches where tournament_id = p_tournament and phase = 'playoffs';
  delete from public.tournament_rounds where tournament_id = p_tournament and phase = 'playoffs';
  update public.tournaments set
    phase = case when exists (select 1 from public.groups where tournament_id = p_tournament) then 'groups'::public.tournament_phase end,
    status = case when exists (select 1 from public.groups where tournament_id = p_tournament)
                  then (case when status = 'in_progress' then 'in_progress' else 'preparation' end)::public.tournament_status
                  else 'preparation'::public.tournament_status end,
    champion_team_id = null
  where id = p_tournament;
  perform private.audit('bracket.reset', 'tournament', p_tournament, p_tournament);
end $$;

-- Poules réinitialisées : l'arbre créé au tirage part avec elles.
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
  delete from public.matches where tournament_id = p_tournament and phase in ('groups', 'playoffs');
  delete from public.groups where tournament_id = p_tournament;
  delete from public.tournament_rounds where tournament_id = p_tournament;
  update public.tournaments set phase = null, status = 'preparation' where id = p_tournament;
  update public.draws set validated_at = null where tournament_id = p_tournament;
  perform private.audit('groups.reset', 'tournament', p_tournament, p_tournament);
end $$;

-- Arbre manuel (sans poules, ou après réinitialisation de l'arbre automatique) : refusé si un arbre existe.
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
  if exists (select 1 from public.bracket_slots where tournament_id = p_tournament) then
    raise exception 'L''arbre existe déjà : réinitialisez-le d''abord pour le refaire à la main.';
  end if;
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
