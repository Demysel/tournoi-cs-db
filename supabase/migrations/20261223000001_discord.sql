-- =============================================================================
-- Discord (demande de l'utilisateur) : le site publie dans un serveur Discord, par webhooks.
-- Salons publics : annonces (annonces et étapes du tournoi), matchs (date fixée, « le match commence »),
-- résultats (résultats confirmés seulement : terminé ou forfait). Salon privé : organisation (alertes de l'administration).
-- Jamais de nom réel, de litige ni de résultat non confirmé dans les salons publics.
-- Les adresses des webhooks sont secrètes : gardées ici, jamais renvoyées au navigateur. Elles sont créées par
-- le robot Discord du site (route /api/discord/configurer, jeton dans Render), ou collées à la main.
-- Envoi par pg_net après validation de la transaction ; une erreur d'envoi ne bloque jamais l'action du site.
-- =============================================================================
alter table private.app_config add column discord jsonb; -- {guild, annonces, matchs, resultats, organisation}

create table private.discord_log (
  id bigserial primary key,
  channel text not null,
  content text not null,
  request_id bigint,
  created_at timestamptz not null default now()
);

create table private.discord_started ( -- « le match commence » : une fois par match et par horaire
  match_id uuid not null references public.matches (id) on delete cascade,
  scheduled_at timestamptz not null,
  primary key (match_id, scheduled_at)
);

-- Lien sans aperçu (chevrons) vers une page du site ; rien si l'adresse du site n'est pas réglée.
create function private.discord_link(p_path text) returns text
language sql stable set search_path = '' as $$
  select coalesce(E'\n<' || (select site_url from private.app_config) || p_path || '>', '');
$$;

create function private.discord_post(p_channel text, p_content text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_url text := (select discord ->> p_channel from private.app_config); v_req bigint;
begin
  if v_url is null or coalesce(btrim(p_content), '') = '' then return; end if;
  begin
    v_req := net.http_post(v_url,
      body := jsonb_build_object('content', left(p_content, 2000), 'username', 'Tournoi CS2',
                                 'allowed_mentions', jsonb_build_object('parse', '[]'::jsonb)),
      timeout_milliseconds := 10000);
  exception when others then v_req := null; -- Discord ne doit jamais bloquer le site
  end;
  insert into private.discord_log (channel, content, request_id) values (p_channel, left(p_content, 2000), v_req);
  delete from private.discord_log where created_at < now() - interval '30 days';
end $$;

-- Alertes de l'administration : aussi dans le salon privé #organisation.
create or replace function private.notify_admins(p_kind text, p_title text, p_body text, p_link text, p_match uuid default null)
returns void language plpgsql security definer set search_path = '' as $$
begin
  insert into public.notifications (user_id, kind, title, body, link, match_id, created_by)
  select p.id, p_kind, left(p_title, 140), left(coalesce(p_body, ''), 2000), p_link, p_match,
         (select id from public.profiles where id = auth.uid())
  from public.profiles p where p.role in ('admin', 'superadmin') and p.is_active;
  perform private.discord_post('organisation', '🔔 **' || p_title || '**' || coalesce(E'\n' || nullif(p_body, ''), '')
    || coalesce(private.discord_link(p_link), ''));
end $$;

-- Annonces (manuelles et étapes : inscriptions, clôture, tirage, lancement, règlement) → #annonces.
create function private.discord_announcement() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.discord_post('annonces', '📢 **' || new.title || '**'
    || coalesce(E'\n' || left(nullif(new.body, ''), 1700), '') || coalesce(private.discord_link(new.link), ''));
  return null;
end $$;
create trigger discord_announcement after insert on public.announcements
  for each row execute function private.discord_announcement();

-- Matchs (BO1 : score en manches, sinon en cartes avec le détail) : date fixée ou changée → #matchs ; résultat confirmé (terminé ou forfait) → #résultats.
create function private.discord_match() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_a text; v_b text; v_maps text;
begin
  if new.is_bye or new.team_a_id is null or new.team_b_id is null then return null; end if;
  v_a := private.team_name(new.team_a_id); v_b := private.team_name(new.team_b_id);
  if new.status = 'scheduled' and new.scheduled_at is not null
     and (old.status is distinct from 'scheduled' or old.scheduled_at is distinct from new.scheduled_at) then
    perform private.discord_post('matchs', '📅 **' || v_a || '** vs **' || v_b || '** · ' || upper(new.format::text)
      || E'\n' || case when old.status = 'scheduled' then 'Nouvel horaire : ' else '' end || 'le ' || private.paris(new.scheduled_at)
      || private.discord_link('/matchs/' || new.id));
  elsif new.status in ('completed', 'forfeit') and old.status not in ('completed', 'forfeit') and new.winner_id is not null then
    if new.is_forfeit or new.status = 'forfeit' then
      perform private.discord_post('resultats', '🏳️ **' || private.team_name(new.winner_id) || '** l''emporte par forfait contre **'
        || private.team_name(case when new.winner_id = new.team_a_id then new.team_b_id else new.team_a_id end) || '**'
        || private.discord_link('/matchs/' || new.id));
    else
      select string_agg(coalesce(x ->> 'map', 'Carte ' || o) || ' ' || (x ->> 'a') || '-' || (x ->> 'b'), ' · ' order by o)
        into v_maps from jsonb_array_elements(case when jsonb_typeof(new.maps) = 'array' then new.maps else '[]' end) with ordinality e(x, o);
      perform private.discord_post('resultats', '✅ **' || v_a || '** ' || coalesce(new.score_a, 0) || ' - ' || coalesce(new.score_b, 0)
        || ' **' || v_b || '** · ' || upper(new.format::text)
        || case when new.format = 'bo1' then coalesce(' · ' || (new.maps -> 0 ->> 'map'), '') else coalesce(E'\n' || v_maps, '') end
        || E'\nVainqueur : **' || private.team_name(new.winner_id) || '**' || private.discord_link('/matchs/' || new.id));
    end if;
  end if;
  return null;
end $$;
create trigger discord_match after update of status, scheduled_at on public.matches
  for each row execute function private.discord_match();

-- Étapes sans annonce : phase finale, champion → #annonces.
create function private.discord_tournament() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.phase = 'playoffs' and old.phase is distinct from 'playoffs' then
    perform private.discord_post('annonces', '🏁 **Phase finale** : l''arbre de ' || new.name || ' est publié.' || private.discord_link('/tournoi'));
  end if;
  if new.champion_team_id is not null and old.champion_team_id is distinct from new.champion_team_id then
    perform private.discord_post('annonces', '🏆 **' || private.team_name(new.champion_team_id) || '** remporte ' || new.name || ' !'
      || private.discord_link('/tournoi'));
  end if;
  return null;
end $$;
create trigger discord_tournament after update of phase, champion_team_id on public.tournaments
  for each row execute function private.discord_tournament();

-- Chaque minute : « le match commence » à l'heure prévue (10 min de rattrapage si le site dormait).
create function private.discord_cron() returns int
language plpgsql security definer set search_path = '' as $$
declare r record; v_n int := 0;
begin
  if (select discord ->> 'matchs' from private.app_config) is null then return 0; end if;
  for r in select m.id, m.scheduled_at, m.team_a_id, m.team_b_id from public.matches m
    where m.status in ('scheduled', 'in_progress') and not m.is_bye and m.team_a_id is not null and m.team_b_id is not null
      and m.scheduled_at between now() - interval '10 minutes' and now()
      and not exists (select 1 from private.discord_started s where s.match_id = m.id and s.scheduled_at = m.scheduled_at)
  loop
    insert into private.discord_started values (r.id, r.scheduled_at);
    perform private.discord_post('matchs', '▶️ **' || private.team_name(r.team_a_id) || '** vs **' || private.team_name(r.team_b_id)
      || '** : le match commence !' || private.discord_link('/matchs/' || r.id));
    v_n := v_n + 1;
  end loop;
  delete from private.discord_started where scheduled_at < now() - interval '30 days';
  return v_n;
end $$;
select cron.schedule('tournoi-discord', '* * * * *', 'select private.discord_cron()');

-- ---------------------------------------------------------------------------
-- Administration : enregistrer ou délier (superadmin), état et essai (admin).
-- ---------------------------------------------------------------------------
create function public.admin_discord_save(p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare k text; v_before jsonb := (select discord from private.app_config);
begin
  perform private.require_superadmin();
  if p is not null then
    foreach k in array array['annonces', 'matchs', 'resultats', 'organisation'] loop
      if p ->> k is not null and p ->> k !~ '^https://(discord\.com|discordapp\.com)/api/webhooks/[0-9]+/[A-Za-z0-9_-]+$' then
        raise exception 'Adresse de webhook Discord invalide pour le salon %.', k;
      end if;
    end loop;
    if p ->> 'guild' is not null and p ->> 'guild' !~ '^[0-9]{5,25}$' then raise exception 'Serveur Discord invalide.'; end if;
    p := jsonb_strip_nulls(jsonb_build_object('guild', p ->> 'guild', 'name', left(p ->> 'name', 100), 'annonces', p ->> 'annonces',
      'matchs', p ->> 'matchs', 'resultats', p ->> 'resultats', 'organisation', p ->> 'organisation'));
  end if;
  update private.app_config set discord = p, updated_at = now() where id;
  -- Journal sans les adresses (secrètes) : salons liés avant / après.
  perform private.audit('site.discord', 'site', null, null, jsonb_build_object(
    'before', (select coalesce(jsonb_agg(x), '[]') from jsonb_object_keys(coalesce(v_before, '{}')) x where x not in ('guild', 'name')),
    'after', (select coalesce(jsonb_agg(x), '[]') from jsonb_object_keys(coalesce(p, '{}')) x where x not in ('guild', 'name'))));
end $$;

create function public.admin_discord_status() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v jsonb := (select discord from private.app_config);
begin
  perform private.require_admin();
  return jsonb_build_object(
    'guild', v ->> 'guild', 'name', v ->> 'name',
    'channels', (select coalesce(jsonb_agg(k order by k), '[]') from jsonb_object_keys(coalesce(v, '{}')) k where k not in ('guild', 'name')),
    'log', (select coalesce(jsonb_agg(jsonb_build_object('channel', l.channel, 'content', l.content, 'at', l.created_at,
              'status', r.status_code, 'error', coalesce(r.error_msg, case when r.status_code >= 300 then left(r.content, 200) end))
              order by l.id desc), '[]')
            from (select * from private.discord_log order by id desc limit 15) l
            left join net._http_response r on r.id = l.request_id));
end $$;

create function public.admin_discord_test() returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_admin();
  if (select discord ->> 'organisation' from private.app_config) is null then raise exception 'Discord n''est pas lié.'; end if;
  perform private.discord_post('organisation', '🧪 Essai : le site est bien relié à ce salon. Les annonces, matchs et résultats seront publiés automatiquement.');
end $$;

-- Droits (identique aux migrations précédentes).
revoke execute on all functions in schema public from public, anon;
grant execute on all functions in schema public to authenticated;
grant execute on function public.is_admin(), public.site_notice(), public.suspended_players(uuid[]), public.team_stats(),
  public.public_matches(), public.public_registrations(), public.server_match_config(int, text),
  public.server_event(int, text, jsonb), public.server_load(int, text), public.server_load_result(int, text, text),
  public.servers_auto() to anon;
revoke execute on function public.send_auth_email(jsonb) from authenticated;
grant execute on function public.send_auth_email(jsonb) to supabase_auth_admin;
revoke execute on all functions in schema private from public, anon, authenticated;
grant execute on function private.team_of(uuid), private.is_team_member(uuid), private.shares_team_with(uuid),
  private.is_match_participant(uuid), private.is_match_captain(uuid), private.try_uuid(text),
  private.match_completed(uuid) to anon, authenticated;
