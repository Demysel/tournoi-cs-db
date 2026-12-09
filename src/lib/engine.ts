// Calculs côté interface pour l'administration : propositions de poules et de têtes de série.
// Ce ne sont que des propositions : la base valide et crée les poules / l'arbre (admin_create_groups, admin_create_bracket).

export type TeamRef = { id: string; agencyId: string | null };

/** Nombre de poules proposé : taille cible, au moins 3 équipes par poule quand c'est possible. */
export function suggestGroupCount(n: number, target: number): number {
  if (n < 2) return 0;
  let g = Math.max(1, Math.round(n / target));
  if (n >= 3) g = Math.min(g, Math.floor(n / 3));
  return Math.max(1, g);
}

/** Mélange de Fisher-Yates (random injectable pour les tests). */
export function shuffle<T>(arr: readonly T[], random = Math.random): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Répartit les équipes en `groups` poules équilibrées (écart de taille ≤ 1) en séparant
 *  autant que possible les équipes d'une même agence. */
export function distributeGroups(teams: readonly TeamRef[], groups: number, random = Math.random): string[][] {
  const g = Math.max(1, Math.min(groups, teams.length));
  const byAgency = new Map<string, TeamRef[]>();
  for (const t of shuffle(teams, random)) {
    const k = t.agencyId ?? `_${t.id}`;
    byAgency.set(k, [...(byAgency.get(k) ?? []), t]);
  }
  // Les plus grosses agences d'abord, puis distribution tour à tour : deux équipes d'une même agence
  // tombent dans des poules différentes tant que l'agence a au plus `g` équipes.
  const ordered = [...byAgency.values()].sort((a, b) => b.length - a.length).flat();
  const result: string[][] = Array.from({ length: g }, () => []);
  ordered.forEach((t, i) => result[i % g].push(t.id));
  return result;
}

export type StandingRef = { teamId: string; groupId: string; rank: number; played: number; points: number; roundDiff: number; roundsFor: number };

/** Têtes de série : 1ers de poule, puis 2es…, classés entre eux en moyenne par match (poules inégales) : points, différence, manches. */
const avg = (s: StandingRef, k: "points" | "roundDiff" | "roundsFor") => (s.played ? s[k] / s.played : 0);

export function seedQualifiers(standings: readonly StandingRef[], perGroup: number): StandingRef[] {
  const tiers: StandingRef[][] = [];
  for (let r = 1; r <= perGroup; r++) {
    tiers.push(
      standings.filter((s) => s.rank === r)
        .sort((a, b) => avg(b, "points") - avg(a, "points") || avg(b, "roundDiff") - avg(a, "roundDiff") || avg(b, "roundsFor") - avg(a, "roundsFor")),
    );
  }
  return avoidSameGroup(tiers.flat());
}

/** Taille du tableau (puissance de 2) et ordre classique des têtes de série (1-8, 4-5, 2-7, 3-6…). */
export function seedOrder(size: number): number[] {
  let order = [1];
  while (order.length < size) order = order.flatMap((s) => [s, 2 * order.length + 1 - s]);
  return order;
}
export const bracketSize = (n: number) => (n <= 2 ? 2 : 2 ** Math.ceil(Math.log2(n)));

/** Premier tour : évite qu'une équipe retrouve un adversaire de sa poule, en échangeant
 *  des équipes de même niveau (même rang de poule) quand c'est possible. */
export function avoidSameGroup(seeds: StandingRef[]): StandingRef[] {
  const s = [...seeds];
  const size = bracketSize(s.length);
  const order = seedOrder(size);
  const pairs: [number, number][] = [];
  for (let i = 0; i < order.length; i += 2) {
    const [a, b] = [order[i] - 1, order[i + 1] - 1];
    if (a < s.length && b < s.length) pairs.push([a, b]);
  }
  const clash = (i: number) => pairs.some(([a, b]) => (a === i || b === i) && s[a].groupId === s[b].groupId);
  for (const [, b] of pairs) {
    if (!clash(b)) continue;
    for (let j = 0; j < s.length; j++) {
      if (j === b || s[j].rank !== s[b].rank) continue;
      [s[b], s[j]] = [s[j], s[b]];
      if (!clash(b) && !clash(j)) break;
      [s[b], s[j]] = [s[j], s[b]];
    }
  }
  return s;
}
