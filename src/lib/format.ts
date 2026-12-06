import type { MatchFormat, MatchStatus, Match, TournamentStatus } from "./types";

export const TZ = "Europe/Paris";

const dtf = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("fr-FR", { timeZone: TZ, ...o });
const fDateTime = dtf({ weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const fDate = dtf({ day: "numeric", month: "long", year: "numeric" });
const fShort = dtf({ day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });

/** « jeu. 10 déc., 20:30 » (heure de Paris) */
export const formatDateTime = (iso: string | null | undefined) => (iso ? fDateTime.format(new Date(iso)) : "—");
/** « 10 décembre 2026 » */
export const formatDate = (iso: string | null | undefined) => (iso ? fDate.format(new Date(iso)) : "—");
/** « 10/12/2026 20:30 » */
export const formatShort = (iso: string | null | undefined) => (iso ? fShort.format(new Date(iso)) : "—");

/** Instant → valeur d'un champ datetime-local en heure de Paris (« 2026-12-10T20:30 »). */
export function toParisInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const p = Object.fromEntries(
    dtf({ year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(new Date(iso)).map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

export const TOURNAMENT_STATUS: Record<TournamentStatus, string> = {
  upcoming: "Inscriptions à venir",
  registration_open: "Inscriptions ouvertes",
  registration_closed: "Inscriptions fermées",
  preparation: "Tournoi en préparation",
  in_progress: "Tournoi en cours",
  finished: "Tournoi terminé",
};

export const MATCH_STATUS: Record<MatchStatus, string> = {
  to_schedule: "À planifier",
  proposal_pending: "Proposition en attente",
  scheduled: "Date confirmée",
  in_progress: "En cours",
  result_pending: "Résultat à confirmer",
  completed: "Terminé",
  disputed: "Litige",
  postponed: "Reporté",
  forfeit: "Forfait",
};

export const FORMAT: Record<MatchFormat, string> = { bo1: "BO1", bo3: "BO3", bo5: "BO5" };

/** Statut affiché : « En cours » si l'heure confirmée est passée sans résultat ; « En attente des équipes » si l'arbre n'est pas rempli. */
export function displayStatus(m: Pick<Match, "status" | "scheduled_at" | "team_a_id" | "team_b_id" | "is_bye">, now = Date.now()) {
  if (m.is_bye) return "Exemption";
  if (!m.team_a_id || !m.team_b_id) return "En attente des équipes";
  if (m.status === "scheduled" && m.scheduled_at && new Date(m.scheduled_at).getTime() <= now) return MATCH_STATUS.in_progress;
  return MATCH_STATUS[m.status];
}

export type Tone = "accent" | "steel" | "good" | "bad" | "muted";
export function statusTone(status: MatchStatus): Tone {
  if (status === "completed" || status === "forfeit") return "good";
  if (status === "disputed") return "bad";
  if (status === "scheduled" || status === "in_progress") return "steel";
  if (status === "proposal_pending" || status === "result_pending") return "accent";
  return "muted";
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n > 1 ? many : one}`;

/** Instant passé ? (calcul hors rendu React) */
export const isPast = (iso: string | null | undefined) => !!iso && new Date(iso).getTime() < Date.now();
