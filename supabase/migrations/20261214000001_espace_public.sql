-- =============================================================================
-- Addendum 2, §3 : l'espace public ne publie ni litige, ni résultat non confirmé, ni information interne.
-- Les scores ne sont écrits dans public.matches qu'à la confirmation (déjà le cas) ; restaient lisibles
-- sans connexion le statut « litige » d'un match et les motifs / refus d'inscription.
-- Lecture directe des tables réservée à l'administration et aux équipes concernées ; tout le reste lit
-- public.public_matches() et public.public_registrations(), qui masquent ces champs.
-- =============================================================================

drop policy matches_public_read on public.matches;
create policy matches_read on public.matches for select to authenticated
  using (public.is_admin() or private.is_match_participant(id));

-- Litige présenté comme un résultat en attente de validation, hors administration et équipes du match.
create function public.public_matches() returns setof public.matches
language sql stable security definer set search_path = '' as $$
  select case when (m.status = 'disputed' or m.previous_status = 'disputed') and not (public.is_admin() or private.is_match_participant(m.id))
    then jsonb_populate_record(m, jsonb_build_object('status', case when m.status = 'disputed' then 'result_pending' else m.status::text end,
                                                     'previous_status', null))
    else m end
  from public.matches m;
$$;

drop policy tournament_registrations_public_read on public.tournament_registrations;
create policy tournament_registrations_read on public.tournament_registrations for select to authenticated
  using (public.is_admin() or private.is_team_member(team_id));

-- Public : inscriptions validées ou en attente, sans note ni auteurs ; refus et retraits restent internes.
create function public.public_registrations() returns setof public.tournament_registrations
language sql stable security definer set search_path = '' as $$
  select case when public.is_admin() or private.is_team_member(r.team_id) then r
    else jsonb_populate_record(r, '{"note": null, "registered_by": null, "decided_by": null}') end
  from public.tournament_registrations r
  where r.status in ('approved', 'pending') or public.is_admin() or private.is_team_member(r.team_id);
$$;

-- ---------------------------------------------------------------------------
-- Droits (identique aux migrations précédentes) ; ces deux lectures sont publiques.
-- ---------------------------------------------------------------------------
revoke execute on all functions in schema public from public, anon;
grant execute on all functions in schema public to authenticated;
grant execute on function public.is_admin(), public.site_notice(), public.suspended_players(uuid[]), public.team_stats(),
  public.public_matches(), public.public_registrations() to anon;
revoke execute on function public.send_auth_email(jsonb) from authenticated;
revoke execute on all functions in schema private from public, anon, authenticated;
grant execute on function private.team_of(uuid), private.is_team_member(uuid), private.shares_team_with(uuid),
  private.is_match_participant(uuid), private.is_match_captain(uuid), private.try_uuid(text) to anon, authenticated;
