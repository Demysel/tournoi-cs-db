-- =============================================================================
-- Addendum 1/3 : super-administrateur, sessions d'administration de 12 h, éditions,
-- équipes rattachées à une édition, effectifs paramétrables, Steam, journal enrichi.
-- Les données existantes sont conservées et rattachées à l'édition en cours.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Rôles. Le plus ancien administrateur existant (le propriétaire du site) devient
-- super-administrateur : lui seul nomme ou retire les administrateurs.
-- ---------------------------------------------------------------------------
update public.profiles set role = 'superadmin'
where id = (select id from public.profiles where role = 'admin' order by created_at limit 1)
  and not exists (select 1 from public.profiles where role = 'superadmin');

-- Administrateur = rôle admin ou superadmin, compte actif ET session ouverte depuis moins de 12 h
-- (déconnexion plus rapide des sessions d'administration, sans double authentification).
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role in ('admin', 'superadmin') and is_active)
     and exists (select 1 from auth.sessions s
                 where s.id = private.try_uuid(auth.jwt() ->> 'session_id') and s.user_id = auth.uid()
                   and s.created_at > now() - interval '12 hours');
$$;

create or replace function private.require_admin() returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := private.require_user();
begin
  if not public.is_admin() then
    if exists (select 1 from public.profiles where id = v_uid and role in ('admin', 'superadmin')) then
      raise exception 'Session d''administration expirée (12 h) : déconnectez-vous puis reconnectez-vous.';
    end if;
    raise exception 'Action réservée à l''administration.';
  end if;
  return v_uid;
end $$;

create function private.require_superadmin() returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin();
begin
  if (select role from public.profiles where id = v_uid) <> 'superadmin' then
    raise exception 'Action réservée au super-administrateur.';
  end if;
  return v_uid;
end $$;

create or replace function private.notify_admins(p_kind text, p_title text, p_body text, p_link text, p_match uuid default null)
returns void language sql security definer set search_path = '' as $$
  insert into public.notifications (user_id, kind, title, body, link, match_id, created_by)
  select p.id, p_kind, left(p_title, 140), left(coalesce(p_body, ''), 2000), p_link, p_match,
         (select id from public.profiles where id = auth.uid())
  from public.profiles p where p.role in ('admin', 'superadmin') and p.is_active;
$$;

-- ---------------------------------------------------------------------------
-- Journal d'audit : utilisateur, action, objet, valeur avant, valeur après, commentaire,
-- et colonnes de filtre (équipe, match, joueur). Jamais modifiable ni supprimable.
-- ---------------------------------------------------------------------------
alter table public.audit_logs
  add column before jsonb,
  add column after jsonb,
  add column comment text,
  add column team_id uuid,
  add column match_id uuid,
  add column profile_id uuid;
create index audit_logs_team_idx on public.audit_logs (team_id, created_at desc) where team_id is not null;
create index audit_logs_match_idx on public.audit_logs (match_id, created_at desc) where match_id is not null;
create index audit_logs_profile_idx on public.audit_logs (profile_id, created_at desc) where profile_id is not null;
create index audit_logs_actor_idx on public.audit_logs (actor_id, created_at desc);
create index audit_logs_action_idx on public.audit_logs (action, created_at desc);

create function private.audit_immutable() returns trigger
language plpgsql set search_path = '' as $$
begin
  -- Seule exception : la mise à null automatique d'une référence (compte ou édition supprimés).
  if tg_op = 'UPDATE'
     and (to_jsonb(new) - 'actor_id' - 'tournament_id') = (to_jsonb(old) - 'actor_id' - 'tournament_id')
     and (new.actor_id is null or new.actor_id = old.actor_id)
     and (new.tournament_id is null or new.tournament_id = old.tournament_id) then
    return new;
  end if;
  raise exception 'Le journal d''audit ne peut être ni modifié ni supprimé.';
end $$;
create trigger audit_logs_immutable before update or delete on public.audit_logs
  for each row execute function private.audit_immutable();

-- ---------------------------------------------------------------------------
-- Éditions (table tournaments) : année, archivage, paramètres complets.
-- ---------------------------------------------------------------------------
alter table public.tournaments
  add column year int check (year is null or year between 2000 and 2100), -- éditions existantes : année à saisir
  add column archived_at timestamptz;
alter table public.tournaments alter column year set default (extract(year from now()))::int;

alter table public.tournament_settings
  add column group_count int check (group_count is null or group_count between 1 and 32),
  add column starters int not null default 5 check (starters between 1 and 10),
  add column min_players int not null default 5 check (min_players between 1 and 10),
  add column substitution_rules text not null default '' check (char_length(substitution_rules) <= 2000),
  add column roster_deadline timestamptz,
  add column response_hours int not null default 48 check (response_hours between 1 and 336),
  add column ranking_criteria text[] not null default '{wins,h2h,round_diff,rounds_for,tiebreak}'
    check (cardinality(ranking_criteria) between 1 and 6
           and ranking_criteria <@ '{points,wins,h2h,round_diff,rounds_for,tiebreak}'::text[]),
  add column map_pool text[] not null default '{}' check (cardinality(map_pool) <= 20),
  add column match_rules text not null default '' check (char_length(match_rules) <= 2000);

-- Édition courante : non archivée ; une édition en cours passe avant une édition à venir,
-- une édition terminée passe après toutes les autres.
create or replace function private.current_tournament() returns uuid
language sql stable security definer set search_path = '' as $$
  select id from public.tournaments
  order by archived_at is not null, status = 'finished', status = 'upcoming', created_at desc limit 1;
$$;

-- Une édition archivée se consulte mais ne se modifie plus.
create function private.require_open_edition(p_tournament uuid) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if exists (select 1 from public.tournaments where id = p_tournament and archived_at is not null) then
    raise exception 'Cette édition est archivée : elle se consulte mais ne se modifie plus.';
  end if;
end $$;

create function private.guard_archived() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    perform private.require_open_edition(old.tournament_id);
    return old;
  end if;
  perform private.require_open_edition(new.tournament_id);
  return new;
end $$;
create trigger matches_archived before insert or update or delete on public.matches
  for each row execute function private.guard_archived();
create trigger settings_archived before insert or update or delete on public.tournament_settings
  for each row execute function private.guard_archived();
create trigger groups_archived before insert or update or delete on public.groups
  for each row execute function private.guard_archived();
create trigger group_teams_archived before insert or update or delete on public.group_teams
  for each row execute function private.guard_archived();
create trigger standings_archived before insert or update or delete on public.standings
  for each row execute function private.guard_archived();
create trigger rounds_archived before insert or update or delete on public.tournament_rounds
  for each row execute function private.guard_archived();

-- ---------------------------------------------------------------------------
-- Équipes par édition : un joueur appartient à une seule équipe par édition, et
-- conserve son compte d'une édition à l'autre.
-- ---------------------------------------------------------------------------
alter table public.teams add column tournament_id uuid references public.tournaments (id) on delete cascade;
update public.teams t set tournament_id = coalesce(
  (select r.tournament_id from public.tournament_registrations r where r.team_id = t.id order by r.created_at desc limit 1),
  private.current_tournament());
alter table public.teams alter column tournament_id set not null; -- échoue (sans rien perdre) si une équipe n'a aucune édition
drop index public.teams_name_key;
create unique index teams_name_key on public.teams (tournament_id, lower(name));
create index teams_tournament_idx on public.teams (tournament_id);

alter table public.team_members add column tournament_id uuid references public.tournaments (id) on delete cascade;
update public.team_members tm set tournament_id = t.tournament_id from public.teams t where t.id = tm.team_id;
alter table public.team_members alter column tournament_id set not null;
alter table public.team_members drop constraint team_members_profile_id_key;
create unique index team_members_edition_key on public.team_members (tournament_id, profile_id);
create index team_members_profile_idx on public.team_members (profile_id);

create function private.member_edition() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.tournament_id := (select tournament_id from public.teams where id = new.team_id);
  return new;
end $$;
create trigger team_members_edition before insert or update of team_id on public.team_members
  for each row execute function private.member_edition();

-- Les appels existants passent leurs valeurs dans p_details : on les range dans les colonnes.
create or replace function private.audit(p_action text, p_entity_type text, p_entity_id uuid,
                              p_tournament uuid default null, p_details jsonb default '{}'::jsonb)
returns void language sql security definer set search_path = '' as $$
  insert into public.audit_logs (actor_id, action, entity_type, entity_id, tournament_id, details,
                                 before, after, comment, team_id, match_id, profile_id)
  select (select id from public.profiles where id = auth.uid()), p_action, p_entity_type, p_entity_id,
    coalesce(p_tournament, case p_entity_type
      when 'match' then (select tournament_id from public.matches where id = p_entity_id)
      when 'team' then (select tournament_id from public.teams where id = p_entity_id) end),
    d,
    coalesce(d -> 'before', d -> 'from'),
    coalesce(d -> 'after', d -> 'to',
             nullif(d - 'before' - 'from' - 'comment' - 'note' - 'reason' - 'resolution' - 'justification', '{}'::jsonb)),
    coalesce(d ->> 'comment', d ->> 'note', d ->> 'reason', d ->> 'resolution', d ->> 'justification'),
    case when p_entity_type = 'team' then p_entity_id else private.try_uuid(d ->> 'team_id') end,
    case when p_entity_type = 'match' then p_entity_id else private.try_uuid(d ->> 'match_id') end,
    case when p_entity_type = 'profile' then p_entity_id else private.try_uuid(d ->> 'profile_id') end
  from (select coalesce(p_details, '{}'::jsonb) as d) x;
$$;

-- Équipe du joueur dans l'édition courante.
create or replace function private.team_of(p_profile uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select team_id from public.team_members where profile_id = p_profile and tournament_id = private.current_tournament();
$$;

create function private.edition_closed(p_team uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.teams tm join public.tournaments t on t.id = tm.tournament_id
                 where tm.id = p_team and (t.status = 'finished' or t.archived_at is not null));
$$;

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
  return v_uid;
end $$;

-- Composition figée : inscriptions closes, date limite des effectifs passée ou édition terminée.
-- Ensuite, un changement passe par une demande validée par l'administration.
create or replace function private.team_locked(p_team uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.tournament_registrations r
    join public.tournaments t on t.id = r.tournament_id
    where r.team_id = p_team and r.status in ('pending', 'approved')
      and t.status in ('registration_closed', 'preparation', 'in_progress')
  ) or private.edition_closed(p_team) or exists (
    select 1 from public.teams tm join public.tournament_settings s on s.tournament_id = tm.tournament_id
    where tm.id = p_team and s.roster_deadline is not null and now() > s.roster_deadline
  );
$$;

create or replace function private.max_substitutes(p_team uuid) returns int
language sql stable security definer set search_path = '' as $$
  select s.max_substitutes from public.teams t join public.tournament_settings s on s.tournament_id = t.tournament_id
  where t.id = p_team;
$$;

create function private.starters(p_team uuid) returns int
language sql stable security definer set search_path = '' as $$
  select s.starters from public.teams t join public.tournament_settings s on s.tournament_id = t.tournament_id
  where t.id = p_team;
$$;

-- Ajoute un joueur (titulaire tant que le nombre de titulaires de l'édition n'est pas atteint).
create or replace function private.add_member(p_team uuid, p_profile uuid, p_role public.member_role default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_starters int; v_subs int; v_role public.member_role; v_edition uuid; v_max int := private.starters(p_team);
begin
  select tournament_id into v_edition from public.teams where id = p_team;
  perform private.require_open_edition(v_edition);
  if exists (select 1 from public.team_members where profile_id = p_profile and tournament_id = v_edition) then
    raise exception 'Ce joueur appartient déjà à une équipe de cette édition.';
  end if;
  if not exists (select 1 from public.profiles where id = p_profile and is_active) then
    raise exception 'Ce compte est introuvable ou désactivé.';
  end if;
  select count(*) filter (where role = 'starter'), count(*) filter (where role = 'substitute')
    into v_starters, v_subs from public.team_members where team_id = p_team;
  v_role := coalesce(p_role, case when v_starters < v_max then 'starter'::public.member_role else 'substitute'::public.member_role end);
  if v_role = 'starter' and v_starters >= v_max then
    raise exception 'L''équipe a déjà % titulaires.', v_max;
  end if;
  if v_role = 'substitute' and v_subs >= private.max_substitutes(p_team) then
    raise exception 'L''équipe est complète (% titulaires et % remplaçant(s) au maximum).', v_max, private.max_substitutes(p_team);
  end if;
  insert into public.team_members (team_id, profile_id, role) values (p_team, p_profile, v_role);
  update public.teams set captain_id = p_profile where id = p_team and captain_id is null;
  update public.team_invitations i set status = 'cancelled', responded_at = now()
  from public.teams t
  where i.profile_id = p_profile and i.status = 'pending' and i.team_id <> p_team
    and t.id = i.team_id and t.tournament_id = v_edition;
end $$;

-- ---------------------------------------------------------------------------
-- Création d'équipe : dans l'édition courante (ou celle indiquée), tant qu'elle accepte des équipes.
-- ---------------------------------------------------------------------------
drop function public.create_team(text, text, uuid);
create function public.create_team(p_name text, p_tag text default null, p_agency_id uuid default null, p_tournament uuid default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user(); v_t public.tournaments; v_id uuid; v_clean record;
begin
  select * into v_t from public.tournaments where id = coalesce(p_tournament, private.current_tournament());
  if v_t.id is null or v_t.archived_at is not null or v_t.status not in ('upcoming', 'registration_open') then
    raise exception 'Aucune édition n''accepte de nouvelles équipes pour le moment.';
  end if;
  if exists (select 1 from public.team_members where profile_id = v_uid and tournament_id = v_t.id) then
    raise exception 'Vous faites déjà partie d''une équipe pour cette édition.';
  end if;
  select * into v_clean from private.clean_team_fields(p_name, p_tag);
  if p_agency_id is not null and not exists (select 1 from public.agencies where id = p_agency_id) then
    raise exception 'Agence inconnue.';
  end if;
  begin
    insert into public.teams (name, tag, agency_id, captain_id, created_by, tournament_id)
    values (v_clean.p_name, v_clean.p_tag, coalesce(p_agency_id, (select agency_id from public.profiles where id = v_uid)),
            v_uid, v_uid, v_t.id)
    returning id into v_id;
  exception when unique_violation then
    raise exception 'Ce nom d''équipe est déjà pris pour cette édition.';
  end;
  insert into public.team_invite_codes (team_id, code) values (v_id, private.new_invite_code());
  insert into public.team_members (team_id, profile_id, role) values (v_id, v_uid, 'starter');
  update public.team_invitations i set status = 'cancelled', responded_at = now()
  from public.teams t where i.profile_id = v_uid and i.status = 'pending' and t.id = i.team_id and t.tournament_id = v_t.id;
  perform private.audit('team.create', 'team', v_id, v_t.id, jsonb_build_object('after', jsonb_build_object('name', v_clean.p_name, 'tag', v_clean.p_tag)));
  return v_id;
end $$;

drop function public.admin_create_team(text, text, uuid, uuid);
create function public.admin_create_team(p_name text, p_tag text, p_agency_id uuid, p_captain uuid, p_tournament uuid default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_t uuid := coalesce(p_tournament, private.current_tournament()); v_id uuid; v_clean record;
begin
  if v_t is null then raise exception 'Créez d''abord une édition.'; end if;
  perform private.require_open_edition(v_t);
  select * into v_clean from private.clean_team_fields(p_name, p_tag);
  if exists (select 1 from public.team_members where profile_id = p_captain and tournament_id = v_t) then
    raise exception 'Le capitaine choisi appartient déjà à une équipe de cette édition.';
  end if;
  begin
    insert into public.teams (name, tag, agency_id, created_by, tournament_id) values (v_clean.p_name, v_clean.p_tag, p_agency_id, v_uid, v_t)
    returning id into v_id;
  exception when unique_violation then raise exception 'Ce nom d''équipe est déjà pris pour cette édition.';
  end;
  insert into public.team_invite_codes (team_id, code) values (v_id, private.new_invite_code());
  perform private.add_member(v_id, p_captain, 'starter'); -- devient capitaine (équipe sans capitaine)
  perform private.notify(p_captain, 'team_captain', 'Vous êtes capitaine',
    'L''administration vous a nommé capitaine de ' || v_clean.p_name || '.', '/espace/equipe', null, v_id);
  perform private.audit('team.admin_create', 'team', v_id, v_t, jsonb_build_object('name', v_clean.p_name, 'profile_id', p_captain));
  return v_id;
end $$;

-- Retrait d'un joueur : interdit dans une édition archivée.
create or replace function private.remove_member(p_team uuid, p_profile uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_left int;
begin
  perform private.require_open_edition((select tournament_id from public.teams where id = p_team));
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

create or replace function public.set_member_role(p_team uuid, p_profile uuid, p_role public.member_role) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user(); v_starters int; v_subs int; v_old public.member_role; v_max int := private.starters(p_team);
begin
  if public.is_admin() then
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

create or replace function public.admin_update_team(p_team uuid, p_name text, p_tag text, p_agency_id uuid, p_logo_url text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_old public.teams; v_clean record;
begin
  select * into v_old from public.teams where id = p_team;
  if not found then raise exception 'Équipe introuvable.'; end if;
  perform private.require_open_edition(v_old.tournament_id);
  select * into v_clean from private.clean_team_fields(p_name, p_tag);
  p_logo_url := nullif(btrim(coalesce(p_logo_url, '')), '');
  begin
    update public.teams set name = v_clean.p_name, tag = v_clean.p_tag, agency_id = p_agency_id, logo_url = p_logo_url where id = p_team;
  exception
    when unique_violation then raise exception 'Ce nom d''équipe est déjà pris pour cette édition.';
    when check_violation then raise exception 'Logo invalide (adresse https:// attendue).';
  end;
  perform private.audit('team.admin_update', 'team', p_team, null, jsonb_build_object('before', to_jsonb(v_old) - 'updated_at',
    'after', (select to_jsonb(t) - 'updated_at' from public.teams t where id = p_team)));
end $$;

create or replace function public.admin_set_captain(p_team uuid, p_profile uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_old uuid;
begin
  select captain_id into v_old from public.teams where id = p_team;
  perform private.require_open_edition((select tournament_id from public.teams where id = p_team));
  if not exists (select 1 from public.team_members where team_id = p_team and profile_id = p_profile) then
    raise exception 'Le capitaine doit faire partie de l''équipe.';
  end if;
  update public.teams set captain_id = p_profile where id = p_team;
  perform private.notify(p_profile, 'team_captain', 'Vous êtes capitaine',
    'L''administration vous a nommé capitaine de ' || private.team_name(p_team) || '.', '/espace/equipe', null, p_team);
  perform private.audit('team.admin_captain', 'team', p_team, null, jsonb_build_object('from', v_old, 'to', p_profile, 'profile_id', p_profile));
end $$;

create or replace function public.admin_delete_team(p_team uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_team public.teams;
begin
  select * into v_team from public.teams where id = p_team;
  if v_team.id is null then raise exception 'Équipe introuvable.'; end if;
  perform private.require_open_edition(v_team.tournament_id);
  if exists (select 1 from public.matches where p_team in (team_a_id, team_b_id)) or exists (select 1 from public.group_teams where team_id = p_team) then
    raise exception 'Cette équipe a déjà disputé des matchs : retirez-la du tournoi au lieu de la supprimer.';
  end if;
  perform private.notify_team(p_team, false, 'team_deleted', 'Équipe supprimée', 'L''administration a supprimé l''équipe ' || v_team.name || '.', '/espace');
  perform private.audit('team.delete', 'team', p_team, v_team.tournament_id, jsonb_build_object('before', to_jsonb(v_team) - 'updated_at'));
  delete from public.teams where id = p_team;
end $$;

-- ---------------------------------------------------------------------------
-- Demandes de changement d'effectif (après la clôture ou la date limite des effectifs).
-- ---------------------------------------------------------------------------
create table public.roster_requests (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams (id) on delete cascade,
  tournament_id uuid not null references public.tournaments (id) on delete cascade,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  action text not null check (action in ('add', 'remove', 'starter', 'substitute')),
  reason text not null check (char_length(reason) between 5 and 1000),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'cancelled')),
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  decided_by uuid references public.profiles (id) on delete set null,
  decided_at timestamptz,
  decision text check (decision is null or char_length(decision) <= 1000)
);
create index roster_requests_team_idx on public.roster_requests (team_id, status);
alter table public.roster_requests enable row level security;
create policy roster_requests_read on public.roster_requests for select to authenticated
  using (private.is_team_member(team_id) or profile_id = auth.uid() or public.is_admin());
grant select on public.roster_requests to authenticated;

create function public.request_roster_change(p_team uuid, p_profile uuid, p_action text, p_reason text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_captain(p_team); v_edition uuid; v_id uuid; v_member boolean;
begin
  select tournament_id into v_edition from public.teams where id = p_team;
  if not private.team_locked(p_team) then
    raise exception 'La composition n''est pas encore figée : modifiez directement l''effectif.';
  end if;
  if p_action not in ('add', 'remove', 'starter', 'substitute') then raise exception 'Demande inconnue.'; end if;
  if char_length(btrim(coalesce(p_reason, ''))) < 5 then raise exception 'Expliquez la demande (5 caractères minimum).'; end if;
  v_member := exists (select 1 from public.team_members where team_id = p_team and profile_id = p_profile);
  if p_action = 'add' then
    if v_member then raise exception 'Ce joueur fait déjà partie de l''équipe.'; end if;
    if exists (select 1 from public.team_members where profile_id = p_profile and tournament_id = v_edition) then
      raise exception 'Ce joueur appartient déjà à une équipe de cette édition.';
    end if;
    if not exists (select 1 from public.profiles where id = p_profile and is_active) then raise exception 'Joueur introuvable.'; end if;
  elsif not v_member then
    raise exception 'Ce joueur ne fait pas partie de l''équipe.';
  end if;
  if exists (select 1 from public.roster_requests where team_id = p_team and profile_id = p_profile and status = 'pending') then
    raise exception 'Une demande est déjà en attente pour ce joueur.';
  end if;
  insert into public.roster_requests (team_id, tournament_id, profile_id, action, reason, created_by)
  values (p_team, v_edition, p_profile, p_action, left(btrim(p_reason), 1000), v_uid) returning id into v_id;
  perform private.notify_admins('roster', 'Demande de changement d''effectif',
    private.team_name(p_team) || ' : ' || left(btrim(p_reason), 200), '/admin/equipes');
  perform private.audit('roster.request', 'team', p_team, v_edition,
    jsonb_build_object('profile_id', p_profile, 'after', jsonb_build_object('action', p_action), 'reason', p_reason));
  return v_id;
end $$;

create function public.admin_decide_roster_request(p_request uuid, p_approve boolean, p_note text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_r public.roster_requests; v_before jsonb;
begin
  select * into v_r from public.roster_requests where id = p_request for update;
  if not found then raise exception 'Demande introuvable.'; end if;
  if v_r.status <> 'pending' then raise exception 'Cette demande a déjà été traitée.'; end if;
  perform private.require_open_edition(v_r.tournament_id);
  if not p_approve and char_length(btrim(coalesce(p_note, ''))) < 3 then raise exception 'Indiquez le motif du refus.'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('profile_id', profile_id, 'role', role) order by joined_at), '[]'::jsonb)
    into v_before from public.team_members where team_id = v_r.team_id;
  if p_approve then
    if v_r.action = 'add' then
      perform private.add_member(v_r.team_id, v_r.profile_id);
    elsif v_r.action = 'remove' then
      if exists (select 1 from public.teams where id = v_r.team_id and captain_id = v_r.profile_id) then
        raise exception 'Ce joueur est capitaine : nommez d''abord un autre capitaine.';
      end if;
      perform private.remove_member(v_r.team_id, v_r.profile_id);
    else
      if v_r.action = 'starter' and (select count(*) from public.team_members where team_id = v_r.team_id and role = 'starter'
                                       and profile_id <> v_r.profile_id) >= private.starters(v_r.team_id) then
        raise exception 'Il y a déjà % titulaires : faites d''abord passer un titulaire en remplaçant.', private.starters(v_r.team_id);
      end if;
      if v_r.action = 'substitute' and (select count(*) from public.team_members where team_id = v_r.team_id and role = 'substitute'
                                          and profile_id <> v_r.profile_id) >= private.max_substitutes(v_r.team_id) then
        raise exception 'Nombre maximal de remplaçants atteint (%).', private.max_substitutes(v_r.team_id);
      end if;
      update public.team_members set role = v_r.action::public.member_role where team_id = v_r.team_id and profile_id = v_r.profile_id;
    end if;
  end if;
  update public.roster_requests set status = case when p_approve then 'approved' else 'rejected' end,
    decided_by = v_uid, decided_at = now(), decision = nullif(left(btrim(coalesce(p_note, '')), 1000), '') where id = p_request;
  perform private.notify_team(v_r.team_id, true, 'roster',
    case when p_approve then 'Changement d''effectif accepté' else 'Changement d''effectif refusé' end,
    coalesce('Motif : ' || nullif(btrim(p_note), ''), 'Décision de l''administration.'), '/espace/equipe');
  perform private.notify(v_r.profile_id, 'roster', case when p_approve then 'Changement d''effectif accepté' else 'Changement d''effectif refusé' end,
    private.team_name(v_r.team_id) || coalesce(' : ' || nullif(btrim(p_note), ''), '.'), '/espace/equipe');
  perform private.audit(case when p_approve then 'roster.approve' else 'roster.reject' end, 'team', v_r.team_id, v_r.tournament_id,
    jsonb_build_object('profile_id', v_r.profile_id, 'before', v_before,
      'after', (select coalesce(jsonb_agg(jsonb_build_object('profile_id', profile_id, 'role', role) order by joined_at), '[]'::jsonb)
                from public.team_members where team_id = v_r.team_id),
      'comment', p_note, 'action', v_r.action));
end $$;

-- ---------------------------------------------------------------------------
-- Steam : lien du profil, SteamID64 unique, vérification manuelle, changements tracés.
-- (Aucune connexion Steam OpenID : la vérification est faite à la main par l'administration.)
-- ---------------------------------------------------------------------------
alter table public.profile_private
  add column steam_profile_url text check (steam_profile_url is null
    or steam_profile_url ~ '^https://steamcommunity\.com/(id|profiles)/[A-Za-z0-9_-]{2,64}/?$'),
  add column steam_verified_at timestamptz,
  add column steam_verified_by uuid references public.profiles (id) on delete set null;
create unique index profile_private_steam_key on public.profile_private (steam_id64) where steam_id64 is not null;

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

-- Contrôle commun du SteamID64 et du lien (profil du joueur et administration).
create function private.check_steam(p_profile uuid, p_sid text, p_url text) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_sid is not null and p_sid !~ '^7656119[0-9]{10}$' then
    raise exception 'Le SteamID64 doit comporter 17 chiffres et commencer par 7656119.';
  end if;
  if p_url is not null and p_url !~ '^https://steamcommunity\.com/(id|profiles)/[A-Za-z0-9_-]{2,64}/?$' then
    raise exception 'Le lien du profil Steam doit ressembler à https://steamcommunity.com/id/… ou https://steamcommunity.com/profiles/….';
  end if;
  if p_sid is not null and exists (select 1 from public.profile_private where steam_id64 = p_sid and id <> p_profile) then
    raise exception 'Ce SteamID64 est déjà utilisé par un autre compte : contactez l''organisation.';
  end if;
end $$;

-- Enregistre Steam ; un changement annule la vérification et est journalisé.
create function private.save_steam(p_profile uuid, p_sid text, p_url text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_old public.profile_private;
begin
  select * into v_old from public.profile_private where id = p_profile;
  if v_old.steam_id64 is not distinct from p_sid and v_old.steam_profile_url is not distinct from p_url then return; end if;
  perform private.check_steam(p_profile, p_sid, p_url);
  update public.profile_private set steam_id64 = p_sid, steam_profile_url = p_url, steam_verified_at = null, steam_verified_by = null
  where id = p_profile;
  perform private.audit('player.steam_change', 'profile', p_profile, null, jsonb_build_object(
    'before', jsonb_build_object('steam_id64', v_old.steam_id64, 'steam_profile_url', v_old.steam_profile_url,
                                 'verified', v_old.steam_verified_at is not null),
    'after', jsonb_build_object('steam_id64', p_sid, 'steam_profile_url', p_url, 'verified', false)));
end $$;

drop function public.update_my_profile(text, uuid, text, text, text);
create function public.update_my_profile(p_steam_name text, p_agency_id uuid, p_first_name text, p_last_name text,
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

drop function public.admin_update_player(uuid, text, uuid, text, text, text);
create function public.admin_update_player(p_profile uuid, p_steam_name text, p_agency_id uuid, p_first_name text,
                                           p_last_name text, p_steam_id64 text default null, p_steam_profile_url text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_old jsonb;
begin
  select to_jsonb(p) || to_jsonb(pp) into v_old from public.profiles p join public.profile_private pp on pp.id = p.id where p.id = p_profile;
  if v_old is null then raise exception 'Joueur introuvable.'; end if;
  p_steam_id64 := nullif(btrim(coalesce(p_steam_id64, '')), '');
  p_steam_profile_url := nullif(btrim(coalesce(p_steam_profile_url, '')), '');
  if char_length(btrim(coalesce(p_steam_name, ''))) not between 2 and 32 then raise exception 'Pseudonyme Steam invalide.'; end if;
  perform private.check_steam(p_profile, p_steam_id64, p_steam_profile_url);
  update public.profiles set steam_name = btrim(p_steam_name), agency_id = p_agency_id where id = p_profile;
  update public.profile_private set first_name = left(btrim(coalesce(p_first_name, '')), 60),
    last_name = left(btrim(coalesce(p_last_name, '')), 60) where id = p_profile;
  perform private.save_steam(p_profile, p_steam_id64, p_steam_profile_url);
  perform private.audit('player.update', 'profile', p_profile, null, jsonb_build_object('before', v_old - 'updated_at',
    'after', (select to_jsonb(p) || to_jsonb(pp) from public.profiles p join public.profile_private pp on pp.id = p.id where p.id = p_profile) - 'updated_at'));
end $$;

create function public.admin_verify_steam(p_profile uuid, p_verified boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_old public.profile_private;
begin
  select * into v_old from public.profile_private where id = p_profile for update;
  if not found then raise exception 'Joueur introuvable.'; end if;
  if p_verified and (v_old.steam_id64 is null or v_old.steam_profile_url is null) then
    raise exception 'Le joueur n''a pas encore renseigné son SteamID64 et son lien de profil.';
  end if;
  update public.profile_private set steam_verified_at = case when p_verified then now() end,
    steam_verified_by = case when p_verified then v_uid end where id = p_profile;
  perform private.audit(case when p_verified then 'player.steam_verify' else 'player.steam_unverify' end, 'profile', p_profile, null,
    jsonb_build_object('before', jsonb_build_object('verified', v_old.steam_verified_at is not null),
                       'after', jsonb_build_object('verified', p_verified, 'steam_id64', v_old.steam_id64)));
end $$;

-- admin_list_players : identité, Steam et vérification (équipe de l'édition courante).
drop function public.admin_list_players();
create function public.admin_list_players()
returns table (id uuid, steam_name text, agency_id uuid, role public.app_role, is_active boolean,
               first_name text, last_name text, steam_id64 text, steam_profile_url text, steam_verified boolean,
               email text, email_confirmed boolean, last_sign_in_at timestamptz, team_id uuid, created_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_admin();
  return query
    select p.id, p.steam_name, p.agency_id, p.role, p.is_active, pp.first_name, pp.last_name, pp.steam_id64,
           pp.steam_profile_url, pp.steam_verified_at is not null,
           u.email::text, u.email_confirmed_at is not null, u.last_sign_in_at, private.team_of(p.id), p.created_at
    from public.profiles p
    join auth.users u on u.id = p.id
    left join public.profile_private pp on pp.id = p.id
    order by lower(p.steam_name);
end $$;

-- ---------------------------------------------------------------------------
-- Comptes : seul le super-administrateur nomme ou retire un administrateur.
-- ---------------------------------------------------------------------------
create or replace function public.admin_set_role(p_profile uuid, p_role public.app_role) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_superadmin(); v_old public.app_role;
begin
  select role into v_old from public.profiles where id = p_profile for update;
  if v_old is null then raise exception 'Joueur introuvable.'; end if;
  if p_role = 'superadmin' or v_old = 'superadmin' then
    raise exception 'Le rôle de super-administrateur se règle uniquement dans la base (voir README).';
  end if;
  if v_old = p_role then return; end if;
  update public.profiles set role = p_role where id = p_profile;
  perform private.notify(p_profile, 'role', 'Rôle modifié',
    case when p_role = 'admin' then 'Vous êtes désormais administrateur du tournoi.' else 'Vos droits d''administration ont été retirés.' end, '/espace');
  perform private.audit('player.role', 'profile', p_profile, null, jsonb_build_object('from', v_old, 'to', p_role));
end $$;

create or replace function public.admin_set_player_active(p_profile uuid, p_active boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_role public.app_role;
begin
  if p_profile = v_uid then raise exception 'Vous ne pouvez pas désactiver votre propre compte.'; end if;
  select role into v_role from public.profiles where id = p_profile;
  if v_role is null then raise exception 'Joueur introuvable.'; end if;
  if v_role = 'superadmin' then raise exception 'Un super-administrateur ne peut pas être désactivé.'; end if;
  if v_role = 'admin' and (select role from public.profiles where id = v_uid) <> 'superadmin' then
    raise exception 'Seul le super-administrateur peut désactiver un administrateur.';
  end if;
  update public.profiles set is_active = p_active where id = p_profile;
  perform private.audit(case when p_active then 'player.activate' else 'player.deactivate' end, 'profile', p_profile, null,
    jsonb_build_object('before', jsonb_build_object('is_active', not p_active), 'after', jsonb_build_object('is_active', p_active)));
end $$;

create or replace function public.delete_my_account() returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_team uuid;
begin
  if v_uid is null then raise exception 'Vous devez être connecté.'; end if;
  v_team := private.team_of(v_uid);
  if v_team is not null then
    if private.team_locked(v_team) then
      raise exception 'Votre équipe est engagée dans le tournoi : contactez l''administration pour supprimer votre compte.';
    end if;
    if exists (select 1 from public.teams where id = v_team and captain_id = v_uid)
       and exists (select 1 from public.team_members where team_id = v_team and profile_id <> v_uid) then
      raise exception 'Vous êtes capitaine : transférez d''abord le capitanat à un coéquipier.';
    end if;
    perform private.remove_member(v_team, v_uid);
  end if;
  if (select role from public.profiles where id = v_uid) = 'superadmin'
     and (select count(*) from public.profiles where role = 'superadmin' and is_active) <= 1 then
    raise exception 'Vous êtes le seul super-administrateur : votre compte ne peut pas être supprimé.';
  end if;
  perform private.audit('account.delete', 'profile', v_uid, null, '{}'::jsonb);
  delete from auth.users where id = v_uid;
end $$;

-- ---------------------------------------------------------------------------
-- Éditions : création (avec l'année), modification avant lancement, duplication, archivage.
-- ---------------------------------------------------------------------------
drop function public.admin_create_tournament(text, text, text, text);
create function public.admin_create_tournament(p_name text, p_slug text, p_tagline text default '', p_description text default '',
                                               p_year int default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_id uuid;
begin
  begin
    insert into public.tournaments (name, slug, tagline, description, year)
    values (btrim(p_name), lower(btrim(p_slug)), btrim(coalesce(p_tagline, '')), btrim(coalesce(p_description, '')),
            coalesce(p_year, extract(year from now())::int))
    returning id into v_id;
  exception
    when unique_violation then raise exception 'Cet identifiant d''adresse (slug) est déjà utilisé.';
    when check_violation then raise exception 'Nom (3 à 80 caractères), slug (lettres minuscules, chiffres, tirets) ou année invalide.';
  end;
  insert into public.tournament_settings (tournament_id) values (v_id);
  insert into public.rules (tournament_id, sections, created_by, updated_by) values (v_id, private.default_rules(), v_uid, v_uid);
  perform private.audit('tournament.create', 'tournament', v_id, v_id, jsonb_build_object('after', jsonb_build_object('name', p_name, 'year', p_year)));
  return v_id;
end $$;

drop function public.admin_update_tournament(uuid, text, text, text, text, text, text, text);
create function public.admin_update_tournament(p_tournament uuid, p_name text, p_tagline text, p_description text,
  p_registration_opens_at text, p_registration_closes_at text, p_starts_at text, p_ends_at text, p_year int default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_old public.tournaments;
begin
  select * into v_old from public.tournaments where id = p_tournament;
  if not found then raise exception 'Tournoi introuvable.'; end if;
  perform private.require_open_edition(p_tournament);
  begin
    update public.tournaments set name = btrim(p_name), tagline = btrim(coalesce(p_tagline, '')),
      description = btrim(coalesce(p_description, '')),
      registration_opens_at = private.paris_ts(p_registration_opens_at),
      registration_closes_at = private.paris_ts(p_registration_closes_at),
      starts_at = private.paris_ts(p_starts_at), ends_at = private.paris_ts(p_ends_at),
      year = coalesce(p_year, year)
    where id = p_tournament;
  exception when check_violation then
    raise exception 'Nom (3 à 80 caractères), accroche (140), description (5000) ou année invalide.';
  end;
  perform private.audit('tournament.update', 'tournament', p_tournament, p_tournament, jsonb_build_object(
    'before', to_jsonb(v_old) - 'updated_at', 'after', (select to_jsonb(t) - 'updated_at' from public.tournaments t where id = p_tournament)));
end $$;

-- Nouvelle édition reprenant les paramètres et le règlement d'une précédente (sans équipes ni dates).
create function public.admin_duplicate_tournament(p_source uuid, p_name text, p_slug text, p_year int default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_src public.tournaments; v_id uuid;
begin
  select * into v_src from public.tournaments where id = p_source;
  if not found then raise exception 'Édition introuvable.'; end if;
  v_id := public.admin_create_tournament(p_name, p_slug, v_src.tagline, v_src.description, p_year);
  delete from public.tournament_settings where tournament_id = v_id;
  insert into public.tournament_settings
  select * from jsonb_populate_record(null::public.tournament_settings, (
    select to_jsonb(s) || jsonb_build_object('tournament_id', v_id, 'group_deadline', null, 'playoff_deadline', null,
                                             'roster_deadline', null, 'updated_at', now())
    from public.tournament_settings s where s.tournament_id = p_source));
  update public.rules set sections = coalesce(
    (select r.sections from public.rules r where r.tournament_id = p_source
     order by (r.status = 'published') desc, r.version desc limit 1), sections)
  where tournament_id = v_id and status = 'draft';
  perform private.audit('tournament.duplicate', 'tournament', v_id, v_id,
    jsonb_build_object('before', jsonb_build_object('source', p_source, 'source_name', v_src.name),
                       'after', jsonb_build_object('name', p_name, 'year', p_year)));
  return v_id;
end $$;

create function public.admin_archive_tournament(p_tournament uuid, p_archived boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_t public.tournaments;
begin
  select * into v_t from public.tournaments where id = p_tournament for update;
  if not found then raise exception 'Édition introuvable.'; end if;
  if p_archived and v_t.status <> 'finished' then raise exception 'Seule une édition terminée peut être archivée.'; end if;
  update public.tournaments set archived_at = case when p_archived then coalesce(archived_at, now()) end where id = p_tournament;
  perform private.audit(case when p_archived then 'tournament.archive' else 'tournament.unarchive' end, 'tournament', p_tournament, p_tournament,
    jsonb_build_object('before', jsonb_build_object('archived', v_t.archived_at is not null), 'after', jsonb_build_object('archived', p_archived)));
end $$;

-- Paramètres. Une fois l'édition lancée, seuls les délais restent modifiables.
create or replace function public.admin_update_settings(p_tournament uuid, p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_admin(); v_t public.tournaments; v_old public.tournament_settings; v_new public.tournament_settings;
  v_g uuid; v_crit text[]; v_pool text[];
  c_delays constant text[] := '{group_deadline,playoff_deadline,roster_deadline,response_hours,updated_at}';
begin
  select * into v_t from public.tournaments where id = p_tournament;
  select * into v_old from public.tournament_settings where tournament_id = p_tournament;
  if v_t.id is null then raise exception 'Tournoi introuvable.'; end if;
  perform private.require_open_edition(p_tournament);
  if p ? 'ranking_criteria' then
    select array_agg(x order by o) into v_crit from jsonb_array_elements_text(p -> 'ranking_criteria') with ordinality a(x, o);
    if v_crit is null or cardinality(v_crit) <> (select count(distinct x) from unnest(v_crit) x) then
      raise exception 'Critères de classement : au moins un, sans doublon.';
    end if;
  end if;
  if p ? 'map_pool' then
    select coalesce(array_agg(distinct left(btrim(x), 30)) filter (where btrim(x) <> ''), '{}')
      into v_pool from jsonb_array_elements_text(p -> 'map_pool') x;
  end if;
  begin
    update public.tournament_settings s set
      max_teams = case when p ? 'max_teams' then nullif(p ->> 'max_teams', '')::int else s.max_teams end,
      max_teams_per_agency = case when p ? 'max_teams_per_agency' then nullif(p ->> 'max_teams_per_agency', '')::int else s.max_teams_per_agency end,
      require_same_agency = coalesce((p ->> 'require_same_agency')::boolean, s.require_same_agency),
      max_substitutes = coalesce((p ->> 'max_substitutes')::int, s.max_substitutes),
      starters = coalesce((p ->> 'starters')::int, s.starters),
      min_players = coalesce((p ->> 'min_players')::int, s.min_players),
      substitution_rules = coalesce(btrim(p ->> 'substitution_rules'), s.substitution_rules),
      group_count = case when p ? 'group_count' then nullif(p ->> 'group_count', '')::int else s.group_count end,
      group_size = coalesce((p ->> 'group_size')::int, s.group_size),
      qualifiers_per_group = coalesce((p ->> 'qualifiers_per_group')::int, s.qualifiers_per_group),
      points_win = coalesce((p ->> 'points_win')::int, s.points_win),
      points_loss = coalesce((p ->> 'points_loss')::int, s.points_loss),
      ranking_criteria = coalesce(v_crit, s.ranking_criteria),
      map_pool = coalesce(v_pool, s.map_pool),
      match_rules = coalesce(btrim(p ->> 'match_rules'), s.match_rules),
      group_format = coalesce((p ->> 'group_format')::public.match_format, s.group_format),
      playoff_format = coalesce((p ->> 'playoff_format')::public.match_format, s.playoff_format),
      final_format = coalesce((p ->> 'final_format')::public.match_format, s.final_format),
      third_place_match = coalesce((p ->> 'third_place_match')::boolean, s.third_place_match),
      forfeit_score = coalesce((p ->> 'forfeit_score')::int, s.forfeit_score),
      response_hours = coalesce((p ->> 'response_hours')::int, s.response_hours),
      group_deadline = case when p ? 'group_deadline' then private.paris_ts(p ->> 'group_deadline') else s.group_deadline end,
      playoff_deadline = case when p ? 'playoff_deadline' then private.paris_ts(p ->> 'playoff_deadline') else s.playoff_deadline end,
      roster_deadline = case when p ? 'roster_deadline' then private.paris_ts(p ->> 'roster_deadline') else s.roster_deadline end
    where s.tournament_id = p_tournament
    returning * into v_new;
  exception
    when check_violation then raise exception 'Une valeur est hors des limites autorisées.';
    when invalid_text_representation or invalid_parameter_value then raise exception 'Une valeur est invalide.';
  end;
  if v_new.min_players > v_new.starters then raise exception 'Le minimum de joueurs par match dépasse le nombre de titulaires.'; end if;
  if v_t.status in ('in_progress', 'finished')
     and (to_jsonb(v_new) - c_delays) is distinct from (to_jsonb(v_old) - c_delays) then
    raise exception 'L''édition est lancée : seuls les délais (dates limites, délai de réponse) restent modifiables.';
  end if;
  if v_t.phase is not null and (v_new.group_format <> v_old.group_format or v_new.group_size <> v_old.group_size
                                or v_new.group_count is distinct from v_old.group_count) then
    raise exception 'La phase de poules est lancée : son format ne peut plus être modifié.';
  end if;
  if v_t.phase = 'playoffs' and (v_new.playoff_format <> v_old.playoff_format or v_new.final_format <> v_old.final_format
       or v_new.third_place_match <> v_old.third_place_match or v_new.qualifiers_per_group <> v_old.qualifiers_per_group) then
    raise exception 'La phase finale est lancée : son format ne peut plus être modifié.';
  end if;
  -- Points ou critères ont pu changer : on recalcule les classements.
  for v_g in select id from public.groups where tournament_id = p_tournament loop
    perform private.refresh_group_standings(v_g);
  end loop;
  perform private.audit('settings.update', 'tournament', p_tournament, p_tournament,
    jsonb_build_object('before', to_jsonb(v_old) - 'updated_at', 'after', to_jsonb(v_new) - 'updated_at'));
end $$;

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
