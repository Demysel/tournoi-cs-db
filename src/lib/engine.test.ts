import { describe, expect, it } from "vitest";
import { avoidSameGroup, bracketSize, distributeGroups, seedOrder, seedQualifiers, suggestGroupCount, type StandingRef } from "./engine";

const rng = (seed = 1) => () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;

describe("poules", () => {
  it("propose un nombre de poules adapté", () => {
    expect([2, 3, 5, 6, 7, 8, 9, 10, 12, 16, 17].map((n) => suggestGroupCount(n, 4))).toEqual([1, 1, 1, 2, 2, 2, 2, 3, 3, 4, 4]);
    expect(suggestGroupCount(1, 4)).toBe(0);
  });

  it("équilibre les poules (écart ≤ 1) et place chaque équipe une fois", () => {
    const teams = Array.from({ length: 11 }, (_, i) => ({ id: `t${i}`, agencyId: `a${i % 4}` }));
    const groups = distributeGroups(teams, 3, rng());
    const sizes = groups.map((g) => g.length);
    expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
    expect(groups.flat().sort()).toEqual(teams.map((t) => t.id).sort());
  });

  it("sépare les équipes d'une même agence quand c'est possible", () => {
    const teams = [
      { id: "h1", agencyId: "hendaye" }, { id: "h2", agencyId: "hendaye" }, { id: "h3", agencyId: "hendaye" },
      { id: "b1", agencyId: "bordeaux" }, { id: "b2", agencyId: "bordeaux" }, { id: "x", agencyId: null },
    ];
    for (let s = 1; s < 20; s++) {
      const groups = distributeGroups(teams, 3, rng(s));
      for (const g of groups) {
        expect(g.filter((id) => id.startsWith("h")).length).toBeLessThanOrEqual(1);
        expect(g.filter((id) => id.startsWith("b")).length).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe("arbre", () => {
  it("ordre des têtes de série et taille du tableau", () => {
    expect(seedOrder(8)).toEqual([1, 8, 4, 5, 2, 7, 3, 6]);
    expect(seedOrder(4)).toEqual([1, 4, 2, 3]);
    expect([2, 3, 5, 8, 9, 16].map(bracketSize)).toEqual([2, 4, 8, 8, 16, 16]);
  });

  it("classe les qualifiés : vainqueurs de poule puis deuxièmes, au mérite", () => {
    const st: StandingRef[] = [
      { teamId: "A1", groupId: "A", rank: 1, played: 3, points: 9, roundDiff: 20, roundsFor: 39 },
      { teamId: "A2", groupId: "A", rank: 2, played: 3, points: 6, roundDiff: 5, roundsFor: 30 },
      { teamId: "B1", groupId: "B", rank: 1, played: 3, points: 9, roundDiff: 25, roundsFor: 39 },
      { teamId: "B2", groupId: "B", rank: 2, played: 3, points: 3, roundDiff: -2, roundsFor: 25 },
      { teamId: "B3", groupId: "B", rank: 3, played: 3, points: 3, roundDiff: -5, roundsFor: 20 },
    ];
    // Au mérite : B1, A1, A2, B2 ; mais 1 contre 4 opposerait B1 à B2 (même poule) → A2 et B2 sont échangés.
    expect(seedQualifiers(st, 2).map((s) => s.teamId)).toEqual(["B1", "A1", "B2", "A2"]);
  });

  it("poules inégales : compare la moyenne par match, pas le total", () => {
    const st: StandingRef[] = [
      { teamId: "A1", groupId: "A", rank: 1, played: 3, points: 9, roundDiff: 30, roundsFor: 39 }, // 3 pts / match
      { teamId: "B1", groupId: "B", rank: 1, played: 2, points: 6, roundDiff: 26, roundsFor: 26 }, // 3 pts, +13 / match
    ];
    expect(seedQualifiers(st, 1).map((s) => s.teamId)).toEqual(["B1", "A1"]);
  });

  it("évite un premier tour entre équipes de la même poule", () => {
    // 4 poules, 2 qualifiés : 1v8, 4v5, 2v7, 3v6 ; sans échange, B1 (seed 1) affronterait B2 (seed 8).
    const mk = (g: string, rank: number, pts: number): StandingRef => ({ teamId: `${g}${rank}`, groupId: g, rank, played: 3, points: pts, roundDiff: 0, roundsFor: 0 });
    const st = [mk("B", 1, 9), mk("A", 1, 8), mk("C", 1, 7), mk("D", 1, 6), mk("A", 2, 5), mk("C", 2, 4), mk("D", 2, 3), mk("B", 2, 2)];
    const seeded = avoidSameGroup(st);
    const order = seedOrder(8);
    for (let i = 0; i < 8; i += 2) {
      expect(seeded[order[i] - 1].groupId).not.toBe(seeded[order[i + 1] - 1].groupId);
    }
    expect(seeded.slice(0, 4).map((s) => s.rank)).toEqual([1, 1, 1, 1]);
  });
});
