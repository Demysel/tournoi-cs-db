// Types des lignes lues dans Supabase (sous-ensemble utilisé par l'interface).
export type TournamentStatus = "upcoming" | "registration_open" | "registration_closed" | "preparation" | "in_progress" | "finished";
export type MatchStatus =
  | "to_schedule" | "proposal_pending" | "scheduled" | "in_progress" | "result_pending"
  | "completed" | "disputed" | "postponed" | "forfeit" | "replay_needed";
export type MatchFormat = "bo1" | "bo3" | "bo5";
export type Phase = "groups" | "playoffs";

export type Agency = { id: string; name: string; city: string | null; info: string | null; is_active: boolean };
export type Profile = { id: string; steam_name: string; avatar_url?: string | null; agency_id: string | null; role: "player" | "admin" | "superadmin"; is_active: boolean; created_at: string };
export type Team = {
  id: string; tournament_id: string; name: string; tag: string | null; logo_url: string | null; agency_id: string | null;
  captain_id: string | null; created_at: string;
  agency?: string | null; // nom de l'agence de l'équipe (getTeams)
};
export type TeamMember = { team_id: string; profile_id: string; role: "starter" | "substitute"; joined_at: string };

export type Tournament = {
  id: string; name: string; slug: string; tagline: string; description: string; status: TournamentStatus;
  phase: Phase | null; registration_opens_at: string | null; registration_closes_at: string | null;
  starts_at: string | null; ends_at: string | null; champion_team_id: string | null; created_at: string; updated_at: string;
  year: number | null; archived_at: string | null; suspended_phases: Phase[];
};
export type Settings = {
  tournament_id: string; max_teams: number | null; max_teams_per_agency: number | null; require_same_agency: boolean;
  max_substitutes: number; group_size: number; qualifiers_per_group: number; points_win: number; points_loss: number;
  group_format: MatchFormat; playoff_format: MatchFormat; final_format: MatchFormat; third_place_match: boolean;
  forfeit_score: number; group_deadline: string | null; playoff_deadline: string | null;
  group_count: number | null; starters: number; min_players: number; substitution_rules: string; roster_deadline: string | null;
  response_hours: number; ranking_criteria: RankCriterion[]; map_pool: string[]; match_rules: string;
  playoff_map_pool: string[]; veto_enabled: boolean; veto_sequences: Record<MatchFormat, string>;
  veto_starter: "seed" | "other"; veto_side_rule: "choice" | "knife"; veto_replay_starter: "swap" | "same";
};
export type RankCriterion = "points" | "wins" | "h2h" | "round_diff" | "rounds_for" | "tiebreak";
export type Registration = {
  id: string; tournament_id: string; team_id: string; status: "pending" | "approved" | "rejected" | "withdrawn";
  note: string | null; created_at: string; decided_at: string | null;
};
export type Group = { id: string; tournament_id: string; name: string; position: number };
export type Round = { id: string; tournament_id: string; phase: Phase; number: number; name: string; format: MatchFormat; deadline: string | null };
export type MapScore = { map: string | null; a: number; b: number; side_a?: "CT" | "T" }; // side_a : côté de départ de l'équipe A
export type Match = {
  id: string; tournament_id: string; phase: Phase; round_id: string; group_id: string | null;
  team_a_id: string | null; team_b_id: string | null; status: MatchStatus; format: MatchFormat;
  scheduled_at: string | null; score_a: number | null; score_b: number | null; rounds_a: number | null; rounds_b: number | null;
  maps: MapScore[] | null; winner_id: string | null; is_forfeit: boolean; is_bye: boolean; completed_at: string | null; updated_at: string;
  deadline: string | null; // prolongation accordée par l'administration
};
export type Slot = {
  id: string; round_id: string; position: number; is_third_place: boolean; match_id: string;
  next_slot_id: string | null; seed_a: number | null; seed_b: number | null;
  src_a: SlotSource | null; src_b: SlotSource | null; // arbre automatique : origine de chaque case
};
/** « 1er de la poule » : { group, rank } ; « meilleur 3e » : { best: 3, n: 1 }. */
export type SlotSource = { group?: string; rank?: number; best?: number; n?: number };
export type Standing = {
  group_id: string; team_id: string; played: number; wins: number; losses: number; forfeits: number;
  rounds_for: number; rounds_against: number; round_diff: number; points: number; h2h_points: number; rank: number; penalty: number;
};
export type Proposal = {
  id: string; match_id: string; team_id: string; kind: "slot" | "postpone"; slot_at: string | null; message: string | null;
  response: string | null; status: "pending" | "accepted" | "rejected" | "withdrawn" | "superseded"; created_at: string;
};
export type Result = {
  id: string; match_id: string; team_id: string | null; declared_by: string | null; maps: MapScore[]; score_a: number; score_b: number; winner_id: string | null; game_no: number;
  status: "pending" | "confirmed" | "contested" | "superseded"; comment: string | null; response_comment: string | null; created_at: string;
};
export type Dispute = {
  id: string; match_id: string; result_id: string | null; team_id: string | null; kind: "result" | "scheduling" | "no_show" | "behaviour" | "other" | "unresponsive" | "forfeit_request";
  reason: string; status: "open" | "resolved" | "rejected"; resolution: string | null; created_at: string; resolved_at: string | null;
};
export type Notification = { id: string; kind: string; title: string; body: string; link: string | null; created_at: string; read_at: string | null };
export type RuleSection = { key?: string; title: string; body: string };
export type Rules = { id: string; tournament_id: string; version: number; status: "draft" | "published"; sections: RuleSection[]; published_at: string | null; updated_at: string; change_note: string | null };
export type MatchMessage = { id: string; match_id: string; author_id: string | null; team_id: string | null; body: string; is_code: boolean; created_at: string };
export type RosterRequest = {
  id: string; team_id: string; profile_id: string; action: "add" | "remove" | "starter" | "substitute"; reason: string;
  status: "pending" | "approved" | "rejected" | "cancelled"; decision: string | null; created_at: string;
};
export type Announcement = { id: string; tournament_id: string | null; title: string; body: string; link: string | null; created_at: string };

/** Catégories d'e-mails réglables (private.notif_category) ; la discipline part toujours par e-mail. */
export const NOTIF_CATEGORIES = [
  { value: "team", label: "Équipe et effectif (invitations, capitanat, inscriptions)" },
  { value: "match", label: "Rencontres et créneaux (propositions, reports, rappels)" },
  { value: "result", label: "Résultats et litiges" },
  { value: "veto", label: "Pick & Ban" },
  { value: "announcement", label: "Annonces et règlement" },
];
