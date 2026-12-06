-- =============================================================================
-- Tournoi CS2 inter-agences — schéma de données
-- Toutes les écritures passent par des fonctions sécurisées (voir 0003) ;
-- les tables ne sont lisibles qu'à travers la RLS (voir 0002).
-- =============================================================================

create schema if not exists private;

-- --------------------------------------------------------------------------
-- Types
-- --------------------------------------------------------------------------
create type public.app_role as enum ('player', 'admin');
create type public.tournament_status as enum (
  'upcoming',            -- Inscriptions à venir
  'registration_open',   -- Inscriptions ouvertes
  'registration_closed', -- Inscriptions fermées
  'preparation',         -- Tournoi en préparation
  'in_progress',         -- Tournoi en cours
  'finished'             -- Tournoi terminé
);
create type public.tournament_phase as enum ('groups', 'playoffs');
create type public.registration_status as enum ('pending', 'approved', 'rejected', 'withdrawn');
create type public.member_role as enum ('starter', 'substitute');
create type public.invitation_status as enum ('pending', 'accepted', 'declined', 'cancelled');
create type public.match_format as enum ('bo1', 'bo3', 'bo5');
create type public.match_status as enum (
  'to_schedule', 'proposal_pending', 'scheduled', 'in_progress',
  'result_pending', 'completed', 'disputed', 'postponed', 'forfeit'
);
create type public.proposal_kind as enum ('slot', 'postpone');
create type public.proposal_status as enum ('pending', 'accepted', 'rejected', 'withdrawn', 'superseded');
create type public.result_status as enum ('pending', 'confirmed', 'contested', 'superseded');
create type public.dispute_kind as enum ('result', 'scheduling', 'no_show', 'behaviour', 'other');
create type public.dispute_status as enum ('open', 'resolved', 'rejected');
create type public.rules_status as enum ('draft', 'published');

-- --------------------------------------------------------------------------
-- Référentiels et comptes
-- --------------------------------------------------------------------------
create table public.agencies (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 2 and 80),
  city text check (city is null or char_length(city) <= 80),
  created_at timestamptz not null default now()
);
create unique index agencies_name_key on public.agencies (lower(name));

-- Données publiques du joueur (pseudonyme Steam, agence). Les données réelles
-- (nom, prénom, SteamID64) sont dans profile_private, à lecture restreinte.
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  steam_name text not null check (char_length(steam_name) between 2 and 32),
  agency_id uuid references public.agencies (id) on delete set null,
  role public.app_role not null default 'player',
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index profiles_agency_idx on public.profiles (agency_id);
create index profiles_steam_name_idx on public.profiles (lower(steam_name));

create table public.profile_private (
  id uuid primary key references public.profiles (id) on delete cascade,
  first_name text not null default '' check (char_length(first_name) <= 60),
  last_name text not null default '' check (char_length(last_name) <= 60),
  steam_id64 text check (steam_id64 is null or steam_id64 ~ '^7656119[0-9]{10}$'),
  updated_at timestamptz not null default now()
);

-- --------------------------------------------------------------------------
-- Équipes
-- --------------------------------------------------------------------------
create table public.teams (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 2 and 40),
  tag text check (tag is null or tag ~ '^[A-Z0-9]{2,6}$'),
  -- https uniquement (http accepté pour la pile locale)
  logo_url text check (logo_url is null or (logo_url ~ '^(https://|http://(localhost|127\.0\.0\.1)[:/])' and char_length(logo_url) <= 500)),
  agency_id uuid references public.agencies (id) on delete set null,
  captain_id uuid references public.profiles (id) on delete set null,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index teams_name_key on public.teams (lower(name));
create index teams_agency_idx on public.teams (agency_id);
create index teams_captain_idx on public.teams (captain_id);

-- Code d'invitation : table à part, lisible seulement par les membres de l'équipe et l'administration.
create table public.team_invite_codes (
  team_id uuid primary key references public.teams (id) on delete cascade,
  code text not null unique check (code ~ '^[A-F0-9]{10}$'),
  updated_at timestamptz not null default now()
);

create table public.team_members (
  team_id uuid not null references public.teams (id) on delete cascade,
  profile_id uuid not null unique references public.profiles (id) on delete cascade, -- une seule équipe par joueur
  role public.member_role not null default 'substitute',
  joined_at timestamptz not null default now(),
  primary key (team_id, profile_id)
);

create table public.team_invitations (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams (id) on delete cascade,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  invited_by uuid references public.profiles (id) on delete set null,
  status public.invitation_status not null default 'pending',
  created_at timestamptz not null default now(),
  responded_at timestamptz
);
create unique index team_invitations_pending_key on public.team_invitations (team_id, profile_id) where status = 'pending';
create index team_invitations_profile_idx on public.team_invitations (profile_id, status);

-- --------------------------------------------------------------------------
-- Tournoi
-- --------------------------------------------------------------------------
create table public.tournaments (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 3 and 80),
  slug text not null unique check (slug ~ '^[a-z0-9-]{3,60}$'),
  tagline text not null default '' check (char_length(tagline) <= 140),
  description text not null default '' check (char_length(description) <= 5000),
  status public.tournament_status not null default 'upcoming',
  phase public.tournament_phase,
  registration_opens_at timestamptz,
  registration_closes_at timestamptz,
  starts_at timestamptz,
  ends_at timestamptz,
  champion_team_id uuid references public.teams (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.tournament_settings (
  tournament_id uuid primary key references public.tournaments (id) on delete cascade,
  max_teams int check (max_teams is null or max_teams >= 2),
  max_teams_per_agency int check (max_teams_per_agency is null or max_teams_per_agency >= 1),
  require_same_agency boolean not null default false,
  max_substitutes int not null default 2 check (max_substitutes between 0 and 5),
  group_size int not null default 4 check (group_size between 3 and 8),
  qualifiers_per_group int not null default 2 check (qualifiers_per_group between 1 and 8),
  points_win int not null default 3 check (points_win between 0 and 10),
  points_loss int not null default 0 check (points_loss between -5 and 10),
  group_format public.match_format not null default 'bo1',
  playoff_format public.match_format not null default 'bo3',
  final_format public.match_format not null default 'bo3',
  third_place_match boolean not null default true,
  forfeit_score int not null default 13 check (forfeit_score between 1 and 30),
  group_deadline timestamptz,
  playoff_deadline timestamptz,
  updated_at timestamptz not null default now()
);

create table public.rules (
  id uuid primary key default gen_random_uuid(),
  tournament_id uuid not null references public.tournaments (id) on delete cascade,
  version int not null default 0,
  status public.rules_status not null default 'draft',
  sections jsonb not null default '[]'::jsonb check (jsonb_typeof(sections) = 'array'),
  published_at timestamptz,
  created_by uuid references public.profiles (id) on delete set null,
  updated_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index rules_one_draft on public.rules (tournament_id) where status = 'draft';
create unique index rules_version_key on public.rules (tournament_id, version) where status = 'published';

create table public.rule_acceptances (
  id uuid primary key default gen_random_uuid(),
  rules_id uuid not null references public.rules (id) on delete cascade,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  team_id uuid references public.teams (id) on delete set null,
  accepted_at timestamptz not null default now(),
  unique (rules_id, profile_id)
);

create table public.tournament_registrations (
  id uuid primary key default gen_random_uuid(),
  tournament_id uuid not null references public.tournaments (id) on delete cascade,
  team_id uuid not null references public.teams (id) on delete cascade,
  status public.registration_status not null default 'pending',
  seed int,
  registered_by uuid references public.profiles (id) on delete set null,
  rules_id uuid references public.rules (id) on delete set null,
  note text check (note is null or char_length(note) <= 500),
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid references public.profiles (id) on delete set null,
  unique (tournament_id, team_id)
);
create index tournament_registrations_status_idx on public.tournament_registrations (tournament_id, status);

create table public.groups (
  id uuid primary key default gen_random_uuid(),
  tournament_id uuid not null references public.tournaments (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 30),
  position int not null,
  unique (tournament_id, position)
);

create table public.group_teams (
  group_id uuid not null references public.groups (id) on delete cascade,
  team_id uuid not null references public.teams (id) on delete restrict,
  tournament_id uuid not null references public.tournaments (id) on delete cascade,
  tiebreak int, -- départage manuel ultime fixé par l'administration (égalité parfaite)
  primary key (group_id, team_id),
  unique (tournament_id, team_id)
);

create table public.tournament_rounds (
  id uuid primary key default gen_random_uuid(),
  tournament_id uuid not null references public.tournaments (id) on delete cascade,
  phase public.tournament_phase not null,
  number int not null check (number >= 1),
  name text not null,
  format public.match_format not null,
  deadline timestamptz,
  unique (tournament_id, phase, number)
);

create table public.matches (
  id uuid primary key default gen_random_uuid(),
  tournament_id uuid not null references public.tournaments (id) on delete cascade,
  phase public.tournament_phase not null,
  round_id uuid not null references public.tournament_rounds (id) on delete cascade,
  group_id uuid references public.groups (id) on delete cascade,
  team_a_id uuid references public.teams (id) on delete restrict,
  team_b_id uuid references public.teams (id) on delete restrict,
  status public.match_status not null default 'to_schedule',
  previous_status public.match_status,
  format public.match_format not null,
  scheduled_at timestamptz,
  score_a int check (score_a >= 0),
  score_b int check (score_b >= 0),
  rounds_a int check (rounds_a >= 0),
  rounds_b int check (rounds_b >= 0),
  maps jsonb,
  winner_id uuid references public.teams (id) on delete restrict,
  is_forfeit boolean not null default false,
  is_bye boolean not null default false,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (team_a_id is null or team_b_id is null or team_a_id <> team_b_id),
  check (winner_id is null or winner_id = team_a_id or winner_id = team_b_id),
  check ((phase = 'groups') = (group_id is not null))
);
create index matches_tournament_idx on public.matches (tournament_id, phase, status);
create index matches_group_idx on public.matches (group_id);
create index matches_team_a_idx on public.matches (team_a_id);
create index matches_team_b_idx on public.matches (team_b_id);
create index matches_scheduled_idx on public.matches (scheduled_at);

create table public.bracket_slots (
  id uuid primary key default gen_random_uuid(),
  tournament_id uuid not null references public.tournaments (id) on delete cascade,
  round_id uuid not null references public.tournament_rounds (id) on delete cascade,
  position int not null,
  is_third_place boolean not null default false,
  match_id uuid not null unique references public.matches (id) on delete cascade,
  next_slot_id uuid references public.bracket_slots (id) on delete set null,
  next_side char(1) check (next_side in ('a', 'b')),
  loser_slot_id uuid references public.bracket_slots (id) on delete set null,
  loser_side char(1) check (loser_side in ('a', 'b')),
  seed_a int,
  seed_b int,
  unique (round_id, position, is_third_place)
);

create table public.match_scheduling_proposals (
  id uuid primary key default gen_random_uuid(),
  match_id uuid not null references public.matches (id) on delete cascade,
  team_id uuid not null references public.teams (id) on delete cascade,
  proposed_by uuid references public.profiles (id) on delete set null,
  kind public.proposal_kind not null default 'slot',
  slot_at timestamptz,
  message text check (message is null or char_length(message) <= 500),
  response text check (response is null or char_length(response) <= 500),
  status public.proposal_status not null default 'pending',
  created_at timestamptz not null default now(),
  responded_at timestamptz,
  responded_by uuid references public.profiles (id) on delete set null,
  check (kind = 'postpone' or slot_at is not null)
);
create index proposals_match_idx on public.match_scheduling_proposals (match_id, status);

create table public.match_results (
  id uuid primary key default gen_random_uuid(),
  match_id uuid not null references public.matches (id) on delete cascade,
  team_id uuid not null references public.teams (id) on delete cascade,
  declared_by uuid references public.profiles (id) on delete set null,
  maps jsonb not null,
  score_a int not null,
  score_b int not null,
  rounds_a int not null,
  rounds_b int not null,
  winner_id uuid not null references public.teams (id) on delete cascade,
  status public.result_status not null default 'pending',
  comment text check (comment is null or char_length(comment) <= 1000),
  response_comment text check (response_comment is null or char_length(response_comment) <= 1000),
  responded_by uuid references public.profiles (id) on delete set null,
  responded_at timestamptz,
  created_at timestamptz not null default now()
);
create index match_results_match_idx on public.match_results (match_id, status);

create table public.match_disputes (
  id uuid primary key default gen_random_uuid(),
  match_id uuid not null references public.matches (id) on delete cascade,
  result_id uuid references public.match_results (id) on delete set null,
  team_id uuid references public.teams (id) on delete set null,
  opened_by uuid references public.profiles (id) on delete set null,
  kind public.dispute_kind not null,
  reason text not null check (char_length(reason) between 5 and 2000),
  status public.dispute_status not null default 'open',
  resolution text check (resolution is null or char_length(resolution) <= 2000),
  resolved_by uuid references public.profiles (id) on delete set null,
  resolved_at timestamptz,
  created_at timestamptz not null default now()
);
create index match_disputes_status_idx on public.match_disputes (status, created_at);
create index match_disputes_match_idx on public.match_disputes (match_id);

create table public.match_evidence (
  id uuid primary key default gen_random_uuid(),
  match_id uuid not null references public.matches (id) on delete cascade,
  result_id uuid references public.match_results (id) on delete set null,
  team_id uuid references public.teams (id) on delete set null,
  uploaded_by uuid references public.profiles (id) on delete set null,
  storage_path text not null unique,
  created_at timestamptz not null default now()
);
create index match_evidence_match_idx on public.match_evidence (match_id);

-- Classement calculé exclusivement par private.refresh_group_standings à partir des matchs validés.
create table public.standings (
  group_id uuid not null references public.groups (id) on delete cascade,
  team_id uuid not null references public.teams (id) on delete cascade,
  tournament_id uuid not null references public.tournaments (id) on delete cascade,
  played int not null default 0,
  wins int not null default 0,
  losses int not null default 0,
  forfeits int not null default 0,
  rounds_for int not null default 0,
  rounds_against int not null default 0,
  round_diff int not null default 0,
  points int not null default 0,
  h2h_points int not null default 0,
  rank int not null default 0,
  updated_at timestamptz not null default now(),
  primary key (group_id, team_id)
);

-- --------------------------------------------------------------------------
-- Notifications et journal
-- --------------------------------------------------------------------------
create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  kind text not null,
  title text not null check (char_length(title) between 1 and 140),
  body text not null default '' check (char_length(body) <= 2000),
  link text check (link is null or link ~ '^/'),
  match_id uuid references public.matches (id) on delete cascade,
  team_id uuid references public.teams (id) on delete cascade,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  read_at timestamptz
);
create index notifications_user_idx on public.notifications (user_id, created_at desc);

create table public.audit_logs (
  id bigint generated always as identity primary key,
  actor_id uuid references public.profiles (id) on delete set null,
  action text not null,
  entity_type text not null,
  entity_id uuid,
  tournament_id uuid references public.tournaments (id) on delete set null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index audit_logs_created_idx on public.audit_logs (created_at desc);
create index audit_logs_entity_idx on public.audit_logs (entity_type, entity_id);

-- updated_at automatique
create function private.touch_updated_at() returns trigger language plpgsql set search_path = '' as $$
begin new.updated_at := now(); return new; end $$;

create trigger profiles_touch before update on public.profiles for each row execute function private.touch_updated_at();
create trigger profile_private_touch before update on public.profile_private for each row execute function private.touch_updated_at();
create trigger teams_touch before update on public.teams for each row execute function private.touch_updated_at();
create trigger tournaments_touch before update on public.tournaments for each row execute function private.touch_updated_at();
create trigger settings_touch before update on public.tournament_settings for each row execute function private.touch_updated_at();
create trigger rules_touch before update on public.rules for each row execute function private.touch_updated_at();
create trigger matches_touch before update on public.matches for each row execute function private.touch_updated_at();
