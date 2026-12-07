// Addendum 2, §3 et §11 : consultation sans connexion ; résultats confirmés publiés ; litiges, résultats non
// confirmés, refus d'inscription et notes internes jamais publiés ; données personnelles protégées.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  anon, bo1, closeSql, drawAndLaunch, makeAgency, makeOpenTournament, makeTeam, makeUser, matchesOf, ok, publishedRules, registerTeams, type User,
} from "./helpers";

let admin: User;
let agency: string;

beforeAll(async () => {
  admin = await makeUser({ admin: true });
  agency = await makeAgency(admin);
});
afterAll(closeSql);

describe("espace public", () => {
  it("visiteur : résultats confirmés seulement, litige masqué, refus d'inscription et notes non publiés", async () => {
    const t = await makeOpenTournament(admin);
    const teams = await registerTeams(admin, t, agency, 3);
    const refused = await makeTeam(agency, 0, t);
    const reg = await ok<string>(refused.captain.db, "register_team", { p_tournament: t, p_team: refused.teamId, p_rules_id: await publishedRules(admin.db, t) });
    await ok(admin.db, "admin_decide_registration", { p_registration: reg, p_approve: false, p_note: "Motif interne confidentiel" });
    const ids = teams.map((x) => x.teamId);
    await drawAndLaunch(admin, t, [ids]);
    const cap = new Map(teams.map((x) => [x.teamId, x.captain]));
    const [m1, m2, m3] = await matchesOf(t, "groups");

    // m1 confirmé, m2 déclaré sans confirmation, m3 contesté (litige)
    const r1 = await ok<string>(cap.get(m1.team_a_id)!.db, "declare_result", { p_match: m1.id, p_maps: bo1(13, 6) });
    await ok(cap.get(m1.team_b_id)!.db, "respond_result", { p_result: r1, p_confirm: true });
    await ok(cap.get(m2.team_a_id)!.db, "declare_result", { p_match: m2.id, p_maps: bo1(13, 11) });
    const r3 = await ok<string>(cap.get(m3.team_a_id)!.db, "declare_result", { p_match: m3.id, p_maps: bo1(13, 2) });
    await ok(cap.get(m3.team_b_id)!.db, "respond_result", { p_result: r3, p_confirm: false, p_comment: "Score faux" });

    const visitor = anon();
    const { data: pub, error } = await visitor.rpc("public_matches").eq("tournament_id", t);
    expect(error).toBeNull();
    const get = (id: string) => pub!.find((m: { id: string }) => m.id === id)!;
    expect(get(m1.id)).toMatchObject({ status: "completed", rounds_a: 13, rounds_b: 6 });
    expect(get(m2.id)).toMatchObject({ status: "result_pending", score_a: null, rounds_a: null });
    expect(get(m3.id)).toMatchObject({ status: "result_pending", previous_status: null, score_a: null, rounds_a: null });
    expect(JSON.stringify(pub)).not.toContain("disputed");

    // Rien en lecture directe pour un visiteur ; litiges, propositions de résultat et notes inaccessibles.
    expect((await visitor.from("matches").select("id").eq("tournament_id", t)).data).toEqual([]);
    expect((await visitor.from("match_results").select("id").eq("match_id", m3.id)).data).toEqual([]);
    expect((await visitor.from("match_disputes").select("id").eq("match_id", m3.id)).data).toEqual([]);
    expect((await visitor.from("tournament_registrations").select("id").eq("tournament_id", t)).data).toEqual([]);
    const { data: regs } = await visitor.rpc("public_registrations").eq("tournament_id", t);
    expect(regs!.map((r: { team_id: string }) => r.team_id).sort()).toEqual([...ids].sort());
    expect(regs!.every((r: { note: string | null; registered_by: string | null }) => r.note === null && r.registered_by === null)).toBe(true);
    expect(JSON.stringify(regs)).not.toContain("Motif interne");

    // Un joueur d'une autre équipe ne voit pas non plus le litige.
    const other = await makeUser();
    const { data: seen } = await other.db.rpc("public_matches").eq("id", m3.id).single();
    expect(seen).toMatchObject({ status: "result_pending" });
    expect((await other.db.from("matches").select("id").eq("id", m3.id)).data).toEqual([]);

    // Les équipes du match et l'administration le voient.
    expect((await cap.get(m3.team_a_id)!.db.rpc("public_matches").eq("id", m3.id).single()).data).toMatchObject({ status: "disputed" });
    expect((await cap.get(m3.team_a_id)!.db.from("matches").select("status").eq("id", m3.id).single()).data).toMatchObject({ status: "disputed" });
    expect((await admin.db.rpc("public_matches").eq("id", m3.id).single()).data).toMatchObject({ status: "disputed" });
    // L'équipe refusée lit son motif ; l'administration aussi.
    expect((await refused.captain.db.rpc("public_registrations").eq("team_id", refused.teamId).single()).data)
      .toMatchObject({ status: "rejected", note: "Motif interne confidentiel" });
    expect((await admin.db.from("tournament_registrations").select("note").eq("id", reg).single()).data).toMatchObject({ note: "Motif interne confidentiel" });

    // Données personnelles : ni nom réel, ni e-mail, ni SteamID pour un visiteur.
    expect((await visitor.from("profile_private").select("*")).data).toEqual([]);
    const { data: prof } = await visitor.from("profiles").select("*").eq("id", teams[0].captain.id).single();
    expect(Object.keys(prof!)).not.toEqual(expect.arrayContaining(["first_name"]));
    expect(JSON.stringify(prof)).not.toMatch(/@example\.test|Nom[0-9a-f]{8}|7656119/);

    // Après décision de l'administration, le résultat validé devient public.
    await ok(admin.db, "admin_set_result", { p_match: m3.id, p_maps: bo1(2, 13), p_note: "Capture vérifiée" });
    expect((await visitor.rpc("public_matches").eq("id", m3.id).single()).data).toMatchObject({ status: "completed", rounds_a: 2, rounds_b: 13 });
  });
});
