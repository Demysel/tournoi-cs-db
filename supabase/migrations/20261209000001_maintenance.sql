-- =============================================================================
-- Addendum 2, §7 : mode maintenance, suspension d'une phase, suppression d'une édition de test.
-- - Maintenance : bloque pour tous (administration comprise) les inscriptions, la saisie des
--   résultats et la création de matchs ; rien n'est supprimé ; bandeau sur toutes les pages.
-- - Suspension d'une phase : gèle les créneaux et les résultats des joueurs pour les matchs de
--   cette phase ; l'administration garde la main ; les équipes sont prévenues.
-- - Suppression d'une édition : super-administrateur seulement, nom de l'édition tapé en confirmation.
-- Chaque action est inscrite au journal.
-- =============================================================================

alter table private.app_config
  add column maintenance boolean not null default false,
  add column maintenance_message text check (maintenance_message is null or char_length(maintenance_message) <= 500);

alter table public.tournaments
  add column suspended_phases public.tournament_phase[] not null default '{}';

-- Bandeau public : visible sans connexion, rien d'autre que l'état et le message.
create function public.site_notice() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('maintenance', maintenance, 'message', case when maintenance then maintenance_message end)
  from private.app_config;
$$;

create function public.admin_set_maintenance(p_on boolean, p_message text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare v_old private.app_config; v_msg text := nullif(btrim(coalesce(p_message, '')), '');
begin
  perform private.require_admin();
  if char_length(v_msg) > 500 then raise exception 'Message trop long (500 caractères maximum).'; end if;
  select * into v_old from private.app_config;
  update private.app_config set maintenance = coalesce(p_on, false), maintenance_message = v_msg, updated_at = now()
  where id = v_old.id;
  perform private.audit(case when p_on then 'site.maintenance_on' else 'site.maintenance_off' end, 'site', null, null,
    jsonb_build_object('message', v_msg, 'before', jsonb_build_object('maintenance', v_old.maintenance, 'message', v_old.maintenance_message)));
end $$;

-- Garde-fou en base : quel que soit le chemin (joueur, administration, fonction interne).
-- Sur les matchs : création, et changement de vainqueur (résultat, forfait).
create function private.guard_maintenance() returns trigger
language plpgsql security definer set search_path = '' as $$
declare c private.app_config;
begin
  select * into c from private.app_config;
  if not c.maintenance then return new; end if;
  if tg_table_name = 'matches' and tg_op = 'UPDATE' then
    if new.winner_id is not distinct from old.winner_id then return new; end if; -- ni résultat ni forfait
  end if;
  raise exception 'Site en maintenance : %',
    coalesce(c.maintenance_message, 'inscriptions, résultats et création de matchs sont suspendus. Réessayez plus tard.');
end $$;
create trigger registrations_maintenance before insert on public.tournament_registrations
  for each row execute function private.guard_maintenance();
create trigger teams_maintenance before insert on public.teams
  for each row execute function private.guard_maintenance();
create trigger results_maintenance before insert or update on public.match_results
  for each row execute function private.guard_maintenance();
create trigger matches_maintenance before insert or update on public.matches
  for each row execute function private.guard_maintenance();

-- Phase suspendue : créneaux et résultats gelés pour les joueurs (l'administration n'est pas bloquée).
-- Le salon du match et les signalements restent ouverts.
create function private.guard_suspended() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.matches m join public.tournaments t on t.id = m.tournament_id
             where m.id = new.match_id and m.phase = any (t.suspended_phases))
     and not public.is_admin() then
    raise exception 'Phase suspendue par l''organisation : créneaux et résultats de ce match sont gelés jusqu''à la reprise.';
  end if;
  return new;
end $$;
create trigger proposals_suspended before insert or update on public.match_scheduling_proposals
  for each row execute function private.guard_suspended();
create trigger results_suspended before insert or update on public.match_results
  for each row execute function private.guard_suspended();

create function public.admin_suspend_phase(p_tournament uuid, p_phase public.tournament_phase, p_suspend boolean, p_reason text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v_t public.tournaments; v_team uuid; v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_label text := case p_phase when 'groups' then 'phase de poules' else 'phase finale' end;
begin
  perform private.require_admin();
  perform private.require_open_edition(p_tournament);
  select * into v_t from public.tournaments where id = p_tournament for update;
  if not found then raise exception 'Édition introuvable.'; end if;
  if p_suspend and char_length(coalesce(v_reason, '')) < 5 then
    raise exception 'Indiquez la raison de la suspension (5 caractères minimum) : elle est envoyée aux équipes.';
  end if;
  if (p_phase = any (v_t.suspended_phases)) = p_suspend then
    raise exception '%', case when p_suspend then 'Cette phase est déjà suspendue.' else 'Cette phase n''est pas suspendue.' end;
  end if;
  update public.tournaments
  set suspended_phases = case when p_suspend then array_append(suspended_phases, p_phase) else array_remove(suspended_phases, p_phase) end
  where id = p_tournament;
  for v_team in select team_id from public.tournament_registrations where tournament_id = p_tournament and status = 'approved' loop
    perform private.notify_team(v_team, false, 'phase',
      case when p_suspend then 'Suspension de la ' || v_label else 'Reprise de la ' || v_label end,
      case when p_suspend
        then 'Motif : ' || v_reason || '. Les créneaux et les résultats des matchs de cette phase sont gelés jusqu''à la reprise ; le salon du match reste ouvert.'
        else 'Vous pouvez de nouveau planifier et déclarer vos matchs.' || coalesce(' ' || v_reason, '') end,
      '/espace');
  end loop;
  perform private.audit(case when p_suspend then 'phase.suspend' else 'phase.resume' end, 'tournament', p_tournament, p_tournament,
    jsonb_build_object('phase', p_phase, 'reason', v_reason));
end $$;

-- Relances : aucune pendant la maintenance ni pour une phase suspendue.
create or replace function private.send_reminders() returns int
language plpgsql security definer set search_path = '' as $$
declare v_n int := 0; v_k int; v_t uuid; v_s public.tournament_phase[]; a record;
begin
  if (select maintenance from private.app_config) then return 0; end if;
  for v_t, v_s in select id, suspended_phases from public.tournaments where status = 'in_progress' and archived_at is null loop
    for a in select x.*, m.team_a_id, m.team_b_id from private.match_alerts(v_t) x join public.matches m on m.id = x.match_id
             where x.kind <> 'disputed' and not (m.phase = any (v_s)) loop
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

-- Suppression définitive d'une édition (éditions créées pour des essais). Renvoie les fichiers
-- (captures, logos) que la page supprime ensuite par l'API Storage : la base ne peut pas effacer
-- les fichiers eux-mêmes.
create function public.admin_delete_tournament(p_tournament uuid, p_confirm text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_t public.tournaments; v_matches uuid[]; v_teams uuid[]; v_files jsonb;
begin
  perform private.require_superadmin();
  select * into v_t from public.tournaments where id = p_tournament for update;
  if not found then raise exception 'Édition introuvable.'; end if;
  if btrim(coalesce(p_confirm, '')) <> v_t.name then
    raise exception 'Confirmation incorrecte : tapez exactement le nom de l''édition (« % »).', v_t.name;
  end if;
  v_matches := array(select id from public.matches where tournament_id = p_tournament);
  v_teams := array(select id from public.teams where tournament_id = p_tournament);
  v_files := jsonb_build_object(
    'evidence', coalesce((select jsonb_agg(o.name) from storage.objects o where o.bucket_id = 'match-evidence'
                          and private.try_uuid((storage.foldername(o.name))[1]) = any (v_matches)), '[]'::jsonb),
    'logos', coalesce((select jsonb_agg(o.name) from storage.objects o where o.bucket_id = 'team-logos'
                       and private.try_uuid((storage.foldername(o.name))[1]) = any (v_teams)), '[]'::jsonb));
  update public.tournaments set archived_at = null where id = p_tournament; -- lève le verrou des éditions archivées
  delete from public.matches where tournament_id = p_tournament;            -- avant les équipes (références restrictives)
  delete from public.group_teams where tournament_id = p_tournament;
  delete from public.announcements where tournament_id = p_tournament;
  delete from public.tournaments where id = p_tournament;                   -- le reste suit en cascade
  perform private.audit('tournament.delete', 'tournament', p_tournament, null, jsonb_build_object(
    'name', v_t.name, 'slug', v_t.slug, 'year', v_t.year, 'status', v_t.status,
    'teams', cardinality(v_teams), 'matches', cardinality(v_matches)));
  return v_files;
end $$;

-- Captures d'un match supprimé : effaçables par l'administration (et seulement dans ce cas).
create policy evidence_delete_orphans on storage.objects for delete to authenticated
  using (bucket_id = 'match-evidence' and public.is_admin()
         and not exists (select 1 from public.matches m where m.id = private.try_uuid((storage.foldername(name))[1])));

-- Correctif : dans la sous-requête, « name » désignait le nom de l'équipe et non le chemin du
-- fichier ; le capitaine ne pouvait donc pas déposer son logo (seule l'administration le pouvait).
drop policy logos_insert on storage.objects;
drop policy logos_update on storage.objects;
drop policy logos_delete on storage.objects;
create policy logos_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'team-logos' and (public.is_admin() or exists (
    select 1 from public.teams t where t.id = private.try_uuid((storage.foldername(objects.name))[1]) and t.captain_id = auth.uid())));
create policy logos_update on storage.objects for update to authenticated
  using (bucket_id = 'team-logos' and (public.is_admin() or exists (
    select 1 from public.teams t where t.id = private.try_uuid((storage.foldername(objects.name))[1]) and t.captain_id = auth.uid())));
create policy logos_delete on storage.objects for delete to authenticated
  using (bucket_id = 'team-logos' and (public.is_admin() or exists (
    select 1 from public.teams t where t.id = private.try_uuid((storage.foldername(objects.name))[1]) and t.captain_id = auth.uid())));

-- ---------------------------------------------------------------------------
-- Droits : fonctions RPC réservées aux connectés ; schéma private fermé.
-- ---------------------------------------------------------------------------
revoke execute on all functions in schema public from public, anon;
grant execute on all functions in schema public to authenticated;
grant execute on function public.is_admin(), public.site_notice() to anon;
revoke execute on function public.send_auth_email(jsonb) from authenticated;
revoke execute on all functions in schema private from public, anon, authenticated;
grant execute on function
  private.team_of(uuid), private.is_team_member(uuid), private.shares_team_with(uuid),
  private.is_match_participant(uuid), private.is_match_captain(uuid), private.try_uuid(text)
  to anon, authenticated;
