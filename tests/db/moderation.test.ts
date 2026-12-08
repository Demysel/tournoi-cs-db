// Audit « modération » : un administrateur qui joue un match agit comme joueur dans ce match, pas comme arbitre ;
// anti-inondation du salon du match ; pseudonymes uniques ; preuve rattachée au bon match. Comptes fictifs.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeSql, drawAndLaunch, ko, makeAgency, makeOpenTournament, makeUser, matchesOf, ok, registerTeams, sql, type User } from "./helpers";

let admin: User;
let agency: string;
beforeAll(async () => {
  admin = await makeUser({ admin: true });
  agency = await makeAgency(admin);
});
afterAll(closeSql);

const future = (days: number) => `${new Date(Date.now() + days * 86400_000).toISOString().slice(0, 10)}T20:30`;

async function match() {
  const t = await makeOpenTournament(admin);
  const teams = await registerTeams(admin, t, agency, 2);
  await drawAndLaunch(admin, t, [teams.map((x) => x.teamId)]);
  const [m] = await matchesOf(t, "groups");
  const byId = new Map(teams.map((x) => [x.teamId, x]));
  return { t, m, A: byId.get(m.team_a_id)!, B: byId.get(m.team_b_id)! };
}

describe("modération", () => {
  it("créneau : un capitaine administrateur n'accepte jamais sa propre proposition ; l'adversaire ou un admin neutre, oui", async () => {
    const { m, A, B } = await match();
    await sql("update public.profiles set role = 'admin' where id = $1", [A.captain.id]);
    const p1 = await ok<string>(A.captain.db, "propose_slot", { p_match: m.id, p_slot_local: future(3) });
    expect(await ko(A.captain.db, "respond_proposal", { p_proposal: p1, p_accept: true })).toMatch(/capitaine adverse/);
    // Un joueur (non capitaine) administrateur de l'équipe qui propose : refusé aussi.
    await sql("update public.profiles set role = 'admin' where id = $1", [A.players[0].id]);
    expect(await ko(A.players[0].db, "respond_proposal", { p_proposal: p1, p_accept: true })).toMatch(/capitaine adverse/);
    await ok(B.captain.db, "respond_proposal", { p_proposal: p1, p_accept: false });
    const p2 = await ok<string>(A.captain.db, "propose_slot", { p_match: m.id, p_slot_local: future(4) });
    await ok(admin.db, "respond_proposal", { p_proposal: p2, p_accept: true }); // administrateur qui ne joue pas ce match
    expect((await sql<{ status: string }>("select status from public.matches where id = $1", [m.id]))[0].status).toBe("scheduled");
  });

  it("effectif figé : un administrateur ne change pas les titulaires de sa propre équipe ; un admin neutre, oui", async () => {
    const { A } = await match();
    await sql("update public.profiles set role = 'admin' where id = $1", [A.captain.id]);
    expect(await ko(A.captain.db, "set_member_role", { p_team: A.teamId, p_profile: A.players[0].id, p_role: "substitute" })).toMatch(/figée/);
    await ok(admin.db, "set_member_role", { p_team: A.teamId, p_profile: A.players[0].id, p_role: "substitute" });
  });

  it("salon du match : 5 messages par minute au plus ; preuve rattachée au bon match", async () => {
    const { m, A } = await match();
    for (let i = 0; i < 5; i++) await ok(A.players[1].db, "post_match_message", { p_match: m.id, p_body: `Message ${i}` });
    expect(await ko(A.players[1].db, "post_match_message", { p_match: m.id, p_body: "encore" })).toMatch(/patientez une minute/);
    await ok(A.players[2].db, "post_match_message", { p_match: m.id, p_body: "un autre joueur peut écrire" });

    const other = await match();
    await ok(other.A.captain.db, "declare_result", { p_match: other.m.id, p_maps: [{ map: "Mirage", a: 13, b: 5 }] });
    const [{ id: r }] = await sql<{ id: string }>("select id from public.match_results where match_id = $1", [other.m.id]);
    expect(await ko(A.captain.db, "add_match_evidence", { p_match: m.id, p_path: `${m.id}/capture.png`, p_result: r })).toMatch(/ne concerne pas ce match/);
  });

  it("pseudonymes uniques, sans tenir compte des majuscules ; à l'inscription, un suffixe évite le doublon", async () => {
    const a = await makeUser();
    const b = await makeUser();
    const [{ first_name, last_name }] = await sql<{ first_name: string; last_name: string }>("select first_name, last_name from public.profile_private where id = $1", [b.id]);
    expect(await ko(b.db, "update_my_profile", { p_steam_name: a.steam.toUpperCase(), p_agency_id: null, p_first_name: first_name, p_last_name: last_name }))
      .toMatch(/déjà utilisé/);
    const c = await makeUser({ steam: a.steam });
    const [{ steam_name }] = await sql<{ steam_name: string }>("select steam_name from public.profiles where id = $1", [c.id]);
    expect(steam_name).toMatch(new RegExp(`^${a.steam}-[0-9a-f]{4}$`));
  });
});
