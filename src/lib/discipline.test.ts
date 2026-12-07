import { describe, expect, it } from "vitest";
import { canAppeal, decisionStatus, kindLabel, type Decision } from "./discipline";

const now = Date.parse("2026-12-07T12:00:00Z");
const d = (over: Partial<Decision> = {}): Decision => ({
  id: "s", tournament_id: "t", team_id: null, profile_id: "p", match_id: null, kind: "suspension", points: 0, reason: "Motif",
  status: "active", ends_at: null, created_at: "2026-12-05T12:00:00Z", created_by: "admin", ...over,
});

describe("discipline", () => {
  it("statut affiché : en vigueur, recours en cours, terminée, levée, annulée", () => {
    expect(decisionStatus(d(), null, now).label).toBe("En vigueur");
    expect(decisionStatus(d(), { outcome: null }, now).label).toBe("En vigueur · recours en cours");
    expect(decisionStatus(d(), { outcome: "upheld" }, now).label).toBe("En vigueur");
    expect(decisionStatus(d({ ends_at: "2026-12-06T12:00:00Z" }), null, now).label).toBe("Terminée");
    expect(decisionStatus(d({ status: "lifted" }), null, now).label).toBe("Levée");
    expect(decisionStatus(d({ status: "annulled" }), null, now).label).toBe("Annulée");
    expect(kindLabel(d({ kind: "points", points: 1 }))).toBe("Sanction sportive : retrait de 1 point");
    expect(kindLabel(d({ kind: "points", points: 3 }))).toBe("Sanction sportive : retrait de 3 points");
  });

  it("recours : joueur visé ou capitaine de l'équipe visée, une fois, sous 7 jours, pas sur une décision annulée", () => {
    expect(canAppeal(d(), null, "p", [], now)).toBe(true);
    expect(canAppeal(d(), null, "x", [], now)).toBe(false);
    expect(canAppeal(d({ profile_id: null, team_id: "team" }), null, "cap", ["team"], now)).toBe(true);
    expect(canAppeal(d({ profile_id: null, team_id: "team" }), null, "membre", [], now)).toBe(false);
    expect(canAppeal(d(), { id: "a", sanction_id: "s", filed_by: "p", body: "", created_at: "", outcome: null, answer: null, answered_by: null, answered_at: null }, "p", [], now)).toBe(false);
    expect(canAppeal(d({ status: "annulled" }), null, "p", [], now)).toBe(false);
    expect(canAppeal(d({ created_at: "2026-11-29T12:00:00Z" }), null, "p", [], now)).toBe(false);
  });
});
