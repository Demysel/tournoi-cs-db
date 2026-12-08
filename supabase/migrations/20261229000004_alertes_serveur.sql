-- =============================================================================
-- Mode serveur (audit) : un match n'obtient un serveur qu'une fois son veto terminé, et rien ne prévenait personne.
-- Chaque minute, quand le site attribue lui-même les serveurs :
-- * 30 minutes avant, veto pas terminé : les capitaines des deux équipes sont prévenus (site, e-mail selon leurs
--   préférences, salon Discord de l'équipe) ;
-- * 5 minutes avant, toujours pas de serveur : l'administration est alertée avec la raison (veto ou aucun serveur libre).
-- Une fois par match et par horaire (un match reprogrammé est de nouveau surveillé).
-- =============================================================================
create table private.server_alerts (
  match_id uuid not null references public.matches (id) on delete cascade,
  scheduled_at timestamptz not null,
  kind text not null check (kind in ('veto', 'admin')),
  primary key (match_id, scheduled_at, kind)
);

create function private.server_alerts_cron() returns int
language plpgsql security definer set search_path = '' as $$
declare r record; v_n int := 0; v_veto boolean;
begin
  if not public.servers_auto() then return 0; end if;
  for r in select m.* from public.matches m
    where m.status = 'scheduled' and not m.is_bye and m.team_a_id is not null and m.team_b_id is not null
      and m.scheduled_at > now() and m.scheduled_at <= now() + interval '30 minutes'
      and not exists (select 1 from private.match_servers ms where ms.match_id = m.id)
  loop
    v_veto := jsonb_array_length(private.server_maps(r.id)) > 0;
    if not v_veto and not exists (select 1 from private.server_alerts a where a.match_id = r.id and a.scheduled_at = r.scheduled_at and a.kind = 'veto') then
      insert into private.server_alerts values (r.id, r.scheduled_at, 'veto');
      perform private.notify_team(t, true, 'veto', 'Veto des cartes à terminer',
        private.match_label(r.id) || ' commence à ' || to_char(r.scheduled_at at time zone 'Europe/Paris', 'HH24:MI')
          || ' : terminez le veto dès maintenant, le serveur de jeu n''est attribué qu''une fois le veto terminé.',
        '/matchs/' || r.id, r.id)
      from unnest(array[r.team_a_id, r.team_b_id]) t;
      v_n := v_n + 1;
    end if;
    if r.scheduled_at <= now() + interval '5 minutes'
       and not exists (select 1 from private.server_alerts a where a.match_id = r.id and a.scheduled_at = r.scheduled_at and a.kind = 'admin') then
      insert into private.server_alerts values (r.id, r.scheduled_at, 'admin');
      perform private.notify_admins('server', 'Match sans serveur de jeu', private.match_label(r.id) || ' commence à '
        || to_char(r.scheduled_at at time zone 'Europe/Paris', 'HH24:MI') || ' : '
        || case when v_veto then 'aucun serveur libre. Libérez un serveur ou faites jouer le match en partie privée.'
                else 'veto des cartes pas terminé. Relancez les capitaines ou intervenez sur le veto.' end,
        '/admin/matchs?match=' || r.id, r.id);
      v_n := v_n + 1;
    end if;
  end loop;
  delete from private.server_alerts where scheduled_at < now() - interval '30 days';
  return v_n;
end $$;
select cron.schedule('tournoi-alertes-serveur', '* * * * *', 'select private.server_alerts_cron()');

-- Droits (identique aux migrations précédentes).
revoke execute on all functions in schema public from public, anon;
grant execute on all functions in schema public to authenticated;
grant execute on function public.is_admin(), public.site_notice(), public.suspended_players(uuid[]), public.team_stats(),
  public.public_matches(), public.public_registrations(), public.server_match_config(int, text),
  public.server_event(int, text, jsonb), public.server_load(int, text), public.server_load_result(int, text, text),
  public.servers_auto(), public.discord_sync_state(text), public.discord_sync_save(text, jsonb, jsonb, timestamptz, text),
  public.discord_ticket_info() to anon;
revoke execute on function public.send_auth_email(jsonb) from authenticated;
grant execute on function public.send_auth_email(jsonb) to supabase_auth_admin;
revoke execute on all functions in schema private from public, anon, authenticated;
grant execute on function private.team_of(uuid), private.is_team_member(uuid), private.shares_team_with(uuid),
  private.is_match_participant(uuid), private.is_match_captain(uuid), private.try_uuid(text),
  private.match_completed(uuid) to anon, authenticated;
