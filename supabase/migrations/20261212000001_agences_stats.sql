-- =============================================================================
-- Addendum 2, §1 et §6 : référentiel des agences (informations complémentaires, désactivation)
-- et statistiques calculées uniquement sur des données enregistrées et validées.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Agences : informations facultatives, désactivation (plus proposée, rattachements existants conservés).
-- ---------------------------------------------------------------------------
alter table public.agencies
  add column info text check (info is null or char_length(info) <= 500),
  add column is_active boolean not null default true;

-- Une agence désactivée ne peut plus être choisie (inscription, profil, équipe, administration) ;
-- un joueur ou une équipe déjà rattaché la garde.
create function private.guard_agency_active() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.agency_id is not null
     and (tg_op = 'INSERT' or new.agency_id is distinct from old.agency_id)
     and exists (select 1 from public.agencies where id = new.agency_id and not is_active) then
    raise exception 'Cette agence est désactivée : choisissez-en une autre.';
  end if;
  return new;
end $$;
create trigger profiles_agency_active before insert or update of agency_id on public.profiles
  for each row execute function private.guard_agency_active();
create trigger teams_agency_active before insert or update of agency_id on public.teams
  for each row execute function private.guard_agency_active();

drop function public.admin_upsert_agency(uuid, text, text);
create function public.admin_upsert_agency(p_id uuid, p_name text, p_city text default null, p_info text default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_id uuid;
  v_city text := nullif(btrim(coalesce(p_city, '')), ''); v_info text := nullif(btrim(coalesce(p_info, '')), '');
begin
  begin
    if p_id is null then
      insert into public.agencies (name, city, info) values (btrim(p_name), v_city, v_info) returning id into v_id;
    else
      update public.agencies set name = btrim(p_name), city = v_city, info = v_info where id = p_id returning id into v_id;
      if v_id is null then raise exception 'Agence introuvable.'; end if;
    end if;
  exception
    when unique_violation then raise exception 'Cette agence existe déjà.';
    when check_violation then
      raise exception 'Nom de 2 à 80 caractères, ville de 80 caractères et informations de 500 caractères au plus.';
  end;
  perform private.audit(case when p_id is null then 'agency.create' else 'agency.update' end, 'agency', v_id, null,
    jsonb_build_object('name', p_name, 'city', v_city, 'info', v_info));
  return v_id;
end $$;

create function public.admin_set_agency_active(p_id uuid, p_active boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_name text;
begin
  update public.agencies set is_active = p_active where id = p_id and is_active <> p_active returning name into v_name;
  if v_name is null then
    raise exception '%', case when exists (select 1 from public.agencies where id = p_id)
      then case when p_active then 'Cette agence est déjà active.' else 'Cette agence est déjà désactivée.' end
      else 'Agence introuvable.' end;
  end if;
  perform private.audit(case when p_active then 'agency.activate' else 'agency.deactivate' end, 'agency', p_id, null,
    jsonb_build_object('name', v_name));
end $$;

-- ---------------------------------------------------------------------------
-- Statistiques par équipe et par édition, sur les seules données validées :
--   jouées / victoires / défaites = rencontres terminées sur le terrain (forfaits à part) ;
--   nuls = parties nulles confirmées ; départages = parties confirmées jouées après un nul ;
--   rounds = toutes les parties confirmées (nulles et départages compris) ;
--   finale disputée = finale de l'arbre terminée ; titre = champion de l'édition.
-- Lecture publique : les rencontres sont publiques, seules des sommes de résultats confirmés sortent.
-- ---------------------------------------------------------------------------
create function public.team_stats()
returns table (tournament_id uuid, team_id uuid, played int, wins int, losses int, draws int, tiebreaks int,
               rounds_won int, rounds_lost int, forfeit_wins int, forfeit_losses int, finalist boolean, champion boolean)
language sql stable security definer set search_path = '' as $$
  with part as (
    select m.tournament_id, m.id, x.team_id, x.team_id = m.team_a_id as is_a, m.status, m.is_forfeit, m.winner_id
    from public.matches m cross join lateral (values (m.team_a_id), (m.team_b_id)) x (team_id)
    where not m.is_bye and x.team_id is not null
  ), games as (
    select p.id, p.team_id,
      count(*) filter (where r.winner_id is null) as draws,
      count(*) filter (where r.game_no > 1) as tiebreaks,
      sum(case when p.is_a then r.rounds_a else r.rounds_b end) as rw,
      sum(case when p.is_a then r.rounds_b else r.rounds_a end) as rl
    from part p join public.match_results r on r.match_id = p.id and r.status = 'confirmed'
    group by p.id, p.team_id
  ), finals as (
    select m.tournament_id, m.team_a_id, m.team_b_id
    from public.bracket_slots s join public.matches m on m.id = s.match_id
    where s.next_slot_id is null and not s.is_third_place and m.status in ('completed', 'forfeit')
  )
  select p.tournament_id, p.team_id,
    count(*) filter (where p.status = 'completed')::int,
    count(*) filter (where p.status = 'completed' and p.winner_id = p.team_id)::int,
    count(*) filter (where p.status = 'completed' and p.winner_id <> p.team_id)::int,
    coalesce(sum(g.draws), 0)::int, coalesce(sum(g.tiebreaks), 0)::int,
    coalesce(sum(g.rw), 0)::int, coalesce(sum(g.rl), 0)::int,
    count(*) filter (where p.status = 'forfeit' and p.winner_id = p.team_id)::int,
    count(*) filter (where p.status = 'forfeit' and p.winner_id <> p.team_id)::int,
    exists (select 1 from finals f where f.tournament_id = p.tournament_id and p.team_id in (f.team_a_id, f.team_b_id)),
    exists (select 1 from public.tournaments t where t.id = p.tournament_id and t.champion_team_id = p.team_id)
  from part p left join games g on g.id = p.id and g.team_id = p.team_id
  group by p.tournament_id, p.team_id;
$$;

-- ---------------------------------------------------------------------------
-- Droits (identique aux migrations précédentes) ; les statistiques se lisent sans connexion.
-- ---------------------------------------------------------------------------
revoke execute on all functions in schema public from public, anon;
grant execute on all functions in schema public to authenticated;
grant execute on function public.is_admin(), public.site_notice(), public.suspended_players(uuid[]), public.team_stats() to anon;
revoke execute on function public.send_auth_email(jsonb) from authenticated;
revoke execute on all functions in schema private from public, anon, authenticated;
grant execute on function private.team_of(uuid), private.is_team_member(uuid), private.shares_team_with(uuid),
  private.is_match_participant(uuid), private.is_match_captain(uuid), private.try_uuid(text) to anon, authenticated;
