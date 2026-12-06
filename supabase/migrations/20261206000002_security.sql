-- =============================================================================
-- Sécurité : fonctions d'aide, création du profil à l'inscription, RLS, droits.
-- Principe : lecture via RLS, AUCUNE écriture directe sur les tables pour
-- anon/authenticated ; toute modification passe par une fonction (0003).
-- =============================================================================

-- --------------------------------------------------------------------------
-- Fonctions d'aide (schéma private, non exposé par l'API)
-- --------------------------------------------------------------------------
create function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'admin' and is_active
  );
$$;

create function private.team_of(p_profile uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select team_id from public.team_members where profile_id = p_profile;
$$;

create function private.is_team_member(p_team uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.team_members where team_id = p_team and profile_id = auth.uid());
$$;

create function private.shares_team_with(p_profile uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.team_members a
    join public.team_members b on b.team_id = a.team_id
    where a.profile_id = auth.uid() and b.profile_id = p_profile
  );
$$;

create function private.is_match_participant(p_match uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.matches m
    join public.team_members tm on tm.team_id in (m.team_a_id, m.team_b_id)
    where m.id = p_match and tm.profile_id = auth.uid()
  );
$$;

create function private.is_match_captain(p_match uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.matches m
    join public.teams t on t.id in (m.team_a_id, m.team_b_id)
    where m.id = p_match and t.captain_id = auth.uid()
  );
$$;

create function private.try_uuid(p text) returns uuid
language plpgsql immutable set search_path = '' as $$
begin return p::uuid; exception when others then return null; end $$;

-- --------------------------------------------------------------------------
-- Création du profil à l'inscription (Supabase Auth).
-- Les métadonnées sont nettoyées ; le rôle est TOUJOURS « player » :
-- aucune métadonnée ne permet de devenir administrateur.
-- --------------------------------------------------------------------------
create function private.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  m jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  v_agency uuid := private.try_uuid(m ->> 'agency_id');
  v_steam text := left(btrim(coalesce(m ->> 'steam_name', '')), 32);
  v_sid text := btrim(coalesce(m ->> 'steam_id64', ''));
begin
  if v_agency is not null and not exists (select 1 from public.agencies where id = v_agency) then
    v_agency := null;
  end if;
  if char_length(v_steam) < 2 then v_steam := 'Joueur'; end if;
  if v_sid !~ '^7656119[0-9]{10}$' then v_sid := null; end if;

  insert into public.profiles (id, steam_name, agency_id) values (new.id, v_steam, v_agency);
  insert into public.profile_private (id, first_name, last_name, steam_id64)
  values (new.id,
          left(btrim(coalesce(m ->> 'first_name', '')), 60),
          left(btrim(coalesce(m ->> 'last_name', '')), 60),
          v_sid);
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function private.handle_new_user();

-- --------------------------------------------------------------------------
-- RLS : activée partout
-- --------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array[
    'agencies','profiles','profile_private','teams','team_invite_codes','team_members','team_invitations',
    'tournaments','tournament_settings','rules','rule_acceptances','tournament_registrations',
    'groups','group_teams','tournament_rounds','matches','bracket_slots',
    'match_scheduling_proposals','match_results','match_disputes','match_evidence',
    'standings','notifications','audit_logs'
  ] loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;

-- Données publiques du tournoi : lisibles par tous (visiteurs compris).
do $$
declare t text;
begin
  foreach t in array array[
    'agencies','profiles','teams','team_members','tournaments','tournament_settings',
    'tournament_registrations','groups','group_teams','tournament_rounds','matches',
    'bracket_slots','standings'
  ] loop
    execute format('create policy "%s_public_read" on public.%I for select to anon, authenticated using (true)', t, t);
  end loop;
end $$;

-- Identité réelle : soi-même, ses coéquipiers, l'administration.
create policy profile_private_read on public.profile_private for select to authenticated
  using (id = auth.uid() or private.shares_team_with(id) or public.is_admin());

-- Règlement : version publiée pour tous, brouillon pour l'administration.
create policy rules_read on public.rules for select to anon, authenticated
  using (status = 'published' or public.is_admin());

create policy rule_acceptances_read on public.rule_acceptances for select to authenticated
  using (profile_id = auth.uid() or public.is_admin());

create policy team_invite_codes_read on public.team_invite_codes for select to authenticated
  using (private.is_team_member(team_id) or public.is_admin());

create policy team_invitations_read on public.team_invitations for select to authenticated
  using (profile_id = auth.uid() or private.is_team_member(team_id) or public.is_admin());

-- Coulisses d'un match : les membres des deux équipes et l'administration.
create policy proposals_read on public.match_scheduling_proposals for select to authenticated
  using (private.is_match_participant(match_id) or public.is_admin());
create policy results_read on public.match_results for select to authenticated
  using (private.is_match_participant(match_id) or public.is_admin());
create policy disputes_read on public.match_disputes for select to authenticated
  using (private.is_match_participant(match_id) or public.is_admin());
create policy evidence_read on public.match_evidence for select to authenticated
  using (private.is_match_participant(match_id) or public.is_admin());

create policy notifications_read on public.notifications for select to authenticated
  using (user_id = auth.uid());

create policy audit_logs_read on public.audit_logs for select to authenticated
  using (public.is_admin());

-- --------------------------------------------------------------------------
-- Droits : lecture seule pour l'API, écriture exclusivement par fonctions.
-- --------------------------------------------------------------------------
revoke all on all tables in schema public from anon, authenticated;
grant select on all tables in schema public to anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;

alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;

grant usage on schema private to anon, authenticated;
revoke execute on all functions in schema private from public, anon, authenticated;
grant execute on function
  private.team_of(uuid), private.is_team_member(uuid), private.shares_team_with(uuid),
  private.is_match_participant(uuid), private.is_match_captain(uuid), private.try_uuid(text)
  to anon, authenticated;
revoke execute on function public.is_admin() from public;
grant execute on function public.is_admin() to anon, authenticated;
