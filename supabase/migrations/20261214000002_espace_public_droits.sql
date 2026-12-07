-- Addendum 2, §3, seconde étape (après déploiement du code qui lit public_matches() et public_registrations()) :
-- lecture directe de matches et tournament_registrations réservée à l'administration et aux équipes concernées.

drop policy matches_public_read on public.matches;
create policy matches_read on public.matches for select to authenticated
  using (public.is_admin() or private.is_match_participant(id));

drop policy tournament_registrations_public_read on public.tournament_registrations;
create policy tournament_registrations_read on public.tournament_registrations for select to authenticated
  using (public.is_admin() or private.is_team_member(team_id));
