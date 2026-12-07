// Veto des cartes : lecture de l'historique (public.vetoes, public.veto_actions) et écarts avec les parties déclarées.
import type { MapScore, MatchFormat, Phase, Settings } from "./types";

export type Side = "CT" | "T";
export type VetoStep = { team: "A" | "B" | null; action: "ban" | "pick" | "decider" | "side"; of?: number };
export type Veto = {
  id: string; match_id: string; game_no: number; format: MatchFormat; pool: string[]; plan: VetoStep[];
  team_a: string; team_b: string; // team_a = l'équipe qui commence le veto (pas forcément l'équipe A du match)
  status: "in_progress" | "done" | "validated" | "cancelled"; created_at: string; closed_at: string | null;
};
export type VetoAction = {
  id: number; veto_id: string; step: number | null;
  kind: "ban" | "pick" | "decider" | "side" | "validate" | "cancel_request" | "cancel";
  team_id: string | null; map: string | null; side: Side | null; by_admin: boolean; note: string | null; created_at: string;
};
export type PlannedMap = { map: string; sideA: Side | null }; // sideA = côté de départ de l'équipe A du match

/** Pool de la phase : celui de la phase finale s'il est défini, sinon celui des poules. */
export const phasePool = (s: Pick<Settings, "map_pool" | "playoff_map_pool">, phase: Phase) =>
  phase === "playoffs" && s.playoff_map_pool?.length ? s.playoff_map_pool : s.map_pool;

const steps = (actions: VetoAction[]) => actions.filter((a) => a.step !== null).sort((x, y) => x.step! - y.step!);
export const nextStep = (actions: VetoAction[]) => Math.max(0, ...steps(actions).map((a) => a.step!)) + 1;
export const remainingMaps = (pool: string[], actions: VetoAction[]) =>
  pool.filter((m) => !actions.some((a) => ["ban", "pick", "decider"].includes(a.kind) && a.map === m));

/** Cartes à jouer dans l'ordre du veto (choix puis carte restante), avec le côté de départ de l'équipe A du match. */
export function plannedMaps(actions: VetoAction[], matchTeamA: string): PlannedMap[] {
  const s = steps(actions);
  return s.filter((a) => a.kind === "pick" || a.kind === "decider").map((a) => {
    const side = s.find((x) => x.kind === "side" && x.map === a.map)?.side ?? null;
    const chooser = s.find((x) => x.kind === "side" && x.map === a.map)?.team_id;
    return { map: a.map!, sideA: !side ? null : chooser === matchTeamA ? side : side === "CT" ? "T" : "CT" };
  });
}

/**
 * Écarts entre le veto et les cartes déclarées : signalés, jamais corrigés. Une carte nulle d'une série se rejoue :
 * la même carte juste après une carte nulle n'avance pas dans le veto.
 */
export function vetoGaps(planned: PlannedMap[], played: MapScore[], teamA: string): string[] {
  const gaps: string[] = [];
  let j = 0;
  played.forEach((p, i) => {
    const prev = played[i - 1];
    const replay = !!prev && prev.a === prev.b && p.map === prev.map;
    const exp = replay ? planned[j - 1] : planned[j++];
    const n = `Carte ${i + 1}`;
    if (!exp) gaps.push(`${n} (${p.map ?? "?"}) : hors veto`);
    else if ((p.map ?? "").toLowerCase() !== exp.map.toLowerCase()) gaps.push(`${n} : prévue ${exp.map}, jouée ${p.map ?? "?"}`);
    else if (exp.sideA && p.side_a && p.side_a !== exp.sideA) gaps.push(`${n} (${exp.map}) : ${teamA} devait commencer ${exp.sideA}, a commencé ${p.side_a}`);
  });
  return gaps;
}
