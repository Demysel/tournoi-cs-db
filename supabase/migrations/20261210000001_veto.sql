-- =============================================================================
-- Addendum 2, §9 : veto des cartes (pick & ban).
-- - Catalogue des cartes géré par l'administration (aucune liste codée en dur), avec la
--   disponibilité en partie privée Valve vérifiée à la main : le site ne contacte pas Valve.
-- - Par édition : pools de cartes par phase, séquences BO1 / BO3 / BO5, équipe qui commence,
--   règle des côtés, règle d'égalité (qui commence le veto d'une partie de départage).
--   Le veto est désactivé par défaut (test réel à 10 joueurs à faire avant de l'activer).
-- - Par partie : pool et séquence figés à l'ouverture, actions réservées aux capitaines dans
--   l'ordre, validation par les deux capitaines, annulation par les deux capitaines ou par
--   l'administration avec justification. Historique inaltérable.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Catalogue des cartes et disponibilité en partie privée Valve.
-- ---------------------------------------------------------------------------
create table public.maps (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 2 and 30 and name = btrim(name)),
  pm_available boolean not null default false, -- disponible en partie privée Valve (vérifié à la main)
  pm_checked_at timestamptz,                   -- date de la dernière vérification enregistrée
  note text not null default '' check (char_length(note) <= 300),
  created_at timestamptz not null default now()
);
create unique index maps_name_key on public.maps (lower(name));
alter table public.maps enable row level security;
create policy maps_read on public.maps for select to anon, authenticated using (true);
grant select on public.maps to anon, authenticated;

create function public.admin_save_map(p_id uuid, p_name text, p_pm_available boolean, p_note text default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_old public.maps; v_new public.maps; v_name text := btrim(coalesce(p_name, ''));
begin
  perform private.require_admin();
  if p_id is null then
    if char_length(v_name) not between 2 and 30 then raise exception 'Nom de carte : 2 à 30 caractères.'; end if;
    if exists (select 1 from public.maps where lower(name) = lower(v_name)) then
      raise exception 'La carte « % » est déjà dans le catalogue.', v_name;
    end if;
    insert into public.maps (name, pm_available, pm_checked_at, note)
    values (v_name, coalesce(p_pm_available, false), now(), left(btrim(coalesce(p_note, '')), 300))
    returning * into v_new;
    perform private.audit('map.create', 'map', v_new.id, null, jsonb_build_object('after', to_jsonb(v_new)));
  else
    select * into v_old from public.maps where id = p_id for update;
    if not found then raise exception 'Carte introuvable.'; end if;
    update public.maps set pm_available = coalesce(p_pm_available, pm_available), pm_checked_at = now(),
      note = coalesce(left(btrim(p_note), 300), note)
    where id = p_id returning * into v_new;
    perform private.audit('map.update', 'map', p_id, null, jsonb_build_object('before', to_jsonb(v_old), 'after', to_jsonb(v_new)));
  end if;
  return v_new.id;
end $$;

-- Suppression : seulement si la carte n'est dans aucun pool (les vetos gardent leur copie figée).
create function public.admin_delete_map(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_old public.maps;
begin
  perform private.require_admin();
  select * into v_old from public.maps where id = p_id for update;
  if not found then raise exception 'Carte introuvable.'; end if;
  if exists (select 1 from public.tournament_settings s, unnest(s.map_pool || s.playoff_map_pool) x where lower(x) = lower(v_old.name)) then
    raise exception 'La carte « % » est dans le pool d''une édition : retirez-la d''abord du pool.', v_old.name;
  end if;
  delete from public.maps where id = p_id;
  perform private.audit('map.delete', 'map', p_id, null, jsonb_build_object('before', to_jsonb(v_old)));
end $$;

-- ---------------------------------------------------------------------------
-- Réglages du veto par édition. map_pool (existant) devient le pool des poules ;
-- playoff_map_pool vide = même pool en phase finale.
-- ---------------------------------------------------------------------------
alter table public.tournament_settings
  add column playoff_map_pool text[] not null default '{}' check (cardinality(playoff_map_pool) <= 20),
  add column veto_enabled boolean not null default false,
  add column veto_sequences jsonb not null default jsonb_build_object(
    'bo1', 'BAN A, BAN B, BAN A, BAN B, BAN A, BAN B',
    'bo3', 'BAN A, BAN B, PICK A, PICK B, BAN A, BAN B',
    'bo5', 'BAN A, BAN B, PICK A, PICK B, PICK A, PICK B'),
  add column veto_starter text not null default 'seed' check (veto_starter in ('seed', 'other')),
  add column veto_side_rule text not null default 'choice' check (veto_side_rule in ('choice', 'knife')),
  add column veto_replay_starter text not null default 'swap' check (veto_replay_starter in ('swap', 'same'));

create function private.phase_pool(p_tournament uuid, p_phase public.tournament_phase) returns text[]
language sql stable security definer set search_path = '' as $$
  select case when p_phase = 'playoffs' and cardinality(playoff_map_pool) > 0 then playoff_map_pool else map_pool end
  from public.tournament_settings where tournament_id = p_tournament;
$$;

-- « BAN A, BAN B, PICK A… » → [{"team": "A", "action": "ban"}, …]
create function private.veto_parse(p_seq text) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare v_out jsonb := '[]'; v_tok text; v_m text[];
begin
  foreach v_tok in array regexp_split_to_array(btrim(coalesce(p_seq, '')), '\s*[,;]\s*') loop
    continue when v_tok = '';
    v_m := regexp_match(upper(v_tok), '^(BAN|PICK)\s+(A|B)$');
    if v_m is null then
      raise exception 'Séquence de veto : « % » est illisible (attendu : BAN A, BAN B, PICK A…).', v_tok;
    end if;
    v_out := v_out || jsonb_build_array(jsonb_build_object('team', v_m[2], 'action', lower(v_m[1])));
  end loop;
  return v_out;
end $$;

-- Cohérence d'une séquence avec un format et un pool : la dernière carte restante est jouée, donc le
-- pool compte une carte de plus que d'étapes, et la séquence choisit autant de cartes que le format
-- en joue moins une. Toutes les cartes doivent être disponibles en partie privée Valve.
create function private.veto_problem(p_pool text[], p_seq text, p_format public.match_format) returns text
language plpgsql stable security definer set search_path = '' as $$
declare
  v_steps jsonb := private.veto_parse(p_seq);
  v_games int := case p_format when 'bo1' then 1 when 'bo3' then 3 else 5 end;
  v_picks int; v_bad text;
begin
  v_picks := (select count(*) from jsonb_array_elements(v_steps) x where x ->> 'action' = 'pick');
  if v_picks <> v_games - 1 then
    return format('%s : la séquence choisit %s carte(s), il en faut %s (la dernière carte restante est jouée en plus).',
                  upper(p_format::text), v_picks, v_games - 1);
  end if;
  if coalesce(cardinality(p_pool), 0) = 0 then return 'le pool de cartes est vide.'; end if;
  if cardinality(p_pool) <> jsonb_array_length(v_steps) + 1 then
    return format('%s : %s carte(s) dans le pool pour %s étape(s) ; il faut exactement une carte de plus que d''étapes (%s).',
                  upper(p_format::text), cardinality(p_pool), jsonb_array_length(v_steps), jsonb_array_length(v_steps) + 1);
  end if;
  select string_agg(x, ', ') into v_bad from unnest(p_pool) x
  where not exists (select 1 from public.maps m where lower(m.name) = lower(x) and m.pm_available);
  if v_bad is not null then
    return 'cartes absentes du catalogue ou indisponibles en partie privée Valve : ' || v_bad || '.';
  end if;
  return null;
end $$;

create function public.admin_veto_problems(p_tournament uuid) returns text[]
language plpgsql stable security definer set search_path = '' as $$
declare s public.tournament_settings; v_out text[] := '{}'; v_p text; r record;
begin
  perform private.require_admin();
  select * into s from public.tournament_settings where tournament_id = p_tournament;
  if not found then raise exception 'Édition introuvable.'; end if;
  for r in select distinct on (phase, fmt) phase, fmt, label from (values
      ('groups'::public.tournament_phase, s.group_format, 'Poules', 1),
      ('playoffs'::public.tournament_phase, s.playoff_format, 'Phase finale', 2),
      ('playoffs'::public.tournament_phase, s.final_format, 'Finale', 3)) v(phase, fmt, label, o)
    order by phase, fmt, o loop
    v_p := private.veto_problem(private.phase_pool(p_tournament, r.phase), s.veto_sequences ->> r.fmt::text, r.fmt);
    if v_p is not null then v_out := v_out || (r.label || ' — ' || v_p); end if;
  end loop;
  return v_out;
end $$;

-- Noms de cartes saisis → noms du catalogue ; refus des cartes inconnues ou indisponibles en partie privée.
create function private.pool_names(p jsonb) returns text[]
language plpgsql stable security definer set search_path = '' as $$
declare v_out text[] := '{}'; v_x text; v_name text; v_ok boolean;
begin
  for v_x in select btrim(x) from jsonb_array_elements_text(coalesce(p, '[]'::jsonb)) x where btrim(x) <> '' loop
    select name, pm_available into v_name, v_ok from public.maps where lower(name) = lower(v_x);
    if v_name is null then raise exception 'La carte « % » n''est pas dans le catalogue.', v_x; end if;
    if not v_ok then
      raise exception 'La carte « % » n''est pas disponible en partie privée Valve : elle ne peut pas entrer dans un pool.', v_name;
    end if;
    if not v_name = any (v_out) then v_out := v_out || v_name; end if;
  end loop;
  return v_out;
end $$;

create function public.admin_update_veto_settings(p_tournament uuid, p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_old public.tournament_settings; v_new public.tournament_settings; v_seq jsonb; v_f text; v_problems text[];
  c_keys constant text[] := array['map_pool', 'playoff_map_pool', 'veto_enabled', 'veto_sequences', 'veto_starter', 'veto_side_rule', 'veto_replay_starter'];
begin
  perform private.require_admin();
  perform private.require_open_edition(p_tournament);
  select * into v_old from public.tournament_settings where tournament_id = p_tournament for update;
  if not found then raise exception 'Édition introuvable.'; end if;
  v_seq := v_old.veto_sequences;
  foreach v_f in array array['bo1', 'bo3', 'bo5'] loop
    if p ? ('veto_' || v_f) then -- forme normalisée : « BAN A, PICK B… »
      v_seq := v_seq || jsonb_build_object(v_f, coalesce((select string_agg(upper(x ->> 'action') || ' ' || (x ->> 'team'), ', ' order by o)
        from jsonb_array_elements(private.veto_parse(p ->> ('veto_' || v_f))) with ordinality a(x, o)), ''));
    end if;
  end loop;
  begin
    update public.tournament_settings s set
      map_pool = case when p ? 'map_pool' then private.pool_names(p -> 'map_pool') else s.map_pool end,
      playoff_map_pool = case when p ? 'playoff_map_pool' then private.pool_names(p -> 'playoff_map_pool') else s.playoff_map_pool end,
      veto_enabled = coalesce((p ->> 'veto_enabled')::boolean, s.veto_enabled),
      veto_sequences = v_seq,
      veto_starter = coalesce(p ->> 'veto_starter', s.veto_starter),
      veto_side_rule = coalesce(p ->> 'veto_side_rule', s.veto_side_rule),
      veto_replay_starter = coalesce(p ->> 'veto_replay_starter', s.veto_replay_starter)
    where s.tournament_id = p_tournament
    returning * into v_new;
  exception
    when check_violation then raise exception 'Une valeur est hors des limites autorisées.';
    when invalid_text_representation then raise exception 'Une valeur est invalide.';
  end;
  if v_new.veto_enabled then
    v_problems := public.admin_veto_problems(p_tournament);
    if cardinality(v_problems) > 0 then
      raise exception 'Veto incohérent, réglages non enregistrés : %', array_to_string(v_problems, ' ; ');
    end if;
  end if;
  perform private.audit('veto.settings', 'tournament', p_tournament, p_tournament, jsonb_build_object(
    'before', (select jsonb_object_agg(k, to_jsonb(v_old) -> k) from unnest(c_keys) k),
    'after', (select jsonb_object_agg(k, to_jsonb(v_new) -> k) from unnest(c_keys) k)));
end $$;

-- Carte jouée : dans le pool de la phase du match (et non plus le seul pool des poules).
create or replace function private.check_maps(p_match uuid, p_maps jsonb) returns void
language plpgsql stable security definer set search_path = '' as $$
declare v_pool text[]; v_m jsonb; v_name text;
begin
  select private.phase_pool(m.tournament_id, m.phase) into v_pool from public.matches m where m.id = p_match;
  for v_m in select value from jsonb_array_elements(p_maps) loop
    v_name := btrim(coalesce(v_m ->> 'map', ''));
    if v_name = '' then raise exception 'Indiquez la carte jouée pour chaque partie.'; end if;
    if cardinality(v_pool) > 0 and not v_name = any (v_pool) then
      raise exception 'La carte « % » ne fait pas partie du pool de cartes de l''édition.', v_name;
    end if;
  end loop;
end $$;

-- Côté de départ obtenu dans CS2 (facultatif) : « side_a » = côté de l'équipe A du match sur la carte.
create or replace function private.series(p_format public.match_format, p_maps jsonb,
  out score_a int, out score_b int, out rounds_a int, out rounds_b int, out winner_side text, out maps jsonb)
language plpgsql immutable set search_path = '' as $$
declare
  v_need int := case p_format when 'bo1' then 1 when 'bo3' then 2 else 3 end;
  v_m jsonb; v_a int; v_b int; v_n int := 0; v_wa int := 0; v_wb int := 0; v_side text;
begin
  rounds_a := 0; rounds_b := 0; maps := '[]'::jsonb;
  if p_maps is null or jsonb_typeof(p_maps) <> 'array' or jsonb_array_length(p_maps) = 0 then
    raise exception 'Saisissez le score d''au moins une carte.';
  end if;
  if p_format = 'bo1' and jsonb_array_length(p_maps) > 1 then
    raise exception 'Un BO1 se déclare partie par partie : une seule carte (une partie rejouée après un match nul se déclare à part).';
  end if;
  for v_m in select value from jsonb_array_elements(p_maps) loop
    v_n := v_n + 1;
    if v_wa = v_need or v_wb = v_need then
      raise exception 'Trop de cartes : la série était déjà gagnée après la carte %.', v_n - 1;
    end if;
    begin
      v_a := (v_m ->> 'a')::int; v_b := (v_m ->> 'b')::int;
    exception when others then
      raise exception 'Score invalide sur la carte %.', v_n;
    end;
    if v_a is null or v_b is null or v_a < 0 or v_b < 0 or v_a > 99 or v_b > 99 then
      raise exception 'Score invalide sur la carte %.', v_n;
    end if;
    v_side := nullif(btrim(coalesce(v_m ->> 'side_a', '')), '');
    if v_side is not null and v_side not in ('CT', 'T') then raise exception 'Côté invalide sur la carte % (CT ou T).', v_n; end if;
    if v_a > v_b then v_wa := v_wa + 1; elsif v_b > v_a then v_wb := v_wb + 1; end if;
    -- Carte nulle d'une série : ni victoire ni manches (elle est rejouée).
    if v_a <> v_b or p_format = 'bo1' then rounds_a := rounds_a + v_a; rounds_b := rounds_b + v_b; end if;
    maps := maps || jsonb_build_array(jsonb_build_object(
      'map', nullif(left(btrim(coalesce(v_m ->> 'map', '')), 30), ''), 'a', v_a, 'b', v_b)
      || case when v_side is null then '{}'::jsonb else jsonb_build_object('side_a', v_side) end);
  end loop;
  if p_format = 'bo1' and v_wa = 0 and v_wb = 0 then
    winner_side := null; score_a := rounds_a; score_b := rounds_b; -- match nul
    return;
  end if;
  if v_wa <> v_need and v_wb <> v_need then
    raise exception 'Série incomplète : il faut % carte(s) gagnée(s) pour remporter un % (une carte nulle se rejoue).', v_need, upper(p_format::text);
  end if;
  winner_side := case when v_wa = v_need then 'a' else 'b' end;
  if p_format = 'bo1' then score_a := rounds_a; score_b := rounds_b;
  else score_a := v_wa; score_b := v_wb; end if;
end $$;

-- ---------------------------------------------------------------------------
-- Vetos. Un veto par partie (une partie de départage a le sien) ; un veto annulé reste dans
-- l'historique et un nouveau peut être ouvert.
-- ---------------------------------------------------------------------------
create table public.vetoes (
  id uuid primary key default gen_random_uuid(),
  match_id uuid not null references public.matches (id) on delete cascade,
  game_no int not null check (game_no >= 1),
  format public.match_format not null,
  pool text[] not null,   -- figé à l'ouverture
  plan jsonb not null,    -- séquence complète figée : bans, choix, carte restante, côtés
  team_a uuid not null references public.teams (id), -- équipe « A » de la séquence : celle qui commence
  team_b uuid not null references public.teams (id),
  status text not null default 'in_progress' check (status in ('in_progress', 'done', 'validated', 'cancelled')),
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  closed_at timestamptz
);
create unique index vetoes_game_key on public.vetoes (match_id, game_no) where status <> 'cancelled';
create index vetoes_match_idx on public.vetoes (match_id, created_at);

create table public.veto_actions (
  id bigint generated always as identity primary key,
  veto_id uuid not null references public.vetoes (id) on delete cascade,
  step int,  -- étape de la séquence ; null pour une validation ou une annulation
  kind text not null check (kind in ('ban', 'pick', 'decider', 'side', 'validate', 'cancel_request', 'cancel')),
  team_id uuid references public.teams (id), -- équipe concernée (null : carte restante, annulation par l'administration)
  map text,
  side text check (side in ('CT', 'T')),
  actor uuid references public.profiles (id) on delete set null,
  by_admin boolean not null default false,
  note text check (char_length(note) <= 1000),
  created_at timestamptz not null default now(),
  unique (veto_id, step) -- une seule action par étape, même en cas de clics simultanés
);
create index veto_actions_veto_idx on public.veto_actions (veto_id, id);

-- Historique inaltérable. Exceptions : suppression du match (édition de test supprimée), compte
-- supprimé (auteur mis à null), et changement d'état du veto.
create function private.veto_immutable() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then -- ifs imbriqués : old.match_id n'existe pas sur veto_actions
    if tg_table_name = 'vetoes' then
      if not exists (select 1 from public.matches where id = old.match_id) then return old; end if;
    elsif not exists (select 1 from public.vetoes where id = old.veto_id) then return old;
    end if;
  elsif tg_table_name = 'veto_actions' then
    if (to_jsonb(new) - 'actor') = (to_jsonb(old) - 'actor') and new.actor is null then return new; end if;
  elsif (to_jsonb(new) - 'status' - 'closed_at' - 'created_by') = (to_jsonb(old) - 'status' - 'closed_at' - 'created_by')
        and (new.created_by is null or new.created_by = old.created_by)
        and (old.status <> 'cancelled' or (new.status = old.status and new.closed_at is not distinct from old.closed_at)) then
    return new;
  end if;
  raise exception 'L''historique du veto ne se modifie pas.';
end $$;
create trigger vetoes_immutable before update or delete on public.vetoes
  for each row execute function private.veto_immutable();
create trigger veto_actions_immutable before update or delete on public.veto_actions
  for each row execute function private.veto_immutable();

-- Lecture : les joueurs des deux équipes et l'administration.
alter table public.vetoes enable row level security;
create policy vetoes_read on public.vetoes for select to authenticated
  using (private.is_match_participant(match_id) or public.is_admin());
alter table public.veto_actions enable row level security;
create policy veto_actions_read on public.veto_actions for select to authenticated
  using (exists (select 1 from public.vetoes v where v.id = veto_id and (private.is_match_participant(v.match_id) or public.is_admin())));
grant select on public.vetoes, public.veto_actions to authenticated;

-- Séquence complète. Règle « choice » : l'adversaire de l'équipe qui choisit une carte choisit son
-- côté de départ ; sur la carte restante, l'équipe qui n'a pas fait le dernier ban choisit.
-- Règle « knife » : côtés décidés dans la partie (round au couteau), rien à choisir sur le site.
create function private.veto_plan(p_steps jsonb, p_side_rule text) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare v_out jsonb := '[]'; v_s jsonb; v_last text; v_last_ban text;
  c_opp constant jsonb := '{"A": "B", "B": "A"}';
begin
  for v_s in select value from jsonb_array_elements(p_steps) loop
    v_out := v_out || jsonb_build_array(v_s);
    v_last := v_s ->> 'team';
    if v_s ->> 'action' = 'ban' then v_last_ban := v_last; end if;
    if v_s ->> 'action' = 'pick' and p_side_rule = 'choice' then
      v_out := v_out || jsonb_build_array(jsonb_build_object('team', c_opp ->> v_last, 'action', 'side', 'of', jsonb_array_length(v_out)));
    end if;
  end loop;
  v_out := v_out || jsonb_build_array(jsonb_build_object('team', null, 'action', 'decider'));
  if p_side_rule = 'choice' then
    v_out := v_out || jsonb_build_array(jsonb_build_object(
      'team', coalesce(c_opp ->> coalesce(v_last_ban, v_last), 'A'), 'action', 'side', 'of', jsonb_array_length(v_out)));
  end if;
  return v_out;
end $$;

create function private.veto_next(p_veto uuid) returns int
language sql stable security definer set search_path = '' as $$
  select coalesce(max(step), 0) + 1 from public.veto_actions where veto_id = p_veto and step is not null;
$$;

create function private.veto_remaining(p_veto uuid) returns text[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(x order by o), '{}') from public.vetoes v, unnest(v.pool) with ordinality u(x, o)
  where v.id = p_veto and not exists (select 1 from public.veto_actions a
    where a.veto_id = v.id and a.kind in ('ban', 'pick', 'decider') and a.map = x);
$$;

-- Cartes à jouer dans l'ordre (choix puis carte restante).
create function private.veto_maps(p_veto uuid) returns text
language sql stable security definer set search_path = '' as $$
  select string_agg(map, ', ' order by step) from public.veto_actions where veto_id = p_veto and kind in ('pick', 'decider');
$$;

create function private.veto_notify(p_veto uuid, p_title text, p_body text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.notify_team(t, true, 'veto', p_title, private.match_label(v.match_id) || ' : ' || p_body, '/matchs/' || v.match_id, v.match_id)
  from public.vetoes v, unnest(array[v.team_a, v.team_b]) t where v.id = p_veto;
end $$;

-- Carte restante jouée automatiquement ; veto terminé quand toutes les étapes sont faites.
create function private.veto_advance(p_veto uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_v public.vetoes; v_next int := private.veto_next(p_veto);
begin
  select * into v_v from public.vetoes where id = p_veto;
  if v_v.plan -> (v_next - 1) ->> 'action' = 'decider' then
    insert into public.veto_actions (veto_id, step, kind, map) values (p_veto, v_next, 'decider', (private.veto_remaining(p_veto))[1]);
    v_next := v_next + 1;
  end if;
  if v_next > jsonb_array_length(v_v.plan) then
    update public.vetoes set status = 'done' where id = p_veto;
    perform private.veto_notify(p_veto, 'Veto terminé : à valider',
      'cartes ' || private.veto_maps(p_veto) || '. Chaque capitaine valide le résultat du veto.');
  end if;
end $$;

-- Meilleure tête de série en phase finale : numéro de tête de série du premier tour.
create function private.bracket_seed(p_tournament uuid, p_team uuid) returns int
language sql stable security definer set search_path = '' as $$
  select min(case when m.team_a_id = p_team then s.seed_a else s.seed_b end)
  from public.bracket_slots s
  join public.tournament_rounds r on r.id = s.round_id and r.number = 1
  join public.matches m on m.id = s.match_id
  where s.tournament_id = p_tournament and p_team in (m.team_a_id, m.team_b_id);
$$;

create function public.start_veto(p_match uuid, p_starter uuid default null, p_note text default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user(); v_admin boolean := public.is_admin(); v_m public.matches; s public.tournament_settings;
  v_game int; v_pool text[]; v_seq text; v_problem text; v_first uuid; v_prev public.vetoes; v_id uuid;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  select * into v_m from public.matches where id = p_match for update;
  if not found then raise exception 'Match introuvable.'; end if;
  if private.captain_side(v_m, v_uid) is null and not v_admin then
    raise exception 'Seuls les capitaines des deux équipes et l''administration ouvrent le veto.';
  end if;
  perform private.require_open_edition(v_m.tournament_id);
  perform private.require_launched(v_m.tournament_id);
  select * into s from public.tournament_settings where tournament_id = v_m.tournament_id;
  if not s.veto_enabled then raise exception 'Le veto des cartes n''est pas activé pour cette édition.'; end if;
  if v_m.team_a_id is null or v_m.team_b_id is null or v_m.is_bye then raise exception 'Ce match ne se joue pas (adversaire inconnu ou exemption).'; end if;
  if v_m.status in ('completed', 'forfeit') then raise exception 'Ce match est terminé.'; end if;
  if v_m.status = 'disputed' then raise exception 'Ce match est en litige : l''administration va trancher.'; end if;
  v_game := private.drawn_games(p_match) + 1;
  if exists (select 1 from public.match_results where match_id = p_match and game_no = v_game and status in ('pending', 'confirmed')) then
    raise exception 'Un résultat est déjà déclaré pour la partie n° % : le veto n''est plus possible.', v_game;
  end if;
  if exists (select 1 from public.vetoes where match_id = p_match and game_no = v_game and status <> 'cancelled') then
    raise exception 'Le veto de la partie n° % est déjà ouvert.', v_game;
  end if;
  v_pool := private.phase_pool(v_m.tournament_id, v_m.phase);
  v_seq := s.veto_sequences ->> v_m.format::text;
  v_problem := private.veto_problem(v_pool, v_seq, v_m.format);
  if v_problem is not null then
    raise exception 'Veto impossible : % L''administration doit corriger le pool ou la séquence (Administration → Cartes et veto).', v_problem;
  end if;

  -- Équipe qui commence : règle d'égalité pour une partie de départage, sinon tête de série.
  select * into v_prev from public.vetoes where match_id = p_match and game_no = v_game - 1 and status <> 'cancelled';
  if v_prev.id is not null then
    v_first := case when s.veto_replay_starter = 'same' then v_prev.team_a else v_prev.team_b end;
  else
    v_first := v_m.team_a_id; -- poules : première équipe du calendrier
    if v_m.phase = 'playoffs' and coalesce(private.bracket_seed(v_m.tournament_id, v_m.team_b_id), 1000)
                                  < coalesce(private.bracket_seed(v_m.tournament_id, v_m.team_a_id), 1000) then
      v_first := v_m.team_b_id;
    end if;
    if s.veto_starter = 'other' then
      v_first := case when v_first = v_m.team_a_id then v_m.team_b_id else v_m.team_a_id end;
    end if;
  end if;
  if p_starter is not null and p_starter <> v_first then
    if not v_admin then raise exception 'Seule l''administration peut changer l''équipe qui commence.'; end if;
    if p_starter not in (v_m.team_a_id, v_m.team_b_id) then raise exception 'L''équipe qui commence doit être l''une des deux équipes du match.'; end if;
    if char_length(coalesce(v_note, '')) < 5 then raise exception 'Justifiez le changement de l''équipe qui commence (5 caractères minimum).'; end if;
    v_first := p_starter;
  end if;

  insert into public.vetoes (match_id, game_no, format, pool, plan, team_a, team_b, created_by)
  values (p_match, v_game, v_m.format, v_pool, private.veto_plan(private.veto_parse(v_seq), s.veto_side_rule), v_first,
          case when v_first = v_m.team_a_id then v_m.team_b_id else v_m.team_a_id end, v_uid)
  returning id into v_id;
  perform private.veto_notify(v_id, 'Veto des cartes ouvert',
    'partie n° ' || v_game || ', ' || private.team_name(v_first) || ' commence. Ouvrez la page du match pour bannir et choisir les cartes.');
  perform private.audit('veto.start', 'match', p_match, v_m.tournament_id, jsonb_build_object(
    'veto', v_id, 'game_no', v_game, 'starter', v_first, 'pool', v_pool, 'comment', v_note));
  perform private.veto_advance(v_id);
  return v_id;
end $$;

create function public.veto_act(p_veto uuid, p_step int, p_map text default null, p_side text default null, p_note text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user(); v_v public.vetoes; v_m public.matches; v_step jsonb; v_team uuid; v_next int;
  v_admin boolean := false; v_map text; v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  select * into v_v from public.vetoes where id = p_veto for update; -- une action à la fois
  if not found then raise exception 'Veto introuvable.'; end if;
  select * into v_m from public.matches where id = v_v.match_id;
  perform private.require_open_edition(v_m.tournament_id);
  if not exists (select 1 from public.teams where id in (v_v.team_a, v_v.team_b) and captain_id = v_uid) and not public.is_admin() then
    raise exception 'Seuls les capitaines des deux équipes agissent sur le veto.';
  end if;
  if v_v.status <> 'in_progress' then raise exception 'Ce veto n''est plus en cours.'; end if;
  v_next := private.veto_next(p_veto);
  if p_step is distinct from v_next then raise exception 'Cette étape a déjà été jouée : la page se met à jour.'; end if;
  v_step := v_v.plan -> (v_next - 1);
  v_team := case v_step ->> 'team' when 'A' then v_v.team_a else v_v.team_b end;
  if not exists (select 1 from public.teams where id = v_team and captain_id = v_uid) then
    if not public.is_admin() then
      raise exception 'Ce n''est pas votre tour : % doit %.', private.team_name(v_team),
        case v_step ->> 'action' when 'ban' then 'bannir une carte' when 'pick' then 'choisir une carte' else 'choisir son côté' end;
    end if;
    if char_length(coalesce(v_note, '')) < 5 then
      raise exception 'Intervention de l''administration à la place d''un capitaine : justifiez-la (5 caractères minimum).';
    end if;
    v_admin := true;
  end if;

  if v_step ->> 'action' in ('ban', 'pick') then
    select x into v_map from unnest(private.veto_remaining(p_veto)) x where lower(x) = lower(btrim(coalesce(p_map, '')));
    if v_map is null then raise exception 'Cette carte n''est plus disponible (déjà bannie ou choisie, ou hors du pool du veto).'; end if;
    insert into public.veto_actions (veto_id, step, kind, team_id, map, actor, by_admin, note)
    values (p_veto, v_next, v_step ->> 'action', v_team, v_map, v_uid, v_admin, v_note);
  else
    if p_side is null or p_side not in ('CT', 'T') then raise exception 'Choisissez le côté de départ : CT ou T.'; end if;
    insert into public.veto_actions (veto_id, step, kind, team_id, map, side, actor, by_admin, note)
    values (p_veto, v_next, 'side', v_team,
            (select map from public.veto_actions where veto_id = p_veto and step = (v_step ->> 'of')::int), p_side, v_uid, v_admin, v_note);
  end if;
  if v_admin then
    perform private.audit('veto.admin_act', 'match', v_v.match_id, v_m.tournament_id, jsonb_build_object(
      'veto', p_veto, 'step', v_next, 'team', v_team, 'map', v_map, 'side', p_side, 'comment', v_note));
  end if;
  perform private.veto_advance(p_veto);
end $$;

create function public.veto_validate(p_veto uuid, p_note text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user(); v_v public.vetoes; v_m public.matches; v_team uuid;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  select * into v_v from public.vetoes where id = p_veto for update;
  if not found then raise exception 'Veto introuvable.'; end if;
  select * into v_m from public.matches where id = v_v.match_id;
  perform private.require_open_edition(v_m.tournament_id);
  if v_v.status = 'validated' then raise exception 'Ce veto est déjà validé.'; end if;
  if v_v.status <> 'done' then raise exception 'Le veto n''est pas terminé.'; end if;
  select id into v_team from public.teams where id in (v_v.team_a, v_v.team_b) and captain_id = v_uid;
  if v_team is not null then
    if exists (select 1 from public.veto_actions where veto_id = p_veto and kind = 'validate' and team_id = v_team) then
      raise exception 'Vous avez déjà validé ce veto.';
    end if;
    insert into public.veto_actions (veto_id, kind, team_id, actor) values (p_veto, 'validate', v_team, v_uid);
  elsif public.is_admin() then
    if char_length(coalesce(v_note, '')) < 5 then
      raise exception 'Validation par l''administration à la place des capitaines : justifiez-la (5 caractères minimum).';
    end if;
    insert into public.veto_actions (veto_id, kind, team_id, actor, by_admin, note)
    select p_veto, 'validate', t, v_uid, true, v_note from unnest(array[v_v.team_a, v_v.team_b]) t
    where not exists (select 1 from public.veto_actions where veto_id = p_veto and kind = 'validate' and team_id = t);
    perform private.audit('veto.admin_validate', 'match', v_v.match_id, v_m.tournament_id, jsonb_build_object('veto', p_veto, 'comment', v_note));
  else
    raise exception 'Seuls les capitaines des deux équipes valident le veto.';
  end if;
  if (select count(distinct team_id) from public.veto_actions where veto_id = p_veto and kind = 'validate') = 2 then
    update public.vetoes set status = 'validated', closed_at = now() where id = p_veto;
    perform private.veto_notify(p_veto, 'Veto validé', 'cartes ' || private.veto_maps(p_veto)
      || '. Créez la partie privée dans CS2 avec ces cartes ; tout écart sera signalé à la déclaration du résultat.');
  end if;
end $$;

-- Annulation exceptionnelle : demandée par un capitaine et acceptée par l'autre, ou décidée par
-- l'administration avec justification. Renvoie « requested » ou « cancelled ».
create function public.veto_cancel(p_veto uuid, p_reason text default null) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user(); v_v public.vetoes; v_m public.matches; v_team uuid; v_req public.veto_actions;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  select * into v_v from public.vetoes where id = p_veto for update;
  if not found then raise exception 'Veto introuvable.'; end if;
  select * into v_m from public.matches where id = v_v.match_id;
  perform private.require_open_edition(v_m.tournament_id);
  if v_v.status = 'cancelled' then raise exception 'Ce veto est déjà annulé.'; end if;
  if exists (select 1 from public.match_results where match_id = v_v.match_id and game_no = v_v.game_no and status in ('pending', 'confirmed')) then
    raise exception 'Un résultat est déjà déclaré pour cette partie : le veto ne s''annule plus.';
  end if;
  select id into v_team from public.teams where id in (v_v.team_a, v_v.team_b) and captain_id = v_uid;
  if v_team is not null then
    select * into v_req from public.veto_actions where veto_id = p_veto and kind = 'cancel_request' order by id desc limit 1;
    if v_req.id is null or v_req.team_id = v_team then
      if v_req.id is not null then raise exception 'Votre demande d''annulation attend déjà la réponse de l''adversaire.'; end if;
      if char_length(coalesce(v_reason, '')) < 5 then raise exception 'Indiquez le motif de l''annulation (5 caractères minimum).'; end if;
      insert into public.veto_actions (veto_id, kind, team_id, actor, note) values (p_veto, 'cancel_request', v_team, v_uid, v_reason);
      perform private.notify_team(case when v_team = v_v.team_a then v_v.team_b else v_v.team_a end, true, 'veto',
        'Demande d''annulation du veto', private.match_label(v_v.match_id) || ' : ' || private.team_name(v_team)
          || ' demande l''annulation du veto (« ' || v_reason || ' »). Acceptez-la sur la page du match, ou contactez l''organisation.',
        '/matchs/' || v_v.match_id, v_v.match_id);
      return 'requested';
    end if;
    insert into public.veto_actions (veto_id, kind, team_id, actor, note) values (p_veto, 'cancel', v_team, v_uid, coalesce(v_reason, v_req.note));
  elsif public.is_admin() then
    if char_length(coalesce(v_reason, '')) < 5 then raise exception 'Justifiez l''annulation du veto (5 caractères minimum).'; end if;
    insert into public.veto_actions (veto_id, kind, actor, by_admin, note) values (p_veto, 'cancel', v_uid, true, v_reason);
  else
    raise exception 'Seuls les capitaines des deux équipes et l''administration annulent un veto.';
  end if;
  update public.vetoes set status = 'cancelled', closed_at = now() where id = p_veto;
  perform private.veto_notify(p_veto, 'Veto annulé', 'le veto de la partie n° ' || v_v.game_no || ' est annulé ; un nouveau veto peut être ouvert.');
  perform private.audit('veto.cancel', 'match', v_v.match_id, v_m.tournament_id, jsonb_build_object(
    'veto', p_veto, 'game_no', v_v.game_no, 'by_admin', v_team is null, 'reason', coalesce(v_reason, v_req.note)));
  return 'cancelled';
end $$;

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
