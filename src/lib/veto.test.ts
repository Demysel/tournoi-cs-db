import { describe, expect, it } from "vitest";
import { nextStep, phasePool, plannedMaps, remainingMaps, vetoGaps, type VetoAction } from "./veto";

const act = (step: number, kind: VetoAction["kind"], team_id: string | null, map: string, side: VetoAction["side"] = null): VetoAction =>
  ({ id: step, veto_id: "v", step, kind, team_id, map, side, by_admin: false, note: null, created_at: "" });

// BO3 : A = équipe B du match (elle commence), B = équipe A du match.
const bo3 = [
  act(1, "ban", "tb", "Alpha"), act(2, "ban", "ta", "Bravo"),
  act(3, "pick", "tb", "Charlie"), act(4, "side", "ta", "Charlie", "CT"),
  act(5, "pick", "ta", "Delta"), act(6, "side", "tb", "Delta", "CT"),
  act(7, "ban", "tb", "Echo"), act(8, "ban", "ta", "Foxtrot"),
  act(9, "decider", null, "Golf"), act(10, "side", "tb", "Golf", "T"),
];

describe("veto", () => {
  it("cartes prévues : ordre du veto, côté ramené à l'équipe A du match", () => {
    expect(plannedMaps([...bo3].reverse(), "ta")).toEqual([
      { map: "Charlie", sideA: "CT" }, { map: "Delta", sideA: "T" }, { map: "Golf", sideA: "CT" },
    ]);
    expect(nextStep(bo3)).toBe(11);
    expect(nextStep([])).toBe(1);
    expect(remainingMaps(["Alpha", "Golf", "Hotel"], bo3.slice(0, 8))).toEqual(["Golf", "Hotel"]);
  });

  it("écarts : carte et côté différents, carte hors veto ; carte nulle rejouée sans écart", () => {
    const planned = plannedMaps(bo3, "ta");
    expect(vetoGaps(planned, [{ map: "charlie", a: 13, b: 5, side_a: "CT" }, { map: "Delta", a: 5, b: 13 }, { map: "Golf", a: 13, b: 9 }], "Rouge")).toEqual([]);
    expect(vetoGaps(planned, [{ map: "Delta", a: 13, b: 5 }, { map: "Delta", a: 13, b: 5, side_a: "CT" }], "Rouge")).toEqual([
      "Carte 1 : prévue Charlie, jouée Delta", "Carte 2 (Delta) : Rouge devait commencer T, a commencé CT",
    ]);
    expect(vetoGaps(planned, [{ map: "Charlie", a: 12, b: 12 }, { map: "Charlie", a: 13, b: 5 }, { map: "Delta", a: 13, b: 5 }], "Rouge")).toEqual([]);
    expect(vetoGaps([{ map: "Golf", sideA: null }], [{ map: "Golf", a: 1, b: 13 }, { map: "Hotel", a: 13, b: 1 }], "Rouge")).toEqual(["Carte 2 (Hotel) : hors veto"]);
  });

  it("pool de la phase finale, sinon celui des poules", () => {
    expect(phasePool({ map_pool: ["A"], playoff_map_pool: [] }, "playoffs")).toEqual(["A"]);
    expect(phasePool({ map_pool: ["A"], playoff_map_pool: ["B"] }, "playoffs")).toEqual(["B"]);
    expect(phasePool({ map_pool: ["A"], playoff_map_pool: ["B"] }, "groups")).toEqual(["A"]);
  });
});
