-- =============================================================================
-- API d'administration. Chaque fonction commence par private.require_admin().
-- =============================================================================

-- Convertit une heure de Paris « AAAA-MM-JJTHH:MI » (texte) en instant ; vide = null.
create or replace function private.paris_ts(p text) returns timestamptz
language plpgsql stable set search_path = '' as $$
begin
  if p is null or btrim(p) = '' then return null; end if;
  return (p::timestamp) at time zone 'Europe/Paris';
exception when others then
  raise exception 'Date invalide : %.', p;
end $$;

-- --------------------------------------------------------------------------
-- Tournoi et paramètres
-- --------------------------------------------------------------------------
create or replace function public.admin_create_tournament(p_name text, p_slug text, p_tagline text default '', p_description text default '')
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_id uuid;
begin
  begin
    insert into public.tournaments (name, slug, tagline, description)
    values (btrim(p_name), lower(btrim(p_slug)), btrim(coalesce(p_tagline, '')), btrim(coalesce(p_description, '')))
    returning id into v_id;
  exception
    when unique_violation then raise exception 'Cet identifiant d''adresse (slug) est déjà utilisé.';
    when check_violation then raise exception 'Nom (3 à 80 caractères) ou slug (lettres minuscules, chiffres, tirets) invalide.';
  end;
  insert into public.tournament_settings (tournament_id) values (v_id);
  insert into public.rules (tournament_id, sections, created_by, updated_by) values (v_id, private.default_rules(), v_uid, v_uid);
  perform private.audit('tournament.create', 'tournament', v_id, v_id, jsonb_build_object('name', p_name));
  return v_id;
end $$;

create or replace function public.admin_update_tournament(p_tournament uuid, p_name text, p_tagline text, p_description text,
  p_registration_opens_at text, p_registration_closes_at text, p_starts_at text, p_ends_at text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_old public.tournaments;
begin
  select * into v_old from public.tournaments where id = p_tournament;
  if not found then raise exception 'Tournoi introuvable.'; end if;
  begin
    update public.tournaments set name = btrim(p_name), tagline = btrim(coalesce(p_tagline, '')),
      description = btrim(coalesce(p_description, '')),
      registration_opens_at = private.paris_ts(p_registration_opens_at),
      registration_closes_at = private.paris_ts(p_registration_closes_at),
      starts_at = private.paris_ts(p_starts_at), ends_at = private.paris_ts(p_ends_at)
    where id = p_tournament;
  exception when check_violation then
    raise exception 'Nom (3 à 80 caractères), accroche (140) ou description (5000) invalide.';
  end;
  perform private.audit('tournament.update', 'tournament', p_tournament, p_tournament, to_jsonb(v_old) - 'updated_at');
end $$;

create or replace function public.admin_update_settings(p_tournament uuid, p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_t public.tournaments; v_old public.tournament_settings; v_g uuid;
begin
  select * into v_t from public.tournaments where id = p_tournament;
  select * into v_old from public.tournament_settings where tournament_id = p_tournament;
  if v_t.id is null then raise exception 'Tournoi introuvable.'; end if;
  if v_t.phase is not null and (
       (p ? 'group_format' and (p ->> 'group_format') <> v_old.group_format::text)
       or (p ? 'group_size' and (p ->> 'group_size')::int <> v_old.group_size)) then
    raise exception 'La phase de poules est lancée : son format ne peut plus être modifié.';
  end if;
  if v_t.phase = 'playoffs' and (
       (p ? 'playoff_format' and (p ->> 'playoff_format') <> v_old.playoff_format::text)
       or (p ? 'final_format' and (p ->> 'final_format') <> v_old.final_format::text)
       or (p ? 'third_place_match' and (p ->> 'third_place_match')::boolean <> v_old.third_place_match)
       or (p ? 'qualifiers_per_group' and (p ->> 'qualifiers_per_group')::int <> v_old.qualifiers_per_group)) then
    raise exception 'La phase finale est lancée : son format ne peut plus être modifié.';
  end if;
  begin
    update public.tournament_settings s set
      max_teams = case when p ? 'max_teams' then nullif(p ->> 'max_teams', '')::int else s.max_teams end,
      max_teams_per_agency = case when p ? 'max_teams_per_agency' then nullif(p ->> 'max_teams_per_agency', '')::int else s.max_teams_per_agency end,
      require_same_agency = coalesce((p ->> 'require_same_agency')::boolean, s.require_same_agency),
      max_substitutes = coalesce((p ->> 'max_substitutes')::int, s.max_substitutes),
      group_size = coalesce((p ->> 'group_size')::int, s.group_size),
      qualifiers_per_group = coalesce((p ->> 'qualifiers_per_group')::int, s.qualifiers_per_group),
      points_win = coalesce((p ->> 'points_win')::int, s.points_win),
      points_loss = coalesce((p ->> 'points_loss')::int, s.points_loss),
      group_format = coalesce((p ->> 'group_format')::public.match_format, s.group_format),
      playoff_format = coalesce((p ->> 'playoff_format')::public.match_format, s.playoff_format),
      final_format = coalesce((p ->> 'final_format')::public.match_format, s.final_format),
      third_place_match = coalesce((p ->> 'third_place_match')::boolean, s.third_place_match),
      forfeit_score = coalesce((p ->> 'forfeit_score')::int, s.forfeit_score),
      group_deadline = case when p ? 'group_deadline' then private.paris_ts(p ->> 'group_deadline') else s.group_deadline end,
      playoff_deadline = case when p ? 'playoff_deadline' then private.paris_ts(p ->> 'playoff_deadline') else s.playoff_deadline end
    where s.tournament_id = p_tournament;
  exception
    when check_violation then raise exception 'Une valeur est hors des limites autorisées.';
    when invalid_text_representation or invalid_parameter_value then raise exception 'Une valeur est invalide.';
  end;
  -- Les points ont pu changer : on recalcule les classements.
  for v_g in select id from public.groups where tournament_id = p_tournament loop
    perform private.refresh_group_standings(v_g);
  end loop;
  perform private.audit('settings.update', 'tournament', p_tournament, p_tournament,
    jsonb_build_object('before', to_jsonb(v_old) - 'updated_at', 'changes', p));
end $$;

create or replace function public.admin_set_tournament_status(p_tournament uuid, p_status public.tournament_status) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_t public.tournaments;
begin
  select * into v_t from public.tournaments where id = p_tournament for update;
  if not found then raise exception 'Tournoi introuvable.'; end if;
  if p_status = 'in_progress' and v_t.phase is null then
    raise exception 'Le tournoi démarre en générant les poules ou l''arbre éliminatoire.';
  end if;
  if p_status in ('upcoming', 'registration_open', 'registration_closed', 'preparation') and v_t.phase is not null then
    raise exception 'La compétition a commencé : réinitialisez d''abord les poules et l''arbre.';
  end if;
  if p_status = 'registration_open' and not exists (select 1 from public.rules where tournament_id = p_tournament and status = 'published') then
    raise exception 'Publiez d''abord le règlement : les capitaines doivent l''accepter pour s''inscrire.';
  end if;
  update public.tournaments set status = p_status where id = p_tournament;
  if p_status = 'registration_open' and v_t.status <> 'registration_open' then
    perform private.notify(p.id, 'announcement', 'Les inscriptions sont ouvertes',
      'Inscrivez votre équipe à ' || v_t.name || ' !', '/tournoi')
    from public.profiles p where p.is_active;
  end if;
  perform private.audit('tournament.status', 'tournament', p_tournament, p_tournament,
    jsonb_build_object('from', v_t.status, 'to', p_status));
end $$;

-- --------------------------------------------------------------------------
-- Inscriptions
-- --------------------------------------------------------------------------
create or replace function public.admin_decide_registration(p_registration uuid, p_approve boolean, p_note text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_r public.tournament_registrations; v_t public.tournaments; v_max int;
begin
  select * into v_r from public.tournament_registrations where id = p_registration for update;
  if not found then raise exception 'Inscription introuvable.'; end if;
  select * into v_t from public.tournaments where id = v_r.tournament_id;
  if v_t.phase is not null then raise exception 'La compétition a commencé : les inscriptions sont figées.'; end if;
  if p_approve then
    select max_teams into v_max from public.tournament_settings where tournament_id = v_r.tournament_id;
    if v_max is not null and v_r.status <> 'approved' and (select count(*) from public.tournament_registrations
        where tournament_id = v_r.tournament_id and status = 'approved') >= v_max then
      raise exception 'Nombre maximal d''équipes atteint (%) : augmentez la limite ou refusez une inscription.', v_max;
    end if;
  elsif char_length(btrim(coalesce(p_note, ''))) < 3 then
    raise exception 'Indiquez le motif du refus.';
  end if;
  update public.tournament_registrations set
    status = case when p_approve then 'approved'::public.registration_status else 'rejected'::public.registration_status end,
    note = nullif(left(btrim(coalesce(p_note, '')), 500), ''), decided_at = now(), decided_by = v_uid
  where id = p_registration;
  perform private.notify_team(v_r.team_id, false, 'registration',
    case when p_approve then 'Inscription validée' else 'Inscription refusée' end,
    case when p_approve then 'Votre équipe participe à ' || v_t.name || ' !'
         else 'Motif : ' || btrim(p_note) end, '/tournoi');
  perform private.audit(case when p_approve then 'registration.approve' else 'registration.reject' end,
    'registration', p_registration, v_r.tournament_id, jsonb_build_object('team_id', v_r.team_id, 'note', p_note));
end $$;

create or replace function public.admin_add_registration(p_tournament uuid, p_team uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_id uuid;
begin
  if (select phase from public.tournaments where id = p_tournament) is not null then
    raise exception 'La compétition a commencé : les inscriptions sont figées.';
  end if;
  if not exists (select 1 from public.teams where id = p_team) then raise exception 'Équipe introuvable.'; end if;
  insert into public.tournament_registrations (tournament_id, team_id, status, registered_by, decided_at, decided_by)
  values (p_tournament, p_team, 'approved', v_uid, now(), v_uid)
  on conflict (tournament_id, team_id) do update set status = 'approved', decided_at = now(), decided_by = v_uid, note = null
  returning id into v_id;
  perform private.notify_team(p_team, false, 'registration', 'Inscription validée', 'L''administration a inscrit votre équipe au tournoi.', '/tournoi');
  perform private.audit('registration.admin_add', 'registration', v_id, p_tournament, jsonb_build_object('team_id', p_team));
  return v_id;
end $$;

-- Désinscription. Pendant la compétition, les matchs restants de l'équipe sont perdus par forfait.
create or replace function public.admin_remove_registration(p_registration uuid, p_reason text) returns int
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_r public.tournament_registrations; v_m uuid; v_n int := 0;
begin
  select * into v_r from public.tournament_registrations where id = p_registration for update;
  if not found then raise exception 'Inscription introuvable.'; end if;
  if char_length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'Indiquez le motif.'; end if;
  update public.tournament_registrations set status = 'withdrawn', note = left(btrim(p_reason), 500), decided_at = now(), decided_by = v_uid
  where id = p_registration;
  for v_m in
    select id from public.matches
    where tournament_id = v_r.tournament_id and v_r.team_id in (team_a_id, team_b_id)
      and team_a_id is not null and team_b_id is not null and status not in ('completed', 'forfeit')
    order by created_at
  loop
    perform private.forfeit_match(v_m, v_r.team_id);
    v_n := v_n + 1;
  end loop;
  perform private.notify_team(v_r.team_id, false, 'registration', 'Équipe retirée du tournoi', 'Motif : ' || btrim(p_reason), '/tournoi');
  perform private.audit('registration.remove', 'registration', p_registration, v_r.tournament_id,
    jsonb_build_object('team_id', v_r.team_id, 'reason', p_reason, 'forfeits', v_n));
  return v_n;
end $$;

-- --------------------------------------------------------------------------
-- Joueurs, équipes, agences
-- --------------------------------------------------------------------------
create or replace function public.admin_list_players()
returns table (id uuid, steam_name text, agency_id uuid, role public.app_role, is_active boolean,
               first_name text, last_name text, steam_id64 text, email text, email_confirmed boolean,
               last_sign_in_at timestamptz, team_id uuid, created_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_admin();
  return query
    select p.id, p.steam_name, p.agency_id, p.role, p.is_active, pp.first_name, pp.last_name, pp.steam_id64,
           u.email::text, u.email_confirmed_at is not null, u.last_sign_in_at, tm.team_id, p.created_at
    from public.profiles p
    join auth.users u on u.id = p.id
    left join public.profile_private pp on pp.id = p.id
    left join public.team_members tm on tm.profile_id = p.id
    order by lower(p.steam_name);
end $$;

create or replace function public.admin_update_player(p_profile uuid, p_steam_name text, p_agency_id uuid,
                                           p_first_name text, p_last_name text, p_steam_id64 text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_old jsonb;
begin
  select to_jsonb(p) || to_jsonb(pp) into v_old from public.profiles p join public.profile_private pp on pp.id = p.id where p.id = p_profile;
  if v_old is null then raise exception 'Joueur introuvable.'; end if;
  p_steam_id64 := nullif(btrim(coalesce(p_steam_id64, '')), '');
  if char_length(btrim(coalesce(p_steam_name, ''))) not between 2 and 32 then raise exception 'Pseudonyme Steam invalide.'; end if;
  if p_steam_id64 is not null and p_steam_id64 !~ '^7656119[0-9]{10}$' then raise exception 'SteamID64 invalide.'; end if;
  update public.profiles set steam_name = btrim(p_steam_name), agency_id = p_agency_id where id = p_profile;
  update public.profile_private set first_name = left(btrim(coalesce(p_first_name, '')), 60),
    last_name = left(btrim(coalesce(p_last_name, '')), 60), steam_id64 = p_steam_id64 where id = p_profile;
  perform private.audit('player.update', 'profile', p_profile, null, jsonb_build_object('before', v_old - 'updated_at'));
end $$;

create or replace function public.admin_set_player_active(p_profile uuid, p_active boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin();
begin
  if p_profile = v_uid then raise exception 'Vous ne pouvez pas désactiver votre propre compte.'; end if;
  update public.profiles set is_active = p_active where id = p_profile;
  if not found then raise exception 'Joueur introuvable.'; end if;
  perform private.audit(case when p_active then 'player.activate' else 'player.deactivate' end, 'profile', p_profile);
end $$;

create or replace function public.admin_set_role(p_profile uuid, p_role public.app_role) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_old public.app_role;
begin
  select role into v_old from public.profiles where id = p_profile for update;
  if v_old is null then raise exception 'Joueur introuvable.'; end if;
  if v_old = 'admin' and p_role <> 'admin'
     and (select count(*) from public.profiles where role = 'admin' and is_active) <= 1 then
    raise exception 'Il doit rester au moins un administrateur.';
  end if;
  update public.profiles set role = p_role where id = p_profile;
  perform private.notify(p_profile, 'role', 'Rôle modifié',
    case when p_role = 'admin' then 'Vous êtes désormais administrateur du tournoi.' else 'Vos droits d''administration ont été retirés.' end, '/espace');
  perform private.audit('player.role', 'profile', p_profile, null, jsonb_build_object('from', v_old, 'to', p_role));
end $$;

create or replace function public.admin_upsert_agency(p_id uuid, p_name text, p_city text default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_id uuid;
begin
  begin
    if p_id is null then
      insert into public.agencies (name, city) values (btrim(p_name), nullif(btrim(coalesce(p_city, '')), '')) returning id into v_id;
    else
      update public.agencies set name = btrim(p_name), city = nullif(btrim(coalesce(p_city, '')), '') where id = p_id returning id into v_id;
      if v_id is null then raise exception 'Agence introuvable.'; end if;
    end if;
  exception
    when unique_violation then raise exception 'Cette agence existe déjà.';
    when check_violation then raise exception 'Le nom de l''agence doit faire entre 2 et 80 caractères.';
  end;
  perform private.audit(case when p_id is null then 'agency.create' else 'agency.update' end, 'agency', v_id, null, jsonb_build_object('name', p_name));
  return v_id;
end $$;

create or replace function public.admin_delete_agency(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin();
begin
  if exists (select 1 from public.profiles where agency_id = p_id) or exists (select 1 from public.teams where agency_id = p_id) then
    raise exception 'Cette agence est utilisée par des joueurs ou des équipes.';
  end if;
  delete from public.agencies where id = p_id;
  perform private.audit('agency.delete', 'agency', p_id);
end $$;

create or replace function public.admin_create_team(p_name text, p_tag text, p_agency_id uuid, p_captain uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_id uuid; v_clean record;
begin
  select * into v_clean from private.clean_team_fields(p_name, p_tag);
  if exists (select 1 from public.team_members where profile_id = p_captain) then
    raise exception 'Le capitaine choisi appartient déjà à une équipe.';
  end if;
  begin
    insert into public.teams (name, tag, agency_id, created_by) values (v_clean.p_name, v_clean.p_tag, p_agency_id, v_uid)
    returning id into v_id;
  exception when unique_violation then raise exception 'Ce nom d''équipe est déjà pris.';
  end;
  insert into public.team_invite_codes (team_id, code) values (v_id, private.new_invite_code());
  perform private.add_member(v_id, p_captain, 'starter'); -- devient capitaine (équipe sans capitaine)
  perform private.notify(p_captain, 'team_captain', 'Vous êtes capitaine',
    'L''administration vous a nommé capitaine de ' || v_clean.p_name || '.', '/espace/equipe', null, v_id);
  perform private.audit('team.admin_create', 'team', v_id, null, jsonb_build_object('name', v_clean.p_name, 'captain', p_captain));
  return v_id;
end $$;

create or replace function public.admin_update_team(p_team uuid, p_name text, p_tag text, p_agency_id uuid, p_logo_url text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_old public.teams; v_clean record;
begin
  select * into v_old from public.teams where id = p_team;
  if not found then raise exception 'Équipe introuvable.'; end if;
  select * into v_clean from private.clean_team_fields(p_name, p_tag);
  p_logo_url := nullif(btrim(coalesce(p_logo_url, '')), '');
  begin
    update public.teams set name = v_clean.p_name, tag = v_clean.p_tag, agency_id = p_agency_id, logo_url = p_logo_url where id = p_team;
  exception
    when unique_violation then raise exception 'Ce nom d''équipe est déjà pris.';
    when check_violation then raise exception 'Logo invalide (adresse https:// attendue).';
  end;
  perform private.audit('team.admin_update', 'team', p_team, null, jsonb_build_object('before', to_jsonb(v_old) - 'updated_at'));
end $$;

create or replace function public.admin_set_captain(p_team uuid, p_profile uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_old uuid;
begin
  select captain_id into v_old from public.teams where id = p_team;
  if not exists (select 1 from public.team_members where team_id = p_team and profile_id = p_profile) then
    raise exception 'Le capitaine doit faire partie de l''équipe.';
  end if;
  update public.teams set captain_id = p_profile where id = p_team;
  perform private.notify(p_profile, 'team_captain', 'Vous êtes capitaine',
    'L''administration vous a nommé capitaine de ' || private.team_name(p_team) || '.', '/espace/equipe', null, p_team);
  perform private.audit('team.admin_captain', 'team', p_team, null, jsonb_build_object('from', v_old, 'to', p_profile));
end $$;

create or replace function public.admin_add_member(p_team uuid, p_profile uuid, p_role public.member_role default null) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin();
begin
  if not exists (select 1 from public.teams where id = p_team) then raise exception 'Équipe introuvable.'; end if;
  perform private.add_member(p_team, p_profile, p_role);
  perform private.notify(p_profile, 'team_join', 'Ajouté à une équipe',
    'L''administration vous a ajouté à ' || private.team_name(p_team) || '.', '/espace/equipe', null, p_team);
  perform private.audit('team.admin_add_member', 'team', p_team, null, jsonb_build_object('profile_id', p_profile));
end $$;

create or replace function public.admin_remove_member(p_team uuid, p_profile uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin();
begin
  if not exists (select 1 from public.team_members where team_id = p_team and profile_id = p_profile) then
    raise exception 'Ce joueur ne fait pas partie de l''équipe.';
  end if;
  if exists (select 1 from public.teams where id = p_team and captain_id = p_profile)
     and exists (select 1 from public.team_members where team_id = p_team and profile_id <> p_profile) then
    raise exception 'Nommez d''abord un autre capitaine.';
  end if;
  perform private.remove_member(p_team, p_profile);
  perform private.notify(p_profile, 'team_removed', 'Retiré de l''équipe',
    'L''administration vous a retiré de ' || private.team_name(p_team) || '.', '/espace');
  perform private.audit('team.admin_remove_member', 'team', p_team, null, jsonb_build_object('profile_id', p_profile));
end $$;

create or replace function public.admin_delete_team(p_team uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_name text;
begin
  select name into v_name from public.teams where id = p_team;
  if v_name is null then raise exception 'Équipe introuvable.'; end if;
  if exists (select 1 from public.matches where p_team in (team_a_id, team_b_id)) or exists (select 1 from public.group_teams where team_id = p_team) then
    raise exception 'Cette équipe a déjà disputé des matchs : retirez-la du tournoi au lieu de la supprimer.';
  end if;
  perform private.notify_team(p_team, false, 'team_deleted', 'Équipe supprimée', 'L''administration a supprimé l''équipe ' || v_name || '.', '/espace');
  delete from public.teams where id = p_team;
  perform private.audit('team.delete', 'team', p_team, null, jsonb_build_object('name', v_name));
end $$;

-- --------------------------------------------------------------------------
-- Poules
-- p_groups = [{"name": "Poule A", "teams": ["uuid", ...]}, ...]
-- --------------------------------------------------------------------------
create or replace function public.admin_create_groups(p_tournament uuid, p_groups jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_admin(); v_t public.tournaments; v_g jsonb; v_pos int := 0; v_gid uuid;
  v_ids uuid[]; v_approved uuid[];
begin
  select * into v_t from public.tournaments where id = p_tournament for update;
  if not found then raise exception 'Tournoi introuvable.'; end if;
  if v_t.status not in ('registration_closed', 'preparation') then
    raise exception 'Clôturez d''abord les inscriptions (statut « Inscriptions fermées » ou « En préparation »).';
  end if;
  if v_t.phase is not null then raise exception 'Les poules ou l''arbre existent déjà.'; end if;
  select coalesce(array_agg(team_id), '{}') into v_approved from public.tournament_registrations
  where tournament_id = p_tournament and status = 'approved';
  if coalesce(array_length(v_approved, 1), 0) < 2 then raise exception 'Il faut au moins 2 équipes validées.'; end if;
  if jsonb_typeof(p_groups) <> 'array' or jsonb_array_length(p_groups) = 0 then raise exception 'Aucune poule fournie.'; end if;

  select coalesce(array_agg(private.try_uuid(x)), '{}') into v_ids
  from jsonb_array_elements(p_groups) g, jsonb_array_elements_text(g -> 'teams') x;
  if array_length(v_ids, 1) <> (select count(distinct x) from unnest(v_ids) x) then
    raise exception 'Une équipe apparaît dans plusieurs poules.';
  end if;
  if exists (select 1 from unnest(v_ids) x where x is null or not x = any (v_approved))
     or exists (select 1 from unnest(v_approved) a where not a = any (v_ids)) then
    raise exception 'Chaque équipe validée doit figurer dans exactement une poule.';
  end if;

  for v_g in select value from jsonb_array_elements(p_groups) loop
    v_pos := v_pos + 1;
    if jsonb_array_length(coalesce(v_g -> 'teams', '[]'::jsonb)) < 2 then
      raise exception 'Chaque poule doit contenir au moins 2 équipes.';
    end if;
    insert into public.groups (tournament_id, name, position)
    values (p_tournament, coalesce(nullif(left(btrim(v_g ->> 'name'), 30), ''), 'Poule ' || chr(64 + v_pos)), v_pos)
    returning id into v_gid;
    insert into public.group_teams (group_id, team_id, tournament_id)
    select v_gid, x::uuid, p_tournament from jsonb_array_elements_text(v_g -> 'teams') x;
    perform private.create_group_matches(v_gid);
  end loop;

  update public.tournaments set phase = 'groups', status = 'in_progress' where id = p_tournament;
  perform private.notify_team(r.team_id, false, 'groups', 'Les poules sont publiées',
    'Découvrez votre poule et proposez vos créneaux à vos adversaires.', '/poules')
  from public.tournament_registrations r where r.tournament_id = p_tournament and r.status = 'approved';
  perform private.audit('groups.create', 'tournament', p_tournament, p_tournament, jsonb_build_object('groups', p_groups));
end $$;

create or replace function private.group_has_results(p_group uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.matches m where m.group_id = p_group
                 and (m.status in ('result_pending', 'completed', 'forfeit', 'disputed')
                      or exists (select 1 from public.match_results r where r.match_id = m.id)));
$$;

create or replace function public.admin_move_group_team(p_team uuid, p_group uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_from uuid; v_t uuid;
begin
  select gt.group_id, gt.tournament_id into v_from, v_t from public.group_teams gt
  join public.groups g on g.id = gt.group_id where gt.team_id = p_team and g.tournament_id = (select tournament_id from public.groups where id = p_group);
  if v_from is null then raise exception 'Cette équipe n''est dans aucune poule de ce tournoi.'; end if;
  if v_from = p_group then return; end if;
  if private.group_has_results(v_from) or private.group_has_results(p_group) then
    raise exception 'Des résultats existent déjà dans ces poules : déplacement impossible.';
  end if;
  if (select count(*) from public.group_teams where group_id = v_from) <= 2 then
    raise exception 'La poule d''origine doit garder au moins 2 équipes.';
  end if;
  update public.group_teams set group_id = p_group, tiebreak = null where group_id = v_from and team_id = p_team;
  delete from public.matches where group_id in (v_from, p_group);
  perform private.create_group_matches(v_from);
  perform private.create_group_matches(p_group);
  perform private.audit('groups.move', 'team', p_team, v_t, jsonb_build_object('from', v_from, 'to', p_group));
end $$;

create or replace function public.admin_set_tiebreak(p_group uuid, p_team uuid, p_tiebreak int) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin();
begin
  update public.group_teams set tiebreak = p_tiebreak where group_id = p_group and team_id = p_team;
  if not found then raise exception 'Équipe absente de cette poule.'; end if;
  perform private.refresh_group_standings(p_group);
  perform private.audit('groups.tiebreak', 'team', p_team, (select tournament_id from public.groups where id = p_group),
    jsonb_build_object('group_id', p_group, 'tiebreak', p_tiebreak));
end $$;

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
  perform private.audit('groups.reset', 'tournament', p_tournament, p_tournament);
end $$;

-- --------------------------------------------------------------------------
-- Arbre éliminatoire. p_seeds = équipes qualifiées dans l'ordre des têtes de série.
-- Tableau = puissance de 2 supérieure ; les meilleures têtes de série sont exemptées (BYE).
-- --------------------------------------------------------------------------
create or replace function public.admin_create_bracket(p_tournament uuid, p_seeds uuid[], p_force boolean default false) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_admin(); v_t public.tournaments; v_s public.tournament_settings;
  v_n int := coalesce(array_length(p_seeds, 1), 0); v_size int := 2; v_rounds int := 1; v_left int;
  v_order int[]; v_round uuid; v_match uuid; v_third uuid; v_a uuid; v_b uuid; v_sa int; v_sb int; v_bye record;
begin
  select * into v_t from public.tournaments where id = p_tournament for update;
  if not found then raise exception 'Tournoi introuvable.'; end if;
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

  -- Liens vainqueur → tour suivant
  update public.bracket_slots s set next_slot_id = n.id, next_side = case when s.position % 2 = 0 then 'a' else 'b' end
  from public.tournament_rounds r1, public.tournament_rounds r2, public.bracket_slots n
  where s.round_id = r1.id and r1.tournament_id = p_tournament and r1.phase = 'playoffs'
    and r2.tournament_id = p_tournament and r2.phase = 'playoffs' and r2.number = r1.number + 1
    and n.round_id = r2.id and n.position = s.position / 2 and not n.is_third_place;

  -- Petite finale : perdants des demi-finales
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

  update public.tournaments set phase = 'playoffs', status = 'in_progress' where id = p_tournament;

  -- Les exemptés passent directement au tour suivant
  for v_bye in select m.id from public.matches m where m.tournament_id = p_tournament and m.phase = 'playoffs' and m.is_bye loop
    perform private.advance_bracket(v_bye.id);
  end loop;

  perform private.notify_team(x, false, 'playoffs', 'Qualifiés pour la phase finale !',
    'Votre équipe est qualifiée. Consultez l''arbre et préparez votre prochain match.', '/playoffs')
  from unnest(p_seeds) x;
  perform private.audit('bracket.create', 'tournament', p_tournament, p_tournament, jsonb_build_object('seeds', p_seeds, 'size', v_size));
end $$;

create or replace function public.admin_reset_bracket(p_tournament uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin();
begin
  if (select phase from public.tournaments where id = p_tournament) is distinct from 'playoffs' then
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
    status = case when exists (select 1 from public.groups where tournament_id = p_tournament) then 'in_progress'::public.tournament_status
                  else 'preparation'::public.tournament_status end,
    champion_team_id = null
  where id = p_tournament;
  perform private.audit('bracket.reset', 'tournament', p_tournament, p_tournament);
end $$;

-- --------------------------------------------------------------------------
-- Matchs, résultats, litiges
-- --------------------------------------------------------------------------
create or replace function public.admin_set_round_deadline(p_round uuid, p_deadline_local text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin();
begin
  update public.tournament_rounds set deadline = private.paris_ts(p_deadline_local) where id = p_round;
  if not found then raise exception 'Tour introuvable.'; end if;
  perform private.audit('round.deadline', 'round', p_round, (select tournament_id from public.tournament_rounds where id = p_round),
    jsonb_build_object('deadline', p_deadline_local));
end $$;

create or replace function public.admin_set_match_schedule(p_match uuid, p_slot_local text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_m public.matches; v_slot timestamptz := private.paris_ts(p_slot_local);
begin
  select * into v_m from public.matches where id = p_match for update;
  if not found then raise exception 'Match introuvable.'; end if;
  if v_m.status in ('completed', 'forfeit') then raise exception 'Ce match est terminé.'; end if;
  if v_m.team_a_id is null or v_m.team_b_id is null then raise exception 'Les deux équipes ne sont pas encore connues.'; end if;
  update public.matches set scheduled_at = v_slot,
    status = case when status in ('result_pending', 'disputed') then status
                  when v_slot is null then 'to_schedule'::public.match_status else 'scheduled'::public.match_status end
  where id = p_match;
  update public.match_scheduling_proposals set status = 'superseded', responded_at = now(), responded_by = v_uid
  where match_id = p_match and status = 'pending';
  perform private.notify_team(t, true, 'schedule', 'Date fixée par l''administration',
    private.match_label(p_match) || coalesce(' : ' || private.paris(v_slot), ' : date annulée, à replanifier') || '.', '/matchs/' || p_match, p_match)
  from unnest(array[v_m.team_a_id, v_m.team_b_id]) t;
  perform private.audit('match.admin_schedule', 'match', p_match, v_m.tournament_id,
    jsonb_build_object('from', v_m.scheduled_at, 'to', v_slot));
end $$;

create or replace function public.admin_set_match_status(p_match uuid, p_status public.match_status) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_m public.matches;
begin
  select * into v_m from public.matches where id = p_match for update;
  if not found then raise exception 'Match introuvable.'; end if;
  if p_status in ('completed', 'forfeit', 'result_pending') then
    raise exception 'Utilisez la saisie du résultat ou le forfait.';
  end if;
  if v_m.status in ('completed', 'forfeit') then raise exception 'Ce match est terminé : corrigez son résultat si besoin.'; end if;
  if p_status = 'scheduled' and v_m.scheduled_at is null then raise exception 'Fixez d''abord une date.'; end if;
  update public.matches set status = p_status,
    previous_status = case when p_status = 'disputed' then v_m.status end,
    scheduled_at = case when p_status in ('to_schedule', 'postponed') then null else scheduled_at end
  where id = p_match;
  if v_m.status = 'result_pending' then
    update public.match_results set status = 'superseded' where match_id = p_match and status = 'pending';
  end if;
  perform private.audit('match.admin_status', 'match', p_match, v_m.tournament_id, jsonb_build_object('from', v_m.status, 'to', p_status));
end $$;

create or replace function private.close_disputes(p_match uuid, p_resolution text) returns void
language sql security definer set search_path = '' as $$
  update public.match_disputes set status = 'resolved', resolution = p_resolution, resolved_at = now(),
    resolved_by = (select id from public.profiles where id = auth.uid())
  where match_id = p_match and status = 'open';
$$;

create or replace function public.admin_set_result(p_match uuid, p_maps jsonb, p_note text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_m public.matches;
begin
  select * into v_m from public.matches where id = p_match for update;
  if not found then raise exception 'Match introuvable.'; end if;
  if v_m.is_bye then raise exception 'Une exemption n''a pas de résultat.'; end if;
  perform private.finalize_match(p_match, p_maps, false);
  perform private.close_disputes(p_match, coalesce(nullif(btrim(p_note), ''), 'Résultat fixé par l''administration.'));
  perform private.audit('result.admin_set', 'match', p_match, v_m.tournament_id,
    jsonb_build_object('before', jsonb_build_object('status', v_m.status, 'score_a', v_m.score_a, 'score_b', v_m.score_b, 'maps', v_m.maps),
                       'maps', p_maps, 'note', p_note));
end $$;

create or replace function public.admin_forfeit(p_match uuid, p_forfeiting_team uuid, p_note text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_m public.matches;
begin
  select * into v_m from public.matches where id = p_match for update;
  if not found then raise exception 'Match introuvable.'; end if;
  if v_m.is_bye then raise exception 'Une exemption n''a pas de résultat.'; end if;
  perform private.forfeit_match(p_match, p_forfeiting_team);
  perform private.close_disputes(p_match, coalesce(nullif(btrim(p_note), ''), 'Forfait prononcé par l''administration.'));
  perform private.audit('match.forfeit', 'match', p_match, v_m.tournament_id,
    jsonb_build_object('forfeiting_team', p_forfeiting_team, 'note', p_note, 'before_status', v_m.status));
end $$;

create or replace function public.admin_resolve_dispute(p_dispute uuid, p_accept boolean, p_resolution text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_d public.match_disputes; v_m public.matches;
begin
  select * into v_d from public.match_disputes where id = p_dispute for update;
  if not found then raise exception 'Litige introuvable.'; end if;
  if v_d.status <> 'open' then raise exception 'Ce litige est déjà clos.'; end if;
  if char_length(btrim(coalesce(p_resolution, ''))) < 3 then raise exception 'Expliquez la décision.'; end if;
  update public.match_disputes set status = case when p_accept then 'resolved'::public.dispute_status else 'rejected'::public.dispute_status end,
    resolution = left(btrim(p_resolution), 2000), resolved_by = v_uid, resolved_at = now() where id = p_dispute;
  select * into v_m from public.matches where id = v_d.match_id for update;
  if v_m.status = 'disputed' and not exists (select 1 from public.match_disputes where match_id = v_m.id and status = 'open') then
    update public.matches set status = private.resting_status(v_m.id), previous_status = null where id = v_m.id;
  end if;
  perform private.notify_team(t, true, 'dispute_closed', 'Décision de l''administration',
    private.match_label(v_m.id) || ' : ' || left(btrim(p_resolution), 300), '/matchs/' || v_m.id, v_m.id)
  from unnest(array[v_m.team_a_id, v_m.team_b_id]) t where t is not null;
  perform private.audit('dispute.close', 'match', v_m.id, v_m.tournament_id,
    jsonb_build_object('dispute_id', p_dispute, 'accepted', p_accept, 'resolution', p_resolution));
end $$;

-- --------------------------------------------------------------------------
-- Règlement
-- p_sections = [{"key": "general", "title": "...", "body": "..."}]
-- --------------------------------------------------------------------------
create or replace function public.admin_save_rules(p_tournament uuid, p_sections jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_id uuid; v_sec jsonb;
begin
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

create or replace function public.admin_publish_rules(p_tournament uuid) returns int
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_id uuid; v_version int;
begin
  select id into v_id from public.rules where tournament_id = p_tournament and status = 'draft' for update;
  if v_id is null then raise exception 'Aucun brouillon à publier : enregistrez d''abord vos modifications.'; end if;
  select coalesce(max(version), 0) + 1 into v_version from public.rules where tournament_id = p_tournament and status = 'published';
  update public.rules set status = 'published', version = v_version, published_at = now(), updated_by = v_uid where id = v_id;
  perform private.notify(p.id, 'rules', 'Règlement mis à jour', 'La version ' || v_version || ' du règlement est en ligne.', '/reglement')
  from public.profiles p where p.is_active;
  perform private.audit('rules.publish', 'rules', v_id, p_tournament, jsonb_build_object('version', v_version));
  return v_version;
end $$;

-- --------------------------------------------------------------------------
-- Notifications manuelles. p_audience : all | team | captain | match
-- --------------------------------------------------------------------------
create or replace function public.admin_send_notification(p_audience text, p_target uuid, p_title text, p_body text, p_link text default null)
returns int language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_n int; v_link text := nullif(btrim(coalesce(p_link, '')), '');
begin
  if char_length(btrim(coalesce(p_title, ''))) not between 1 and 140 then raise exception 'Le titre est obligatoire (140 caractères maximum).'; end if;
  if v_link is not null and v_link !~ '^/' then raise exception 'Le lien doit être une adresse interne commençant par « / ».'; end if;
  insert into public.notifications (user_id, kind, title, body, link, match_id, team_id, created_by)
  select distinct u, 'announcement', btrim(p_title), left(coalesce(p_body, ''), 2000), v_link,
         case when p_audience = 'match' then p_target end, case when p_audience in ('team', 'captain') then p_target end, v_uid
  from (
    select p.id as u from public.profiles p where p_audience = 'all' and p.is_active
    union all select tm.profile_id from public.team_members tm where p_audience = 'team' and tm.team_id = p_target
    union all select t.captain_id from public.teams t where p_audience = 'captain' and t.id = p_target
    union all select tm.profile_id from public.matches m join public.team_members tm on tm.team_id in (m.team_a_id, m.team_b_id)
              where p_audience = 'match' and m.id = p_target
  ) x where u is not null;
  get diagnostics v_n = row_count;
  if p_audience not in ('all', 'team', 'captain', 'match') then raise exception 'Destinataires inconnus.'; end if;
  perform private.audit('notification.send', 'notification', p_target, null,
    jsonb_build_object('audience', p_audience, 'title', p_title, 'count', v_n));
  return v_n;
end $$;
