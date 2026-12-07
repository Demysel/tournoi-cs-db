import { describe, expect, it } from "vitest";
import { aggregate, type TeamStat } from "./stats";

const s = (tournament_id: string, team_id: string, over: Partial<TeamStat> = {}): TeamStat => ({
  tournament_id, team_id, played: 0, wins: 0, losses: 0, draws: 0, tiebreaks: 0, rounds_won: 0, rounds_lost: 0,
  forfeit_wins: 0, forfeit_losses: 0, finalist: false, champion: false, ...over,
});

describe("statistiques", () => {
  it("joueurs : participations, titres et finales de leurs équipes ; agences : équipes, joueurs, titres", () => {
    const rows = [
      s("e1", "t1", { played: 3, wins: 3, draws: 1, tiebreaks: 1, rounds_won: 50, finalist: true, champion: true }),
      s("e1", "t2", { played: 3, wins: 1, rounds_won: 30, finalist: true }),
      s("e2", "t3", { played: 2, wins: 2, rounds_won: 26, finalist: true, champion: true }),
    ];
    const teamAgency = new Map([["t1", "lyon"], ["t2", "paris"], ["t3", "lyon"], ["t4", "paris"]]);
    const members = [
      { team_id: "t1", profile_id: "ana", steam_name: "Ana", agency_id: "lyon" },
      { team_id: "t3", profile_id: "ana", steam_name: "Ana", agency_id: "lyon" },
      { team_id: "t2", profile_id: "bob", steam_name: "Bob", agency_id: "lyon" }, // joueur lyonnais dans une équipe parisienne
      { team_id: "t4", profile_id: "cid", steam_name: "Cid", agency_id: "paris" }, // équipe sans rencontre : ignorée
    ];
    const { players, agencies } = aggregate(rows, teamAgency, members);
    expect(players).toEqual([
      { profile_id: "ana", steam_name: "Ana", participations: 2, titles: 2, finals: 2 },
      { profile_id: "bob", steam_name: "Bob", participations: 1, titles: 0, finals: 1 },
    ]);
    const lyon = agencies.find((a) => a.agency_id === "lyon")!;
    const paris = agencies.find((a) => a.agency_id === "paris")!;
    expect(lyon).toEqual({ agency_id: "lyon", editions: 2, teams: 2, players: 2, titles: 2, finals: 2, played: 5, wins: 5, draws: 1, tiebreaks: 1, rounds_won: 76 });
    expect(paris).toMatchObject({ editions: 1, teams: 1, players: 0, titles: 0, finals: 1 });
  });
});
