import { describe, expect, it } from "vitest";
import { seriesOutcome } from "@/components/match-actions";

describe("seriesOutcome (aperçu du vainqueur, même règle que la base)", () => {
  it("BO1 : score en manches", () => {
    expect(seriesOutcome("bo1", [{ map: null, a: 13, b: 9 }])).toEqual({ winner: "a", score: [13, 9] });
  });
  it("BO3 : score en cartes, série incomplète refusée", () => {
    expect(seriesOutcome("bo3", [{ map: null, a: 13, b: 9 }, { map: null, a: 7, b: 13 }])).toHaveProperty("error");
    expect(seriesOutcome("bo3", [{ map: null, a: 13, b: 9 }, { map: null, a: 7, b: 13 }, { map: null, a: 10, b: 13 }])).toEqual({ winner: "b", score: [1, 2] });
  });
  it("égalité sur une carte refusée", () => {
    expect(seriesOutcome("bo1", [{ map: null, a: 12, b: 12 }])).toHaveProperty("error");
  });
});
