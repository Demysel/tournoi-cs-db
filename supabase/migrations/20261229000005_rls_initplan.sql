-- =============================================================================
-- Performances (conseiller Supabase « auth_rls_initplan ») : auth.uid() et is_admin() évalués une fois par requête
-- au lieu d'une fois par ligne. Mêmes règles d'accès qu'avant.
-- =============================================================================
alter policy rule_acceptances_read on public.rule_acceptances using (profile_id = (select auth.uid()) or (select public.is_admin()));
alter policy notifications_read on public.notifications using (user_id = (select auth.uid()));
alter policy team_invitations_read on public.team_invitations
  using (profile_id = (select auth.uid()) or private.is_team_member(team_id) or (select public.is_admin()));
alter policy profile_private_read on public.profile_private
  using (id = (select auth.uid()) or private.shares_team_with(id) or (select public.is_admin()));
alter policy roster_requests_read on public.roster_requests
  using (private.is_team_member(team_id) or profile_id = (select auth.uid()) or (select public.is_admin()));
alter policy sanctions_read on public.sanctions
  using (private.is_team_member(team_id) or profile_id = (select auth.uid()) or (select public.is_admin()));
alter policy notification_prefs_own on public.notification_prefs using (user_id = (select auth.uid()));
