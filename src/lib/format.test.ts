import { describe, expect, it } from "vitest";
import { displayStatus, toParisInput } from "./format";

describe("heure de Paris", () => {
  it("convertit un instant en champ datetime-local, été comme hiver", () => {
    expect(toParisInput("2026-12-10T19:30:00Z")).toBe("2026-12-10T20:30"); // UTC+1
    expect(toParisInput("2026-07-10T18:30:00Z")).toBe("2026-07-10T20:30"); // UTC+2
    expect(toParisInput(null)).toBe("");
  });

  it("affiche « En cours » pour un match confirmé dont l'heure est passée", () => {
    const base = { team_a_id: "a", team_b_id: "b", is_bye: false };
    expect(displayStatus({ ...base, status: "scheduled", scheduled_at: "2020-01-01T10:00:00Z" })).toBe("En cours");
    expect(displayStatus({ ...base, status: "scheduled", scheduled_at: "2999-01-01T10:00:00Z" })).toBe("Date confirmée");
    expect(displayStatus({ ...base, team_b_id: null, status: "to_schedule", scheduled_at: null })).toBe("En attente des équipes");
  });
});
