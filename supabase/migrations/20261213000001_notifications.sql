-- =============================================================================
-- Addendum 2, §2 : préférences de notification (e-mail par catégorie), réglages globaux
-- (e-mail par catégorie pour tout le site, délai du rappel), rappel avant une rencontre
-- programmée, annonce de la publication du tirage au sort.
-- Le centre de notifications du site reçoit toujours tout ; seuls les e-mails se règlent.
-- =============================================================================

-- Catégorie réglable d'un type de notification ; null = toujours envoyé (discipline, recours, rôle…).
create function private.notif_category(p_kind text) returns text
language sql immutable set search_path = '' as $$
  select case
    when p_kind in ('team_invitation', 'team_invitation_answer', 'team_join', 'team_leave', 'team_removed', 'team_deleted',
                    'roster', 'team_captain', 'registration') then 'team'
    when p_kind in ('proposal', 'proposal_accepted', 'proposal_rejected', 'schedule', 'postpone', 'deadline', 'reminder',
                    'match_soon', 'playoffs', 'match_message', 'match_ready', 'phase') then 'match'
    when p_kind in ('result_to_confirm', 'match_result', 'match_draw', 'dispute', 'dispute_closed') then 'result'
    when p_kind = 'veto' then 'veto'
    when p_kind in ('announcement', 'rules', 'tournament_finished') then 'announcement'
  end;
$$;

create function private.check_categories(p text[]) returns void
language plpgsql immutable set search_path = '' as $$
begin
  if exists (select 1 from unnest(coalesce(p, '{}')) c where c not in ('team', 'match', 'result', 'veto', 'announcement')) then
    raise exception 'Catégorie de notification inconnue.';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Préférences de chaque joueur : catégories dont il ne veut pas l'e-mail.
-- ---------------------------------------------------------------------------
create table public.notification_prefs (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  email_off text[] not null default '{}',
  updated_at timestamptz not null default now()
);
alter table public.notification_prefs enable row level security;
create policy notification_prefs_own on public.notification_prefs for select to authenticated using (user_id = auth.uid());
grant select on public.notification_prefs to authenticated;

create function public.set_my_notification_prefs(p_email_on text[]) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'Connectez-vous.'; end if;
  perform private.check_categories(p_email_on);
  insert into public.notification_prefs (user_id, email_off)
  values (v_uid, array(select c from unnest(array['team', 'match', 'result', 'veto', 'announcement']) c where c <> all (coalesce(p_email_on, '{}'))))
  on conflict (user_id) do update set email_off = excluded.email_off, updated_at = now();
end $$;

-- ---------------------------------------------------------------------------
-- Réglages globaux : e-mails coupés pour tout le site, délai du rappel avant une rencontre.
-- ---------------------------------------------------------------------------
alter table private.app_config
  add column email_off text[] not null default '{}',
  add column match_reminder_hours int not null default 24 check (match_reminder_hours between 0 and 168);

create function public.admin_set_notification_settings(p_email_on text[], p_reminder_hours int) returns void
language plpgsql security definer set search_path = '' as $$
declare v_old private.app_config;
begin
  perform private.require_admin();
  perform private.check_categories(p_email_on);
  if p_reminder_hours is null or p_reminder_hours not between 0 and 168 then
    raise exception 'Délai du rappel : entre 0 (aucun rappel) et 168 heures.';
  end if;
  select * into v_old from private.app_config;
  update private.app_config set
    email_off = array(select c from unnest(array['team', 'match', 'result', 'veto', 'announcement']) c where c <> all (coalesce(p_email_on, '{}'))),
    match_reminder_hours = p_reminder_hours, updated_at = now()
  where id = v_old.id;
  perform private.audit('notifications.settings', 'site', null, null, jsonb_build_object(
    'before', jsonb_build_object('email_off', v_old.email_off, 'match_reminder_hours', v_old.match_reminder_hours),
    'after', (select jsonb_build_object('email_off', email_off, 'match_reminder_hours', match_reminder_hours) from private.app_config)));
end $$;

-- Chaque notification part aussi par e-mail, sauf catégorie coupée pour le site ou par le joueur.
create or replace function private.email_notification() returns trigger
language plpgsql security definer set search_path = '' as $$
declare c private.app_config; v_cat text := private.notif_category(new.kind);
begin
  select * into c from private.app_config;
  if v_cat is not null and (v_cat = any (c.email_off)
     or exists (select 1 from public.notification_prefs p where p.user_id = new.user_id and v_cat = any (p.email_off))) then
    return null;
  end if;
  perform private.send_email((select email from auth.users where id = new.user_id), new.title,
    private.email_html(new.title, replace(private.html(new.body), chr(10), '<br>'),
      case when new.link is not null and c.site_url is not null then 'Voir sur le site' end, c.site_url || new.link));
  return null;
end $$;

-- ---------------------------------------------------------------------------
-- Rappel avant une rencontre programmée : tous les joueurs des deux équipes, une fois par horaire.
-- Les relances existantes deviennent private.send_deadline_reminders ; la tâche planifiée appelle
-- toujours private.send_reminders, qui enchaîne les deux.
-- ---------------------------------------------------------------------------
create table private.match_reminders (
  match_id uuid not null references public.matches (id) on delete cascade,
  slot timestamptz not null,
  sent_at timestamptz not null default now(),
  primary key (match_id, slot)
);

create function private.send_match_reminders() returns int
language plpgsql security definer set search_path = '' as $$
declare v_h int := (select match_reminder_hours from private.app_config); v_n int := 0; v_k int; m record;
begin
  if v_h = 0 or (select maintenance from private.app_config) then return 0; end if;
  for m in select x.id, x.scheduled_at, x.team_a_id, x.team_b_id
           from public.matches x join public.tournaments t on t.id = x.tournament_id
           where t.status = 'in_progress' and t.archived_at is null and not (x.phase = any (t.suspended_phases))
             and x.status = 'scheduled' and x.scheduled_at > now() and x.scheduled_at <= now() + make_interval(hours => v_h) loop
    insert into private.match_reminders (match_id, slot) values (m.id, m.scheduled_at) on conflict do nothing;
    if found then
      insert into public.notifications (user_id, kind, title, body, link, match_id, team_id)
      select tm.profile_id, 'match_soon', 'Rappel : match le ' || private.paris(m.scheduled_at),
        private.match_label(m.id) || ' : rendez-vous le ' || private.paris(m.scheduled_at) || ' (heure de Paris).',
        '/matchs/' || m.id, m.id, tm.team_id
      from public.team_members tm where tm.team_id in (m.team_a_id, m.team_b_id);
      get diagnostics v_k = row_count;
      v_n := v_n + v_k;
    end if;
  end loop;
  return v_n;
end $$;

alter function private.send_reminders() rename to send_deadline_reminders;
create function private.send_reminders() returns int
language sql security definer set search_path = '' as $$
  select private.send_deadline_reminders() + private.send_match_reminders();
$$;

-- ---------------------------------------------------------------------------
-- Publication du tirage au sort : annonce (site et e-mail) à tous.
-- ---------------------------------------------------------------------------
alter function public.admin_validate_draw(uuid) set schema private;
alter function private.admin_validate_draw(uuid) rename to validate_draw;
create function public.admin_validate_draw(p_tournament uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.validate_draw(p_tournament);
  perform private.announce(p_tournament, 'Tirage au sort publié',
    'Les poules de ' || (select name from public.tournaments where id = p_tournament) || ' sont connues : découvrez vos adversaires.',
    '/poules');
end $$;

-- ---------------------------------------------------------------------------
-- Droits (identique aux migrations précédentes).
-- ---------------------------------------------------------------------------
revoke execute on all functions in schema public from public, anon;
grant execute on all functions in schema public to authenticated;
grant execute on function public.is_admin(), public.site_notice(), public.suspended_players(uuid[]), public.team_stats() to anon;
revoke execute on function public.send_auth_email(jsonb) from authenticated;
revoke execute on all functions in schema private from public, anon, authenticated;
grant execute on function private.team_of(uuid), private.is_team_member(uuid), private.shares_team_with(uuid),
  private.is_match_participant(uuid), private.is_match_captain(uuid), private.try_uuid(text) to anon, authenticated;
