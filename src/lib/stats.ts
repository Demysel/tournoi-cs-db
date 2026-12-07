// Statistiques (addendum 2, §6) : agrégats des lignes de public.team_stats(), qui ne comptent que des
// données validées. Un joueur reçoit les participations, titres et finales de l'équipe dont il était membre ;
// une agence, ceux des équipes qui la déclarent, et ses joueurs selon leur agence actuelle.

export type TeamStat = {
  tournament_id: string; team_id: string; played: number; wins: number; losses: number; draws: number; tiebreaks: number;
  rounds_won: number; rounds_lost: number; forfeit_wins: number; forfeit_losses: number; finalist: boolean; champion: boolean;
};
export type Member = { team_id: string; profile_id: string; steam_name: string; agency_id: string | null };

export type PlayerStat = { profile_id: string; steam_name: string; participations: number; titles: number; finals: number };
export type AgencyStat = {
  agency_id: string; editions: number; teams: number; players: number; titles: number; finals: number;
  played: number; wins: number; draws: number; tiebreaks: number; rounds_won: number;
};

export const byTitles = <T extends { titles: number; finals: number }>(a: T, b: T) => b.titles - a.titles || b.finals - a.finals;

export function aggregate(rows: TeamStat[], teamAgency: Map<string, string | null>, members: Member[]) {
  const row = new Map(rows.map((r) => [r.team_id, r])); // une équipe appartient à une seule édition

  const players = new Map<string, PlayerStat>();
  const counted = new Set<string>(); // joueur|édition
  for (const m of members) {
    const r = row.get(m.team_id);
    if (!r) continue; // équipe qui n'a joué aucune rencontre
    const p = players.get(m.profile_id) ?? { profile_id: m.profile_id, steam_name: m.steam_name, participations: 0, titles: 0, finals: 0 };
    if (!counted.has(`${m.profile_id}|${r.tournament_id}`)) {
      counted.add(`${m.profile_id}|${r.tournament_id}`);
      p.participations++;
      p.titles += r.champion ? 1 : 0;
      p.finals += r.finalist ? 1 : 0;
    }
    players.set(m.profile_id, p);
  }

  const agencies = new Map<string, AgencyStat>();
  const eds = new Map<string, Set<string>>();
  const pls = new Map<string, Set<string>>();
  const agency = (id: string) => {
    let a = agencies.get(id);
    if (!a) {
      a = { agency_id: id, editions: 0, teams: 0, players: 0, titles: 0, finals: 0, played: 0, wins: 0, draws: 0, tiebreaks: 0, rounds_won: 0 };
      agencies.set(id, a); eds.set(id, new Set()); pls.set(id, new Set());
    }
    return a;
  };
  for (const r of rows) {
    const id = teamAgency.get(r.team_id);
    if (!id) continue;
    const a = agency(id);
    eds.get(id)!.add(r.tournament_id);
    a.teams++;
    a.titles += r.champion ? 1 : 0;
    a.finals += r.finalist ? 1 : 0;
    a.played += r.played; a.wins += r.wins; a.draws += r.draws; a.tiebreaks += r.tiebreaks; a.rounds_won += r.rounds_won;
  }
  for (const m of members) if (m.agency_id && row.has(m.team_id)) { agency(m.agency_id); pls.get(m.agency_id)!.add(m.profile_id); }
  for (const a of agencies.values()) { a.editions = eds.get(a.agency_id)!.size; a.players = pls.get(a.agency_id)!.size; }

  return {
    players: [...players.values()]
      .sort((a, b) => byTitles(a, b) || b.participations - a.participations || a.steam_name.localeCompare(b.steam_name)),
    agencies: [...agencies.values()],
  };
}
