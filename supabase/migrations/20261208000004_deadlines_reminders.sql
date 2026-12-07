-- =============================================================================
-- Addendum 3/3 : délais et prolongations, matchs bloqués ou en retard, relances
-- automatiques des capitaines, réveil du site de 8 h à 22 h (désactivable dans l'administration).
-- Aucune planification imposée : les dates limites sont indicatives et prolongeables.
-- =============================================================================

alter table public.matches add column deadline timestamptz; -- prolongation accordée par l'administration

create or replace function private.match_deadline(p_match uuid) returns timestamptz
language sql stable security definer set search_path = '' as $$
  select coalesce(m.deadline, r.deadline, case m.phase when 'groups' then s.group_deadline else s.playoff_deadline end)
  from public.matches m
  join public.tournament_rounds r on r.id = m.round_id
  join public.tournament_settings s on s.tournament_id = m.tournament_id
  where m.id = p_match;
$$;

create function public.admin_extend_match(p_match uuid, p_deadline_local text, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_m public.matches; v_old timestamptz; v_new timestamptz := private.paris_ts(p_deadline_local);
begin
  select * into v_m from public.matches where id = p_match for update;
  if not found then raise exception 'Match introuvable.'; end if;
  if v_m.status in ('completed', 'forfeit') then raise exception 'Ce match est terminé.'; end if;
  if char_length(btrim(coalesce(p_note, ''))) < 3 then raise exception 'Justifiez la prolongation (3 caractères minimum).'; end if;
  v_old := private.match_deadline(p_match);
  update public.matches set deadline = v_new where id = p_match;
  perform private.notify_team(t, true, 'deadline', 'Délai du match modifié',
    private.match_label(p_match) || ' : ' || coalesce('à jouer avant le ' || private.paris(private.match_deadline(p_match)), 'plus de date limite propre au match')
    || '. ' || btrim(p_note), '/matchs/' || p_match, p_match)
  from unnest(array[v_m.team_a_id, v_m.team_b_id]) t where t is not null;
  perform private.audit('match.extend', 'match', p_match, v_m.tournament_id, jsonb_build_object(
    'before', jsonb_build_object('deadline', v_old), 'after', jsonb_build_object('deadline', private.match_deadline(p_match)), 'note', p_note));
end $$;

-- ---------------------------------------------------------------------------
-- Matchs à surveiller d'une édition lancée. team_id : l'équipe qui doit agir (null = les deux).
-- ---------------------------------------------------------------------------
create function private.match_alerts(p_tournament uuid)
returns table (match_id uuid, kind text, since timestamptz, team_id uuid)
language sql stable security definer set search_path = '' as $$
  with s as (select response_hours * interval '1 hour' as d from public.tournament_settings where tournament_id = p_tournament),
  m as (
    select mm.*, private.match_deadline(mm.id) as dl from public.matches mm
    where mm.tournament_id = p_tournament and not mm.is_bye and mm.team_a_id is not null and mm.team_b_id is not null
      and mm.status not in ('completed', 'forfeit')
      and exists (select 1 from public.tournaments t where t.id = p_tournament and t.status = 'in_progress'))
  select m.id, 'late', m.dl, null::uuid from m where m.dl < now()
  union all
  select m.id, 'deadline_soon', m.dl, null from m
  where m.dl between now() and now() + interval '48 hours' and m.scheduled_at is null
  union all
  select p.match_id, 'proposal_unanswered', p.created_at, case when p.team_id = m.team_a_id then m.team_b_id else m.team_a_id end
  from public.match_scheduling_proposals p join m on m.id = p.match_id cross join s
  where p.status = 'pending' and p.created_at < now() - s.d
  union all
  select r.match_id, 'result_unconfirmed', r.created_at, case when r.team_id = m.team_a_id then m.team_b_id else m.team_a_id end
  from public.match_results r join m on m.id = r.match_id cross join s
  where r.status = 'pending' and r.created_at < now() - s.d
  union all
  select m.id, case when m.status = 'replay_needed' then 'replay_needed' else 'no_activity' end, m.updated_at, null
  from m cross join s where m.status in ('to_schedule', 'replay_needed', 'postponed') and m.updated_at < now() - s.d
  union all
  select m.id, 'disputed', m.updated_at, null from m where m.status = 'disputed';
$$;

create function public.admin_match_alerts(p_tournament uuid)
returns table (match_id uuid, kind text, since timestamptz, team_id uuid)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_admin();
  return query select * from private.match_alerts(p_tournament);
end $$;

-- Relances : au plus une par match et par équipe toutes les 24 h, au capitaine concerné.
create function private.send_reminders() returns int
language plpgsql security definer set search_path = '' as $$
declare v_n int := 0; v_k int; v_t uuid; a record;
begin
  for v_t in select id from public.tournaments where status = 'in_progress' and archived_at is null loop
    for a in select x.*, m.team_a_id, m.team_b_id from private.match_alerts(v_t) x join public.matches m on m.id = x.match_id
             where x.kind <> 'disputed' loop
      insert into public.notifications (user_id, kind, title, body, link, match_id, team_id)
      select t.captain_id, 'reminder',
        case a.kind
          when 'late' then 'Match en retard'
          when 'deadline_soon' then 'Rappel : date limite proche'
          when 'proposal_unanswered' then 'Rappel : créneau en attente de votre réponse'
          when 'result_unconfirmed' then 'Rappel : résultat à confirmer'
          when 'replay_needed' then 'Rappel : partie de départage à planifier'
          else 'Rappel : match à planifier' end,
        private.match_label(a.match_id) || case a.kind
          when 'late' then ' : la date limite est dépassée. Contactez votre adversaire ou demandez une prolongation à l''administration.'
          when 'deadline_soon' then ' : à jouer avant le ' || private.paris(a.since) || '. Proposez un créneau.'
          when 'proposal_unanswered' then ' : acceptez ou refusez le créneau proposé.'
          when 'result_unconfirmed' then ' : confirmez ou contestez le résultat déclaré.'
          when 'replay_needed' then ' : le match est nul, proposez un créneau pour la partie de départage.'
          else ' : aucun créneau proposé pour le moment.' end,
        '/matchs/' || a.match_id, a.match_id, t.id
      from public.teams t
      where t.id = any (case when a.team_id is not null then array[a.team_id] else array[a.team_a_id, a.team_b_id] end)
        and t.captain_id is not null
        and not exists (select 1 from public.notifications n where n.match_id = a.match_id and n.team_id = t.id
                        and n.kind = 'reminder' and n.created_at > now() - interval '24 hours');
      get diagnostics v_k = row_count;
      v_n := v_n + v_k;
    end loop;
  end loop;
  return v_n;
end $$;

-- ---------------------------------------------------------------------------
-- Réveil du site (hébergement gratuit qui s'endort) : un appel toutes les 10 minutes de
-- 8 h à 22 h, heure de Paris, si l'option est active (Administration → Réglages du site).
-- ---------------------------------------------------------------------------
create function private.keep_awake() returns void
language plpgsql security definer set search_path = '' as $$
declare c private.app_config;
begin
  select * into c from private.app_config;
  if c.keep_awake and c.site_url is not null
     and extract(hour from now() at time zone 'Europe/Paris') between 8 and 21 then
    perform net.http_get(c.site_url || '/api/ping');
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Inscriptions et invitations : l'équipe appartient à l'édition ; titulaires selon l'édition ;
-- SteamID64 et lien de profil obligatoires pour chaque joueur.
-- ---------------------------------------------------------------------------
create or replace function public.invite_player(p_team uuid, p_profile uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_captain(p_team); v_id uuid;
begin
  if p_profile = v_uid then raise exception 'Vous êtes déjà dans l''équipe.'; end if;
  if private.team_locked(p_team) then raise exception 'Les inscriptions sont closes : la composition est figée.'; end if;
  if not exists (select 1 from public.profiles where id = p_profile and is_active) then raise exception 'Joueur introuvable.'; end if;
  if exists (select 1 from public.team_members where profile_id = p_profile
             and tournament_id = (select tournament_id from public.teams where id = p_team)) then
    raise exception 'Ce joueur appartient déjà à une équipe de cette édition.';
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

create or replace function public.register_team(p_tournament uuid, p_team uuid, p_rules_id uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_captain(p_team);
  v_t public.tournaments; v_s public.tournament_settings; v_team public.teams;
  v_reg public.tournament_registrations; v_rules uuid; v_starters int; v_subs int; v_id uuid;
begin
  select * into v_t from public.tournaments where id = p_tournament;
  if not found then raise exception 'Tournoi introuvable.'; end if;
  perform private.require_open_edition(p_tournament);
  select * into v_s from public.tournament_settings where tournament_id = p_tournament;
  select * into v_team from public.teams where id = p_team;
  if v_team.tournament_id <> p_tournament then raise exception 'Cette équipe a été créée pour une autre édition.'; end if;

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
  if v_starters <> v_s.starters then
    raise exception 'Il faut exactement % titulaires (votre équipe en compte %).', v_s.starters, v_starters;
  end if;
  if v_subs > v_s.max_substitutes then raise exception 'Trop de remplaçants : % au maximum.', v_s.max_substitutes; end if;
  if exists (select 1 from public.team_members tm join public.profiles p on p.id = tm.profile_id
             where tm.team_id = p_team and not p.is_active) then
    raise exception 'Un membre de l''équipe a un compte désactivé.';
  end if;
  if exists (select 1 from public.team_members tm left join public.profile_private pp on pp.id = tm.profile_id
             where tm.team_id = p_team and (pp.steam_id64 is null or pp.steam_profile_url is null)) then
    raise exception 'Chaque joueur doit renseigner son SteamID64 et le lien de son profil Steam (page Profil).';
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

create or replace function public.admin_add_registration(p_tournament uuid, p_team uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_id uuid;
begin
  perform private.require_open_edition(p_tournament);
  if (select phase from public.tournaments where id = p_tournament) is not null then
    raise exception 'La compétition a commencé : les inscriptions sont figées.';
  end if;
  if not exists (select 1 from public.teams where id = p_team) then raise exception 'Équipe introuvable.'; end if;
  if (select tournament_id from public.teams where id = p_team) <> p_tournament then
    raise exception 'Cette équipe a été créée pour une autre édition.';
  end if;
  insert into public.tournament_registrations (tournament_id, team_id, status, registered_by, decided_at, decided_by)
  values (p_tournament, p_team, 'approved', v_uid, now(), v_uid)
  on conflict (tournament_id, team_id) do update set status = 'approved', decided_at = now(), decided_by = v_uid, note = null
  returning id into v_id;
  perform private.notify_team(p_team, false, 'registration', 'Inscription validée', 'L''administration a inscrit votre équipe au tournoi.', '/tournoi');
  perform private.audit('registration.admin_add', 'registration', v_id, p_tournament, jsonb_build_object('team_id', p_team));
  return v_id;
end $$;

create or replace function public.admin_remove_registration(p_registration uuid, p_reason text) returns int
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_r public.tournament_registrations; v_m uuid; v_n int := 0;
begin
  select * into v_r from public.tournament_registrations where id = p_registration for update;
  if not found then raise exception 'Inscription introuvable.'; end if;
  perform private.require_open_edition(v_r.tournament_id);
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

-- Correctif : PostgREST (pg_safeupdate) refuse un UPDATE sans WHERE ; la table n'a qu'une ligne.
create or replace function public.admin_update_site_config(p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare v_old private.app_config;
begin
  perform private.require_admin();
  select * into v_old from private.app_config;
  update private.app_config set
    site_url = case when p ? 'site_url' then nullif(rtrim(btrim(p ->> 'site_url'), '/'), '') else site_url end,
    mail_from = case when p ? 'mail_from' then nullif(btrim(p ->> 'mail_from'), '') else mail_from end,
    mail_from_name = coalesce(nullif(btrim(p ->> 'mail_from_name'), ''), mail_from_name),
    keep_awake = coalesce((p ->> 'keep_awake')::boolean, keep_awake),
    updated_at = now()
  where id = v_old.id;
  perform private.audit('site.config', 'site', null, null,
    jsonb_build_object('before', to_jsonb(v_old) - 'id', 'after', (select to_jsonb(c) - 'id' from private.app_config c)));
end $$;

create extension if not exists pg_cron with schema pg_catalog;
select cron.schedule('tournoi-relances', '7 * * * *', 'select private.send_reminders()');
select cron.schedule('tournoi-reveil', '*/10 * * * *', 'select private.keep_awake()');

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
