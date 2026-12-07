import { describe, expect, it } from "vitest";
import { seriesOutcome } from "@/components/match-actions";

const m = (a: number, b: number, map: string | null = "Mirage") => ({ map, a, b });

describe("seriesOutcome (aperçu de l'issue, même règle que la base)", () => {
  it("BO1 : score en manches", () => {
    expect(seriesOutcome("bo1", [m(13, 9)])).toEqual({ winner: "a", score: [13, 9] });
  });
  it("BO1 : match nul accepté (départage ensuite)", () => {
    expect(seriesOutcome("bo1", [m(12, 12)])).toEqual({ draw: true, score: [12, 12] });
  });
  it("BO3 : score en cartes, série incomplète refusée, carte nulle ignorée", () => {
    expect(seriesOutcome("bo3", [m(13, 9), m(7, 13)])).toHaveProperty("error");
    expect(seriesOutcome("bo3", [m(13, 9), m(7, 13), m(10, 13)])).toEqual({ winner: "b", score: [1, 2] });
    expect(seriesOutcome("bo3", [m(13, 9), m(12, 12), m(13, 7)])).toEqual({ winner: "a", score: [2, 0] });
  });
  it("carte obligatoire", () => {
    expect(seriesOutcome("bo1", [m(13, 9, null)])).toHaveProperty("error");
  });
});
