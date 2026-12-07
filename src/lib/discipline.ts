// Discipline (public.sanctions, sanction_appeals, sanction_events) : libellés, statut affiché, droit au recours.
import type { Tone } from "./format";

export type DecisionKind = "warning" | "points" | "other" | "forfeit" | "disqualification" | "suspension" | "exclusion";
export type Decision = {
  id: string; tournament_id: string; team_id: string | null; profile_id: string | null; match_id: string | null;
  kind: DecisionKind; points: number; reason: string; status: "active" | "lifted" | "annulled";
  ends_at: string | null; created_at: string; created_by: string | null;
};
export type Appeal = {
  id: string; sanction_id: string; filed_by: string | null; body: string; created_at: string;
  outcome: "upheld" | "modified" | "annulled" | null; answer: string | null; answered_by: string | null; answered_at: string | null;
};
export type DecisionEvent = {
  id: number; sanction_id: string; kind: "create" | "update" | "appeal" | "answer"; actor: string | null;
  before: Record<string, unknown> | null; after: Record<string, unknown> | null; note: string | null; created_at: string;
};

export const KIND_LABEL: Record<DecisionKind, string> = {
  warning: "Avertissement",
  points: "Sanction sportive : retrait de points",
  other: "Sanction sportive",
  forfeit: "Forfait décidé par l'administration",
  disqualification: "Disqualification",
  suspension: "Suspension",
  exclusion: "Exclusion du tournoi",
};
export const OUTCOME_LABEL = { upheld: "décision maintenue", modified: "décision modifiée", annulled: "décision annulée" } as const;
export const EVENT_LABEL = { create: "Décision", update: "Modification", appeal: "Recours", answer: "Réponse au recours" } as const;
export const STATUS_LABEL = { active: "En vigueur", lifted: "Levée", annulled: "Annulée" } as const;
export const APPEAL_DAYS = 7;

export const kindLabel = (d: Pick<Decision, "kind" | "points">) =>
  d.kind === "points" ? `Sanction sportive : retrait de ${d.points} point${d.points > 1 ? "s" : ""}` : KIND_LABEL[d.kind];

/** Statut affiché : annulée, levée, terminée (fin de suspension passée), en vigueur (avec ou sans recours en cours). */
export function decisionStatus(d: Pick<Decision, "status" | "ends_at">, appeal?: Pick<Appeal, "outcome"> | null, now = Date.now()): { label: string; tone: Tone } {
  if (d.status !== "active") return { label: STATUS_LABEL[d.status], tone: "muted" };
  if (d.ends_at && Date.parse(d.ends_at) <= now) return { label: "Terminée", tone: "muted" };
  if (appeal && !appeal.outcome) return { label: "En vigueur · recours en cours", tone: "accent" };
  return { label: "En vigueur", tone: "bad" };
}

export const appealDeadline = (d: Pick<Decision, "created_at">) => new Date(Date.parse(d.created_at) + APPEAL_DAYS * 86_400_000);

/** Recours : joueur visé ou capitaine de l'équipe visée, une seule fois, sous 7 jours, décision non annulée (contrôlé aussi en base). */
export function canAppeal(d: Decision, appeal: Appeal | null | undefined, userId: string, captainOf: string[], now = Date.now()) {
  return !appeal && d.status !== "annulled" && now <= appealDeadline(d).getTime()
    && (d.profile_id === userId || (!!d.team_id && captainOf.includes(d.team_id)));
}
