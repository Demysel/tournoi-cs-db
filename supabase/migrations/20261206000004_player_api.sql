-- =============================================================================
-- API joueurs et capitaines (fonctions RPC exposées, SECURITY DEFINER).
-- Chaque fonction vérifie elle-même l'identité et les droits de l'appelant.
-- =============================================================================

-- --------------------------------------------------------------------------
-- Profil
-- --------------------------------------------------------------------------
create or replace function public.update_my_profile(p_steam_name text, p_agency_id uuid, p_first_name text,
                                         p_last_name text, p_steam_id64 text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user(); v_team uuid := private.team_of(v_uid);
begin
  p_steam_name := btrim(coalesce(p_steam_name, ''));
  p_first_name := btrim(coalesce(p_first_name, '')); p_last_name := btrim(coalesce(p_last_name, ''));
  p_steam_id64 := nullif(btrim(coalesce(p_steam_id64, '')), '');
  if char_length(p_steam_name) not between 2 and 32 then raise exception 'Le pseudonyme Steam doit faire entre 2 et 32 caractères.'; end if;
  if char_length(p_first_name) not between 1 and 60 or char_length(p_last_name) not between 1 and 60 then
    raise exception 'Le prénom et le nom sont obligatoires (60 caractères maximum).';
  end if;
  if p_steam_id64 is not null and p_steam_id64 !~ '^7656119[0-9]{10}$' then
    raise exception 'Le SteamID64 doit comporter 17 chiffres et commencer par 7656119.';
  end if;
  if p_agency_id is not null and not exists (select 1 from public.agencies where id = p_agency_id) then
    raise exception 'Agence inconnue.';
  end if;
  if v_team is not null and private.team_locked(v_team)
     and p_agency_id is distinct from (select agency_id from public.profiles where id = v_uid) then
    raise exception 'Votre équipe est engagée dans le tournoi : le changement d''agence passe par l''administration.';
  end if;
  update public.profiles set steam_name = p_steam_name, agency_id = p_agency_id where id = v_uid;
  update public.profile_private set first_name = p_first_name, last_name = p_last_name, steam_id64 = p_steam_id64
  where id = v_uid;
end $$;

-- Suppression du compte (droit à l'effacement). Les matchs restent attachés aux équipes, pas aux personnes.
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
  if (select role from public.profiles where id = v_uid) = 'admin'
     and (select count(*) from public.profiles where role = 'admin' and is_active) <= 1 then
    raise exception 'Vous êtes le dernier administrateur : nommez-en un autre avant de supprimer votre compte.';
  end if;
  perform private.audit('account.delete', 'profile', v_uid, null, '{}'::jsonb);
  delete from auth.users where id = v_uid;
end $$;

create or replace function public.mark_notifications_read(p_ids uuid[] default null) returns void
language sql security definer set search_path = '' as $$
  update public.notifications set read_at = now()
  where user_id = auth.uid() and read_at is null and (p_ids is null or id = any (p_ids));
$$;

-- --------------------------------------------------------------------------
-- Équipes
-- --------------------------------------------------------------------------
create or replace function private.clean_team_fields(inout p_name text, inout p_tag text) language plpgsql immutable set search_path = '' as $$
begin
  p_name := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
  p_tag := nullif(upper(btrim(coalesce(p_tag, ''))), '');
  if char_length(p_name) not between 2 and 40 then raise exception 'Le nom d''équipe doit faire entre 2 et 40 caractères.'; end if;
  if p_tag is not null and p_tag !~ '^[A-Z0-9]{2,6}$' then raise exception 'Le tag doit comporter 2 à 6 lettres ou chiffres.'; end if;
end $$;

create or replace function public.create_team(p_name text, p_tag text default null, p_agency_id uuid default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user(); v_id uuid; v_clean record;
begin
  if private.team_of(v_uid) is not null then raise exception 'Vous faites déjà partie d''une équipe.'; end if;
  select * into v_clean from private.clean_team_fields(p_name, p_tag);
  if p_agency_id is not null and not exists (select 1 from public.agencies where id = p_agency_id) then
    raise exception 'Agence inconnue.';
  end if;
  begin
    insert into public.teams (name, tag, agency_id, captain_id, created_by)
    values (v_clean.p_name, v_clean.p_tag, coalesce(p_agency_id, (select agency_id from public.profiles where id = v_uid)), v_uid, v_uid)
    returning id into v_id;
  exception when unique_violation then
    raise exception 'Ce nom d''équipe est déjà pris.';
  end;
  insert into public.team_invite_codes (team_id, code) values (v_id, private.new_invite_code());
  insert into public.team_members (team_id, profile_id, role) values (v_id, v_uid, 'starter');
  update public.team_invitations set status = 'cancelled', responded_at = now() where profile_id = v_uid and status = 'pending';
  perform private.audit('team.create', 'team', v_id, null, jsonb_build_object('name', v_clean.p_name));
  return v_id;
end $$;

create or replace function public.update_team(p_team uuid, p_name text, p_tag text, p_agency_id uuid, p_logo_url text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_captain(p_team); v_old public.teams; v_clean record;
begin
  select * into v_old from public.teams where id = p_team;
  select * into v_clean from private.clean_team_fields(p_name, p_tag);
  p_logo_url := nullif(btrim(coalesce(p_logo_url, '')), '');
  if p_logo_url is not null and (p_logo_url !~ '^(https://|http://(localhost|127\.0\.0\.1)[:/])' or char_length(p_logo_url) > 500) then
    raise exception 'Le logo doit être une adresse https:// valide.';
  end if;
  if private.team_locked(p_team) and (lower(v_clean.p_name) <> lower(v_old.name) or p_agency_id is distinct from v_old.agency_id) then
    raise exception 'Les inscriptions sont closes : le nom et l''agence de l''équipe ne peuvent plus être modifiés.';
  end if;
  if p_agency_id is not null and not exists (select 1 from public.agencies where id = p_agency_id) then
    raise exception 'Agence inconnue.';
  end if;
  begin
    update public.teams set name = v_clean.p_name, tag = v_clean.p_tag, agency_id = p_agency_id, logo_url = p_logo_url
    where id = p_team;
  exception when unique_violation then
    raise exception 'Ce nom d''équipe est déjà pris.';
  end;
  perform private.audit('team.update', 'team', p_team, null,
    jsonb_build_object('before', to_jsonb(v_old) - 'updated_at', 'name', v_clean.p_name, 'tag', v_clean.p_tag, 'agency_id', p_agency_id));
end $$;

create or replace function public.regenerate_invite_code(p_team uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_captain(p_team); v_code text := private.new_invite_code();
begin
  insert into public.team_invite_codes (team_id, code) values (p_team, v_code)
  on conflict (team_id) do update set code = excluded.code, updated_at = now();
  perform private.audit('team.invite_code', 'team', p_team);
  return v_code;
end $$;

create or replace function public.join_team_by_code(p_code text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user(); v_team uuid;
begin
  select team_id into v_team from public.team_invite_codes where code = upper(btrim(coalesce(p_code, '')));
  if v_team is null then raise exception 'Code d''invitation invalide.'; end if;
  if private.team_locked(v_team) then
    raise exception 'Les inscriptions sont closes : la composition de cette équipe est figée.';
  end if;
  perform private.add_member(v_team, v_uid);
  update public.team_invitations set status = 'accepted', responded_at = now()
  where team_id = v_team and profile_id = v_uid and status = 'pending';
  perform private.notify_team(v_team, true, 'team_join', 'Nouveau joueur',
    (select steam_name from public.profiles where id = v_uid) || ' a rejoint votre équipe avec le code d''invitation.', '/espace/equipe');
  perform private.audit('team.join', 'team', v_team, null, jsonb_build_object('profile_id', v_uid, 'via', 'code'));
  return v_team;
end $$;

create or replace function public.invite_player(p_team uuid, p_profile uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_captain(p_team); v_id uuid;
begin
  if p_profile = v_uid then raise exception 'Vous êtes déjà dans l''équipe.'; end if;
  if private.team_locked(p_team) then raise exception 'Les inscriptions sont closes : la composition est figée.'; end if;
  if not exists (select 1 from public.profiles where id = p_profile and is_active) then raise exception 'Joueur introuvable.'; end if;
  if exists (select 1 from public.team_members where profile_id = p_profile) then
    raise exception 'Ce joueur appartient déjà à une équipe.';
  end if;
  if exists (select 1 from public.team_invitations where team_id = p_team and profile_id = p_profile and status = 'pending') then
    raise exception 'Ce joueur a déjà une invitation en attente.';
  end if;
  insert into public.team_invitations (team_id, profile_id, invited_by) values (p_team, p_profile, v_uid) returning id into v_id;
  perform private.notify(p_profile, 'team_invitation', 'Invitation dans une équipe',
    private.team_name(p_team) || ' vous invite à rejoindre son équipe.', '/espace', null, p_team);
  perform private.audit('team.invite', 'team', p_team, null, jsonb_build_object('profile_id', p_profile));
  return v_id;
end $$;

create or replace function public.cancel_invitation(p_invitation uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_inv public.team_invitations;
begin
  select * into v_inv from public.team_invitations where id = p_invitation;
  if not found then raise exception 'Invitation introuvable.'; end if;
  perform private.require_captain(v_inv.team_id);
  if v_inv.status <> 'pending' then raise exception 'Cette invitation a déjà reçu une réponse.'; end if;
  update public.team_invitations set status = 'cancelled', responded_at = now() where id = p_invitation;
end $$;

create or replace function public.respond_invitation(p_invitation uuid, p_accept boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user(); v_inv public.team_invitations;
begin
  select * into v_inv from public.team_invitations where id = p_invitation for update;
  if not found or v_inv.profile_id <> v_uid then raise exception 'Invitation introuvable.'; end if;
  if v_inv.status <> 'pending' then raise exception 'Cette invitation n''est plus valable.'; end if;
  if p_accept then
    if private.team_locked(v_inv.team_id) then raise exception 'Les inscriptions sont closes : la composition de cette équipe est figée.'; end if;
    perform private.add_member(v_inv.team_id, v_uid);
  end if;
  update public.team_invitations set status = case when p_accept then 'accepted'::public.invitation_status else 'declined'::public.invitation_status end,
    responded_at = now() where id = p_invitation;
  perform private.notify_team(v_inv.team_id, true, 'team_invitation_answer',
    case when p_accept then 'Invitation acceptée' else 'Invitation refusée' end,
    (select steam_name from public.profiles where id = v_uid) || case when p_accept then ' a rejoint l''équipe.' else ' a décliné l''invitation.' end,
    '/espace/equipe');
  perform private.audit(case when p_accept then 'team.join' else 'team.decline' end, 'team', v_inv.team_id, null,
    jsonb_build_object('profile_id', v_uid, 'via', 'invitation'));
end $$;

create or replace function public.leave_team() returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user(); v_team uuid := private.team_of(v_uid);
begin
  if v_team is null then raise exception 'Vous n''êtes dans aucune équipe.'; end if;
  if private.team_locked(v_team) then
    raise exception 'Votre équipe est engagée dans le tournoi : contactez l''administration pour quitter l''équipe.';
  end if;
  if exists (select 1 from public.teams where id = v_team and captain_id = v_uid)
     and exists (select 1 from public.team_members where team_id = v_team and profile_id <> v_uid) then
    raise exception 'Vous êtes capitaine : transférez d''abord le capitanat à un coéquipier.';
  end if;
  if exists (select 1 from public.tournament_registrations r join public.tournaments t on t.id = r.tournament_id
             where r.team_id = v_team and r.status in ('pending', 'approved') and t.status in ('upcoming', 'registration_open'))
     and (select count(*) from public.team_members where team_id = v_team) = 1 then
    raise exception 'Retirez d''abord l''inscription de l''équipe au tournoi.';
  end if;
  perform private.remove_member(v_team, v_uid);
  perform private.notify_team(v_team, true, 'team_leave', 'Départ d''un joueur',
    (select steam_name from public.profiles where id = v_uid) || ' a quitté l''équipe.', '/espace/equipe');
  perform private.audit('team.leave', 'team', v_team, null, jsonb_build_object('profile_id', v_uid));
end $$;

create or replace function public.remove_member(p_team uuid, p_profile uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_captain(p_team);
begin
  if p_profile = v_uid then raise exception 'Pour partir, utilisez « Quitter l''équipe ».'; end if;
  if not exists (select 1 from public.team_members where team_id = p_team and profile_id = p_profile) then
    raise exception 'Ce joueur ne fait pas partie de l''équipe.';
  end if;
  if private.team_locked(p_team) then raise exception 'Les inscriptions sont closes : la composition est figée.'; end if;
  perform private.remove_member(p_team, p_profile);
  perform private.notify(p_profile, 'team_removed', 'Retiré de l''équipe',
    'Le capitaine de ' || private.team_name(p_team) || ' vous a retiré de l''équipe.', '/espace');
  perform private.audit('team.remove_member', 'team', p_team, null, jsonb_build_object('profile_id', p_profile));
end $$;

create or replace function public.set_member_role(p_team uuid, p_profile uuid, p_role public.member_role) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user(); v_starters int; v_subs int;
begin
  if not public.is_admin() then perform private.require_captain(p_team); end if;
  if not exists (select 1 from public.team_members where team_id = p_team and profile_id = p_profile) then
    raise exception 'Ce joueur ne fait pas partie de l''équipe.';
  end if;
  select count(*) filter (where role = 'starter' and profile_id <> p_profile),
         count(*) filter (where role = 'substitute' and profile_id <> p_profile)
    into v_starters, v_subs from public.team_members where team_id = p_team;
  if p_role = 'starter' and v_starters >= 5 then raise exception 'Il y a déjà 5 titulaires : passez d''abord un titulaire en remplaçant.'; end if;
  if p_role = 'substitute' and v_subs >= private.max_substitutes(p_team) then
    raise exception 'Nombre maximal de remplaçants atteint (%).', private.max_substitutes(p_team);
  end if;
  update public.team_members set role = p_role where team_id = p_team and profile_id = p_profile;
  perform private.audit('team.set_role', 'team', p_team, null, jsonb_build_object('profile_id', p_profile, 'role', p_role));
end $$;

create or replace function public.transfer_captaincy(p_team uuid, p_profile uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_captain(p_team);
begin
  if not exists (select 1 from public.team_members where team_id = p_team and profile_id = p_profile) then
    raise exception 'Le nouveau capitaine doit faire partie de l''équipe.';
  end if;
  update public.teams set captain_id = p_profile where id = p_team;
  perform private.notify(p_profile, 'team_captain', 'Vous êtes capitaine',
    'Vous êtes désormais capitaine de ' || private.team_name(p_team) || '.', '/espace/equipe', null, p_team);
  perform private.audit('team.captain', 'team', p_team, null, jsonb_build_object('from', v_uid, 'to', p_profile));
end $$;

-- --------------------------------------------------------------------------
-- Inscription au tournoi
-- --------------------------------------------------------------------------
create or replace function public.register_team(p_tournament uuid, p_team uuid, p_rules_id uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_captain(p_team);
  v_t public.tournaments; v_s public.tournament_settings; v_team public.teams;
  v_reg public.tournament_registrations; v_rules uuid; v_starters int; v_subs int; v_id uuid;
begin
  select * into v_t from public.tournaments where id = p_tournament;
  if not found then raise exception 'Tournoi introuvable.'; end if;
  select * into v_s from public.tournament_settings where tournament_id = p_tournament;
  select * into v_team from public.teams where id = p_team;

  if v_t.status <> 'registration_open' then raise exception 'Les inscriptions ne sont pas ouvertes.'; end if;
  if v_t.registration_opens_at is not null and now() < v_t.registration_opens_at then
    raise exception 'Les inscriptions ouvriront le %.', private.paris(v_t.registration_opens_at);
  end if;
  if v_t.registration_closes_at is not null and now() > v_t.registration_closes_at then
    raise exception 'Les inscriptions sont closes depuis le %.', private.paris(v_t.registration_closes_at);
  end if;

  select * into v_reg from public.tournament_registrations where tournament_id = p_tournament and team_id = p_team;
  if v_reg.status in ('pending', 'approved') then raise exception 'Votre équipe est déjà inscrite.'; end if;
  if v_reg.status = 'rejected' then raise exception 'L''inscription de votre équipe a été refusée : contactez l''administration.'; end if;

  select id into v_rules from public.rules where tournament_id = p_tournament and status = 'published'
  order by version desc limit 1;
  if v_rules is null then raise exception 'Le règlement n''est pas encore publié : inscription impossible pour le moment.'; end if;
  if p_rules_id is distinct from v_rules then
    raise exception 'Le règlement a été mis à jour : relisez-le et acceptez la dernière version.';
  end if;

  if v_team.agency_id is null then raise exception 'Indiquez l''agence de rattachement de l''équipe.'; end if;
  select count(*) filter (where role = 'starter'), count(*) filter (where role = 'substitute')
    into v_starters, v_subs from public.team_members where team_id = p_team;
  if v_starters <> 5 then raise exception 'Il faut exactement 5 titulaires (votre équipe en compte %).', v_starters; end if;
  if v_subs > v_s.max_substitutes then raise exception 'Trop de remplaçants : % au maximum.', v_s.max_substitutes; end if;
  if exists (select 1 from public.team_members tm join public.profiles p on p.id = tm.profile_id
             where tm.team_id = p_team and not p.is_active) then
    raise exception 'Un membre de l''équipe a un compte désactivé.';
  end if;
  if v_s.require_same_agency and exists (
       select 1 from public.team_members tm join public.profiles p on p.id = tm.profile_id
       where tm.team_id = p_team and p.agency_id is distinct from v_team.agency_id) then
    raise exception 'Tous les joueurs doivent appartenir à l''agence de l''équipe.';
  end if;
  if v_s.max_teams is not null and (select count(*) from public.tournament_registrations
      where tournament_id = p_tournament and status in ('pending', 'approved')) >= v_s.max_teams then
    raise exception 'Le nombre maximal d''équipes (%) est atteint.', v_s.max_teams;
  end if;
  if v_s.max_teams_per_agency is not null and (select count(*) from public.tournament_registrations r
      join public.teams t on t.id = r.team_id
      where r.tournament_id = p_tournament and r.status in ('pending', 'approved') and t.agency_id = v_team.agency_id) >= v_s.max_teams_per_agency then
    raise exception 'Votre agence a déjà atteint le nombre maximal d''équipes (%).', v_s.max_teams_per_agency;
  end if;

  insert into public.tournament_registrations (tournament_id, team_id, status, registered_by, rules_id)
  values (p_tournament, p_team, 'pending', v_uid, v_rules)
  on conflict (tournament_id, team_id) do update
    set status = 'pending', registered_by = v_uid, rules_id = v_rules, created_at = now(), decided_at = null, decided_by = null, note = null
  returning id into v_id;
  insert into public.rule_acceptances (rules_id, profile_id, team_id) values (v_rules, v_uid, p_team)
  on conflict (rules_id, profile_id) do update set team_id = excluded.team_id, accepted_at = now();

  perform private.notify_admins('registration', 'Nouvelle inscription', v_team.name || ' demande à participer au tournoi.', '/admin/inscriptions');
  perform private.notify_team(p_team, false, 'registration', 'Inscription envoyée',
    'Votre équipe est inscrite à ' || v_t.name || ' : en attente de validation par l''administration.', '/tournoi');
  perform private.audit('registration.create', 'registration', v_id, p_tournament, jsonb_build_object('team_id', p_team, 'rules_id', v_rules));
  return v_id;
end $$;

create or replace function public.withdraw_registration(p_tournament uuid, p_team uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_captain(p_team); v_reg public.tournament_registrations;
begin
  select * into v_reg from public.tournament_registrations where tournament_id = p_tournament and team_id = p_team for update;
  if not found or v_reg.status not in ('pending', 'approved') then raise exception 'Votre équipe n''est pas inscrite.'; end if;
  if (select status from public.tournaments where id = p_tournament) not in ('upcoming', 'registration_open') then
    raise exception 'Les inscriptions sont closes : contactez l''administration pour retirer votre équipe.';
  end if;
  update public.tournament_registrations set status = 'withdrawn', decided_at = now() where id = v_reg.id;
  perform private.notify_admins('registration', 'Inscription retirée', private.team_name(p_team) || ' a retiré son inscription.', '/admin/inscriptions');
  perform private.audit('registration.withdraw', 'registration', v_reg.id, p_tournament, jsonb_build_object('team_id', p_team));
end $$;

-- --------------------------------------------------------------------------
-- Planification libre des matchs
-- Les horaires saisis sont des heures de Paris (timestamp sans fuseau).
-- --------------------------------------------------------------------------
create or replace function private.check_slot(p_match uuid, p_slot timestamptz) returns void
language plpgsql stable security definer set search_path = '' as $$
declare v_deadline timestamptz := private.match_deadline(p_match);
begin
  if p_slot <= now() then raise exception 'Le créneau doit être dans le futur.'; end if;
  if v_deadline is not null and p_slot > v_deadline then
    raise exception 'Le créneau dépasse la date limite de la phase (%).', private.paris(v_deadline);
  end if;
end $$;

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
  if v_m.status = 'scheduled' then raise exception 'La date est déjà confirmée : demandez un report si nécessaire.'; end if;
  if v_m.status not in ('to_schedule', 'proposal_pending', 'postponed') then raise exception 'Ce match ne peut plus être planifié.'; end if;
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
  perform private.audit('match.propose', 'match', p_match, v_m.tournament_id, jsonb_build_object('slot', v_slot, 'team_id', v_team));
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
  perform private.audit('match.postpone_request', 'match', p_match, v_m.tournament_id, jsonb_build_object('slot', v_slot));
  return v_id;
end $$;

-- Réponse à une proposition : le capitaine adverse, ou un administrateur (validation d'un report).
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
  if not public.is_admin() and (v_side is null or v_side = v_p.team_id) then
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

create or replace function public.withdraw_proposal(p_proposal uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user(); v_p public.match_scheduling_proposals;
begin
  select * into v_p from public.match_scheduling_proposals where id = p_proposal for update;
  if not found then raise exception 'Proposition introuvable.'; end if;
  if not exists (select 1 from public.teams where id = v_p.team_id and captain_id = v_uid) then
    raise exception 'Seul le capitaine qui a fait la proposition peut la retirer.';
  end if;
  if v_p.status <> 'pending' then raise exception 'Cette proposition a déjà été traitée.'; end if;
  update public.match_scheduling_proposals set status = 'withdrawn', responded_at = now() where id = p_proposal;
  update public.matches set status = private.resting_status(id) where id = v_p.match_id and status = 'proposal_pending';
end $$;

-- --------------------------------------------------------------------------
-- Résultats : déclaration par un capitaine, confirmation ou contestation par l'adversaire
-- --------------------------------------------------------------------------
create or replace function public.declare_result(p_match uuid, p_maps jsonb, p_comment text default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user(); v_m public.matches; v_team uuid; v_other uuid; v_s record;
  v_pending public.match_results; v_id uuid;
begin
  select * into v_m from public.matches where id = p_match for update;
  if not found then raise exception 'Match introuvable.'; end if;
  v_team := private.captain_side(v_m, v_uid);
  if v_team is null then raise exception 'Seul le capitaine d''une des deux équipes peut déclarer le résultat.'; end if;
  if v_m.team_a_id is null or v_m.team_b_id is null or v_m.is_bye then raise exception 'Ce match ne se joue pas.'; end if;
  if v_m.status in ('completed', 'forfeit') then raise exception 'Ce match est déjà terminé.'; end if;
  if v_m.status = 'disputed' then raise exception 'Ce match est en litige : l''administration va trancher.'; end if;
  select * into v_pending from public.match_results where match_id = p_match and status = 'pending';
  if v_pending.id is not null then
    if v_pending.team_id <> v_team then
      raise exception 'L''adversaire a déjà déclaré un résultat : confirmez-le ou contestez-le.';
    end if;
    update public.match_results set status = 'superseded' where id = v_pending.id; -- correction de sa propre déclaration
  end if;
  select * into v_s from private.series(v_m.format, p_maps);
  insert into public.match_results (match_id, team_id, declared_by, maps, score_a, score_b, rounds_a, rounds_b, winner_id, comment)
  values (p_match, v_team, v_uid, v_s.maps, v_s.score_a, v_s.score_b, v_s.rounds_a, v_s.rounds_b,
          case v_s.winner_side when 'a' then v_m.team_a_id else v_m.team_b_id end,
          nullif(left(btrim(coalesce(p_comment, '')), 1000), ''))
  returning id into v_id;
  update public.matches set
    previous_status = case when status = 'result_pending' then previous_status else status end,
    status = 'result_pending'
  where id = p_match;
  update public.match_scheduling_proposals set status = 'superseded', responded_at = now()
  where match_id = p_match and status = 'pending';
  v_other := case when v_team = v_m.team_a_id then v_m.team_b_id else v_m.team_a_id end;
  perform private.notify_team(v_other, true, 'result_to_confirm', 'Résultat à confirmer',
    private.team_name(v_team) || ' déclare : ' || private.team_name(v_m.team_a_id) || ' ' || v_s.score_a || ' – ' ||
    v_s.score_b || ' ' || private.team_name(v_m.team_b_id) || '. Confirmez ou contestez.', '/matchs/' || p_match, p_match);
  perform private.audit('result.declare', 'match', p_match, v_m.tournament_id,
    jsonb_build_object('result_id', v_id, 'maps', v_s.maps, 'team_id', v_team));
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
    perform private.finalize_match(v_m.id, v_r.maps, false);
    perform private.audit('result.confirm', 'match', v_m.id, v_m.tournament_id, jsonb_build_object('result_id', p_result));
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
    perform private.audit('result.contest', 'match', v_m.id, v_m.tournament_id, jsonb_build_object('result_id', p_result, 'dispute_id', v_dispute));
  end if;
end $$;

create or replace function public.open_dispute(p_match uuid, p_kind public.dispute_kind, p_reason text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user(); v_m public.matches; v_team uuid; v_other uuid; v_id uuid;
begin
  select * into v_m from public.matches where id = p_match for update;
  if not found then raise exception 'Match introuvable.'; end if;
  v_team := private.captain_side(v_m, v_uid);
  if v_team is null then raise exception 'Seuls les capitaines des deux équipes peuvent saisir l''administration.'; end if;
  if char_length(btrim(coalesce(p_reason, ''))) < 5 then raise exception 'Décrivez le problème (5 caractères minimum).'; end if;
  if exists (select 1 from public.match_disputes where match_id = p_match and status = 'open' and team_id = v_team) then
    raise exception 'Votre équipe a déjà un signalement en cours pour ce match.';
  end if;
  insert into public.match_disputes (match_id, team_id, opened_by, kind, reason)
  values (p_match, v_team, v_uid, p_kind, left(btrim(p_reason), 2000)) returning id into v_id;
  if v_m.status not in ('completed', 'forfeit', 'disputed') then
    update public.matches set previous_status = status, status = 'disputed' where id = p_match;
  end if;
  v_other := case when v_team = v_m.team_a_id then v_m.team_b_id else v_m.team_a_id end;
  perform private.notify_admins('dispute', 'Nouveau signalement', private.match_label(p_match) || ' : ' || left(btrim(p_reason), 200),
    '/admin/litiges', p_match);
  perform private.notify_team(v_other, true, 'dispute', 'Signalement à l''administration',
    private.team_name(v_team) || ' a saisi l''administration au sujet de votre match.', '/matchs/' || p_match, p_match);
  perform private.audit('dispute.open', 'match', p_match, v_m.tournament_id, jsonb_build_object('dispute_id', v_id, 'kind', p_kind));
  return v_id;
end $$;

-- Enregistre une capture déjà envoyée dans le stockage privé (chemin « <match>/<fichier> »).
create or replace function public.add_match_evidence(p_match uuid, p_path text, p_result uuid default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user(); v_m public.matches; v_team uuid; v_id uuid;
begin
  select * into v_m from public.matches where id = p_match;
  if not found then raise exception 'Match introuvable.'; end if;
  v_team := private.captain_side(v_m, v_uid);
  if v_team is null and not public.is_admin() then raise exception 'Seuls les capitaines peuvent ajouter une preuve.'; end if;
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
