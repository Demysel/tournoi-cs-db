-- =============================================================================
-- Messages Discord au format « Affiche » (proposition B choisie par l'utilisateur) : chaque message automatique
-- devient une carte Discord (embed) — petite ligne de contexte, gros titre, heure affichée dans le fuseau de chaque
-- joueur (<t:…:F> / <t:…:R>), tableau des scores carte par carte et images des cartes du veto en galerie (images
-- déposées dans Admin → Cartes ; une carte sans image est simplement omise). Couleurs du site : bleu programmation et
-- rappels, vert serveur prêt et début, ambre résultats et annonces, rouge forfaits et alertes.
-- Mentions toujours désactivées, sauf le rôle de l'équipe dans son rappel (le rôle doit être dans le texte, hors carte).
-- Le journal private.discord_log garde une version texte lisible (contexte + titre + texte de la carte).
-- Une erreur de mise en forme ne bloque jamais l'enregistrement d'un match, d'une annonce ou d'une édition.
-- =============================================================================

-- Heure Discord : affichée dans le fuseau et la langue de chaque lecteur (F = date complète, R = « dans 30 minutes »).
create function private.discord_ts(p_at timestamptz, p_style text) returns text
language sql immutable set search_path = '' as $$
  select '<t:' || floor(extract(epoch from p_at))::bigint || ':' || p_style || '>';
$$;

create function private.discord_url(p_path text) returns text
language sql stable security definer set search_path = '' as $$
  select (select site_url from private.app_config) || p_path;
$$;

-- Lien Markdown vers le site, vide si l'adresse du site n'est pas réglée.
create function private.discord_more(p_text text, p_path text) returns text
language sql stable set search_path = '' as $$
  select coalesce('[' || p_text || '](' || private.discord_url(p_path) || ')', '');
$$;

-- Carte : contexte (auteur), texte (titre « ## » compris), lien ; images des cartes en galerie (même url = une galerie,
-- 4 images au plus).
create function private.discord_card(p_color int, p_label text, p_body text, p_path text default null, p_maps text[] default null)
returns jsonb language sql stable security definer set search_path = '' as $$
  with u as (select private.discord_url(p_path) url),
  imgs as (select coalesce(array_agg(m.image_url order by x.o), '{}') a
           from unnest(coalesce(p_maps, '{}')) with ordinality x(n, o)
           join public.maps m on lower(m.name) = lower(x.n) where m.image_url is not null)
  select jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('color', p_color, 'author', jsonb_build_object('name', left(p_label, 256)),
           'description', left(p_body, 4000), 'url', u.url,
           'image', case when cardinality(imgs.a) > 0 then jsonb_build_object('url', imgs.a[1]) end)))
    || coalesce((select jsonb_agg(jsonb_build_object('url', u.url, 'image', jsonb_build_object('url', y.i)) order by y.o)
                 from unnest(imgs.a[2:4]) with ordinality y(i, o) where u.url is not null), '[]'::jsonb)
  from u, imgs;
$$;

drop function private.discord_post(text, text, text);
create function private.discord_post(p_channel text, p_content text, p_role text default null, p_embeds jsonb default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v_url text := coalesce((select discord ->> p_channel from private.app_config),
                               (select data ->> 'url' from private.discord_objects where key = p_channel));
        v_site text := (select site_url from private.app_config);
        v_text text;
        v_req bigint;
begin
  v_text := concat_ws(E'\n', nullif(btrim(coalesce(p_content, '')), ''),
    (select string_agg(concat_ws(E'\n', e -> 'author' ->> 'name', e ->> 'description'), E'\n')
     from jsonb_array_elements(coalesce(p_embeds, '[]')) e where e ? 'description'));
  if v_url is null or coalesce(v_text, '') = '' then return; end if;
  begin
    v_req := net.http_post(v_url,
      body := jsonb_strip_nulls(jsonb_build_object('content', nullif(left(btrim(coalesce(p_content, '')), 2000), ''), 'embeds', p_embeds,
        'username', 'Tournoi CS2', 'avatar_url', v_site || '/apple-icon.png',
        'allowed_mentions', case when p_role ~ '^[0-9]{5,25}$'
          then jsonb_build_object('parse', '[]'::jsonb, 'roles', jsonb_build_array(p_role))
          else jsonb_build_object('parse', '[]'::jsonb) end)),
      timeout_milliseconds := 10000);
  exception when others then v_req := null;
  end;
  insert into private.discord_log (channel, content, request_id) values (p_channel, left(v_text, 2000), v_req);
  delete from private.discord_log where created_at < now() - interval '30 days';
end $$;

create or replace function private.discord_announcement() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  begin
    perform private.discord_post('annonces', null, null, private.discord_card(16756768, 'ANNONCE',
      '## ' || new.title || coalesce(E'\n' || left(nullif(new.body, ''), 1700), '')
        || coalesce(E'\n-# ' || nullif(private.discord_more('Lire sur le site', new.link), ''), ''), new.link));
  exception when others then raise warning 'Discord (annonce) : %', sqlerrm;
  end;
  return null;
end $$;

create or replace function private.discord_match() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_a text; v_b text; v_w text; v_e jsonb; v_maps text[]; v_board text; v_link text := '/matchs/' || new.id;
        v_more text;
begin
  if new.is_bye or new.team_a_id is null or new.team_b_id is null then return null; end if;
  begin
    v_a := private.team_name(new.team_a_id); v_b := private.team_name(new.team_b_id);
    if new.status = 'scheduled' and new.scheduled_at is not null
       and (old.status is distinct from 'scheduled' or old.scheduled_at is distinct from new.scheduled_at) then
      select array_agg(x ->> 'map') into v_maps from jsonb_array_elements(private.server_maps(new.id)) x;
      v_e := private.discord_card(7314431,
        case when old.status = 'scheduled' then 'NOUVEL HORAIRE · ' else 'MATCH PROGRAMMÉ · ' end || upper(new.format::text),
        '## ' || v_a || ' vs ' || v_b || E'\n**' || private.discord_ts(new.scheduled_at, 'F') || E'**\n-# '
          || private.discord_ts(new.scheduled_at, 'R')
          || case new.format when 'bo3' then ' · les 3 cartes à la suite' when 'bo5' then ' · les 5 cartes à la suite' else '' end
          || coalesce(' · ' || nullif(private.discord_more('page du match', v_link), ''), ''),
        v_link, v_maps);
      perform private.discord_post('matchs', null, null, v_e);
      perform private.discord_post('hook:team:' || new.team_a_id, null, null, v_e);
      perform private.discord_post('hook:team:' || new.team_b_id, null, null, v_e);
    elsif new.status in ('completed', 'forfeit') and old.status not in ('completed', 'forfeit') and new.winner_id is not null then
      v_w := private.team_name(new.winner_id);
      if new.is_forfeit or new.status = 'forfeit' then
        perform private.discord_post('resultats', null, null, private.discord_card(16735581, 'RÉSULTAT · FORFAIT',
          '## ' || v_w || E' l''emporte par forfait\ncontre **'
            || private.team_name(case when new.winner_id = new.team_a_id then new.team_b_id else new.team_a_id end) || '**'
            || coalesce(' · ' || nullif(private.discord_more('page du match', v_link), ''), ''), v_link));
      else
        -- Tableau des scores carte par carte (largeur fixe dans un bloc de code), vainqueur de chaque carte.
        select array_agg(coalesce(x ->> 'map', 'Carte ' || o) order by o),
               string_agg(rpad(coalesce(x ->> 'map', 'Carte ' || o), 10) || lpad(coalesce(x ->> 'a', '?'), 2) || ' – '
                 || rpad(coalesce(x ->> 'b', '?'), 4)
                 || case when not ((x ->> 'a') ~ '^\d{1,4}$' and (x ->> 'b') ~ '^\d{1,4}$') then ''
                         when (x ->> 'a')::int > (x ->> 'b')::int then v_a
                         when (x ->> 'b')::int > (x ->> 'a')::int then v_b else 'égalité' end, E'\n' order by o)
          into v_maps, v_board
          from jsonb_array_elements(case when jsonb_typeof(new.maps) = 'array' then new.maps else '[]' end) with ordinality e(x, o);
        v_more := nullif(private.discord_more('détail du match', v_link), '');
        perform private.discord_post('resultats', null, null, private.discord_card(16756768, 'RÉSULTAT · ' || upper(new.format::text),
          '## ' || v_a || '  ' || coalesce(new.score_a, 0) || ' – ' || coalesce(new.score_b, 0) || '  ' || v_b
            || E'\n**' || v_w || E'** l''emporte' || coalesce(' · ' || v_more, '')
            || coalesce(E'\n```\n' || v_board || E'\n```', ''), v_link, v_maps));
      end if;
    end if;
  exception when others then raise warning 'Discord (match) : %', sqlerrm;
  end;
  return null;
end $$;

create or replace function private.discord_remind(p_match uuid, p_at timestamptz, p_team uuid, p_other uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_role text := (select discord_id from private.discord_objects where key = 'role:team:' || p_team);
        v_fmt text := (select format::text from public.matches where id = p_match);
        v_maps text[];
begin
  select array_agg(x ->> 'map') into v_maps from jsonb_array_elements(private.server_maps(p_match)) x;
  perform private.discord_post('hook:team:' || p_team, '<@&' || v_role || '>', v_role, private.discord_card(7314431,
    'RAPPEL · ' || upper(v_fmt),
    '## Contre ' || private.team_name(p_other) || ' ' || private.discord_ts(p_at, 'R')
      || E'\nDébut à **' || private.discord_ts(p_at, 't') || '**. Soyez prêts !'
      || case v_fmt when 'bo3' then E'\n**BO3** : les cartes s''enchaînent, prévoyez le temps de jouer tout le BO (jusqu''à 3 cartes).'
                    when 'bo5' then E'\n**BO5** : les cartes s''enchaînent, prévoyez le temps de jouer tout le BO (jusqu''à 5 cartes).' else '' end
      || coalesce(E'\n-# ' || nullif(private.discord_more('Page du match', '/matchs/' || p_match), ''), ''),
    '/matchs/' || p_match, v_maps));
end $$;

create or replace function private.discord_tournament() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  begin
    if new.phase = 'playoffs' and old.phase is distinct from 'playoffs' then
      perform private.discord_post('annonces', null, null, private.discord_card(16756768, upper(new.name),
        E'## Phase finale : l''arbre est publié\nLes équipes qualifiées connaissent leur adversaire.'
          || coalesce(' ' || nullif(private.discord_more('Voir l''arbre', '/tournoi'), ''), ''), '/tournoi'));
    end if;
    if new.champion_team_id is not null and old.champion_team_id is distinct from new.champion_team_id then
      perform private.discord_post('annonces', null, null, private.discord_card(16756768, upper(new.name),
        '## 🏆 ' || private.team_name(new.champion_team_id) || ' remporte le tournoi'
          || coalesce(E'\n-# ' || nullif(private.discord_more('Voir le tournoi', '/tournoi'), ''), ''), '/tournoi'));
    end if;
  exception when others then raise warning 'Discord (édition) : %', sqlerrm;
  end;
  return null;
end $$;

create or replace function private.notify_admins(p_kind text, p_title text, p_body text, p_link text, p_match uuid default null)
returns void language plpgsql security definer set search_path = '' as $$
begin
  insert into public.notifications (user_id, kind, title, body, link, match_id, created_by)
  select p.id, p_kind, left(p_title, 140), left(coalesce(p_body, ''), 2000), p_link, p_match,
         (select id from public.profiles where id = auth.uid())
  from public.profiles p where p.role in ('admin', 'superadmin') and p.is_active;
  perform private.discord_post('organisation', null, null, private.discord_card(
    case when p_kind in ('server', 'dispute') then 16735581 else 7314431 end, 'ORGANISATION',
    '## ' || p_title || coalesce(E'\n' || nullif(p_body, ''), '')
      || coalesce(E'\n-# ' || nullif(private.discord_more('Ouvrir sur le site', p_link), ''), ''), p_link));
end $$;

create or replace function private.notify_team(p_team uuid, p_captain_only boolean, p_kind text, p_title text, p_body text, p_link text, p_match uuid default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v_connect text;
begin
  insert into public.notifications (user_id, kind, title, body, link, match_id, team_id, created_by)
  select u.id, p_kind, left(p_title, 140), left(coalesce(p_body, ''), 2000), p_link, p_match, p_team,
         (select id from public.profiles where id = auth.uid())
  from (
    select t.captain_id as id from public.teams t where t.id = p_team and p_captain_only
    union
    select tm.profile_id from public.team_members tm where tm.team_id = p_team and not p_captain_only
  ) u
  where u.id is not null;
  if p_team is null or p_kind not in ('groups', 'playoffs', 'phase', 'veto', 'match_ready', 'match_result', 'match_draw',
                                       'deadline', 'registration') then return; end if;
  if p_kind = 'match_ready' and p_match is not null then
    select gs.host || ':' || gs.port into v_connect from private.match_servers ms join public.game_servers gs on gs.id = ms.server_id
    where ms.match_id = p_match and ms.loaded_at is not null and ms.status <> 'finished';
  end if;
  perform private.discord_post('hook:team:' || p_team, null, null, private.discord_card(
    case p_kind when 'match_ready' then 4054167 when 'groups' then 7314431 when 'playoffs' then 7314431 when 'phase' then 7314431
                when 'registration' then 7314431 else 16756768 end,
    case p_kind when 'groups' then 'POULES' when 'playoffs' then 'PHASE FINALE' when 'phase' then 'TOURNOI' when 'veto' then 'VETO DES CARTES'
                when 'match_ready' then 'SERVEUR PRÊT' when 'match_result' then 'RÉSULTAT' when 'match_draw' then 'MATCH NUL'
                when 'deadline' then 'ÉCHÉANCE' else 'INSCRIPTION' end
      || coalesce(' · ' || upper(case when p_match is not null then private.match_label(p_match) end), ''),
    '## ' || p_title || coalesce(E'\n' || nullif(p_body, ''), '')
      || coalesce(E'\nDans la console de CS2 :\n```\nconnect ' || v_connect || E'\n```', '')
      || coalesce(E'\n-# ' || nullif(private.discord_more('Ouvrir sur le site', p_link), ''), ''),
    p_link));
end $$;

create or replace function private.discord_cron() returns int
language plpgsql security definer set search_path = '' as $$
declare r record; v_n int := 0; c private.app_config; v_e jsonb;
begin
  select * into c from private.app_config;
  if c.discord ->> 'guild' is not null and c.site_url is not null and c.discord_dirty is not null
     and (c.discord_sync_started is null or c.discord_sync_started < now() - interval '3 minutes')
     and (c.discord_sync_sent is null or c.discord_sync_sent < now() - interval '2 minutes') then
    perform net.http_post(c.site_url || '/api/discord/sync', '{}'::jsonb,
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || c.discord_sync_token),
      timeout_milliseconds := 120000);
    update private.app_config set discord_sync_sent = now() where id;
  end if;
  if c.discord ->> 'guild' is null then return 0; end if;
  for r in select m.id, m.scheduled_at, m.team_a_id, m.team_b_id, m.format from public.matches m
    where m.status in ('scheduled', 'in_progress') and not m.is_bye and m.team_a_id is not null and m.team_b_id is not null
      and m.scheduled_at between now() - interval '10 minutes' and now()
      and not exists (select 1 from private.discord_started s where s.match_id = m.id and s.scheduled_at = m.scheduled_at)
  loop
    insert into private.discord_started values (r.id, r.scheduled_at);
    v_e := private.discord_card(4054167, 'C''EST PARTI · ' || upper(r.format::text),
      '## ' || private.team_name(r.team_a_id) || ' vs ' || private.team_name(r.team_b_id) || E'\nLe match commence.'
        || coalesce(' ' || nullif(private.discord_more('Suivre le match', '/matchs/' || r.id), ''), ''),
      '/matchs/' || r.id);
    perform private.discord_post('matchs', null, null, v_e);
    perform private.discord_post('hook:team:' || r.team_a_id, null, null, v_e);
    perform private.discord_post('hook:team:' || r.team_b_id, null, null, v_e);
    v_n := v_n + 1;
  end loop;
  for r in select m.id, m.scheduled_at, m.team_a_id, m.team_b_id from public.matches m
    where m.status = 'scheduled' and not m.is_bye and m.team_a_id is not null and m.team_b_id is not null
      and m.scheduled_at > now() + interval '1 minute' and m.scheduled_at <= now() + interval '30 minutes'
      and not exists (select 1 from private.discord_reminded s where s.match_id = m.id and s.scheduled_at = m.scheduled_at)
  loop
    insert into private.discord_reminded values (r.id, r.scheduled_at);
    perform private.discord_remind(r.id, r.scheduled_at, r.team_a_id, r.team_b_id);
    perform private.discord_remind(r.id, r.scheduled_at, r.team_b_id, r.team_a_id);
  end loop;
  delete from private.discord_started where scheduled_at < now() - interval '30 days';
  delete from private.discord_reminded where scheduled_at < now() - interval '30 days';
  return v_n;
end $$;

create or replace function public.admin_discord_test() returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_admin();
  if (select discord ->> 'organisation' from private.app_config) is null then raise exception 'Discord n''est pas lié.'; end if;
  perform private.discord_post('organisation', null, null, private.discord_card(4054167, 'ESSAI',
    E'## Le site est bien relié à ce salon\nLes annonces, matchs et résultats seront publiés automatiquement, sous cette forme.'));
end $$;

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
