import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bo1, closeSql, drawAndLaunch, ko, makeAgency, makeOpenTournament, makeUser, matchesOf, ok, registerTeams, sql, type User } from "./helpers";

// Arbre des playoffs créé au tirage (cases « 1er Poule A »…), rempli quand chaque poule est terminée.
let admin: User;
let agency: string;

beforeAll(async () => {
  admin = await makeUser({ admin: true });
  agency = await makeAgency(admin);
});
afterAll(closeSql);

type Slot = { position: number; is_third_place: boolean; number: number; src_a: Record<string, unknown> | null;
  src_b: Record<string, unknown> | null; team_a_id: string | null; team_b_id: string | null; match_id: string };
const slots = (t: string) => sql<Slot>(
  `select b.position, b.is_third_place, r.number, b.src_a, b.src_b, m.team_a_id, m.team_b_id, m.id as match_id
   from public.bracket_slots b join public.matches m on m.id = b.match_id join public.tournament_rounds r on r.id = b.round_id
   where b.tournament_id = $1 order by r.number, b.is_third_place, b.position`, [t]);
const groupsOf = async (t: string) =>
  (await sql<{ id: string }>("select id from public.groups where tournament_id = $1 order by position", [t])).map((g) => g.id);
const phaseOf = async (t: string) => (await sql<{ phase: string }>("select phase from public.tournaments where id = $1", [t]))[0].phase;

/** Résultat saisi par l'administration : `winner` gagne w à l. */
async function win(t: string, x: string, y: string, winner: string, w = 13, l = 5, note = "Saisie") {
  const m = (await matchesOf(t, "groups")).find((g) => [g.team_a_id, g.team_b_id].sort().join() === [x, y].sort().join())!;
  await ok(admin.db, "admin_set_result", { p_match: m.id, p_maps: m.team_a_id === winner ? bo1(w, l) : bo1(l, w), p_note: note });
}

describe("arbre automatique", () => {
  it("poule unique : finale 1er–2e, remplie à la fin de la poule, recalée tant qu'elle n'a pas commencé, sinon alerte", async () => {
    const t = await makeOpenTournament(admin);
    const [A, B, C] = (await registerTeams(admin, t, agency, 3)).map((x) => x.teamId);
    await drawAndLaunch(admin, t, [[A, B, C]]);
    const [g] = await groupsOf(t);
    let [final] = await slots(t);
    expect(final).toMatchObject({ src_a: { group: g, rank: 1 }, src_b: { group: g, rank: 2 }, team_a_id: null, team_b_id: null });
    expect(await ko(admin.db, "admin_create_bracket", { p_tournament: t, p_seeds: [A, B] })).toMatch(/existe déjà/);

    await win(t, A, B, A);
    await win(t, A, C, A);
    expect((await slots(t))[0]).toMatchObject({ team_a_id: null, team_b_id: null }); // poule pas finie : TBD
    expect(await phaseOf(t)).toBe("groups");
    await win(t, B, C, B);
    [final] = await slots(t);
    expect([final.team_a_id, final.team_b_id]).toEqual([A, B]);
    expect(await phaseOf(t)).toBe("playoffs");

    // Correction : B bat A → B 1er, A 2e ; la finale n'a pas commencé, elle se recale (échange des côtés).
    await win(t, A, B, B, 13, 11, "Correction");
    [final] = await slots(t);
    expect([final.team_a_id, final.team_b_id]).toEqual([B, A]);

    // Finale commencée (créneau fixé) : plus de recalage, l'administration est prévenue une fois.
    await sql("update public.matches set status = 'scheduled', scheduled_at = now() + interval '1 day' where id = $1", [final.match_id]);
    await win(t, A, B, A, 13, 9, "Nouvelle correction");
    await win(t, A, C, A, 13, 4, "Encore");
    [final] = await slots(t);
    expect([final.team_a_id, final.team_b_id]).toEqual([B, A]);
    const alerts = await sql("select 1 from public.notifications where user_id = $1 and kind = 'bracket' and match_id = $2", [admin.id, final.match_id]);
    expect(alerts).toHaveLength(1);
  });

  it("deux poules : 1A–2B et 1B–2A ; chaque poule remplit ses cases ; réinitialisé puis recréé par l'administration", async () => {
    const t = await makeOpenTournament(admin);
    const [A1, A2, A3, B1, B2, B3] = (await registerTeams(admin, t, agency, 6)).map((x) => x.teamId);
    await drawAndLaunch(admin, t, [[A1, A2, A3], [B1, B2, B3]]);
    const [gA, gB] = await groupsOf(t);
    let s = await slots(t);
    expect(s.map((x) => [x.number, x.is_third_place])).toEqual([[1, false], [1, false], [2, false], [2, true]]);
    expect(s[0]).toMatchObject({ src_a: { group: gA, rank: 1 }, src_b: { group: gB, rank: 2 } });
    expect(s[1]).toMatchObject({ src_a: { group: gB, rank: 1 }, src_b: { group: gA, rank: 2 } });

    await win(t, A1, A2, A1); await win(t, A1, A3, A1); await win(t, A2, A3, A2);
    s = await slots(t);
    expect([s[0].team_a_id, s[0].team_b_id, s[1].team_a_id, s[1].team_b_id]).toEqual([A1, null, null, A2]);
    expect(await phaseOf(t)).toBe("groups");
    await win(t, B1, B2, B1); await win(t, B1, B3, B1); await win(t, B2, B3, B2);
    s = await slots(t);
    expect([s[0].team_a_id, s[0].team_b_id, s[1].team_a_id, s[1].team_b_id]).toEqual([A1, B2, B1, A2]);
    expect(await phaseOf(t)).toBe("playoffs");

    await ok(admin.db, "admin_reset_bracket", { p_tournament: t });
    expect(await slots(t)).toHaveLength(0);
    await ok(admin.db, "admin_auto_bracket", { p_tournament: t });
    s = await slots(t);
    expect([s[0].team_a_id, s[0].team_b_id, s[1].team_a_id, s[1].team_b_id]).toEqual([A1, B2, B1, A2]);
    expect(await ko(admin.db, "admin_auto_bracket", { p_tournament: t })).toMatch(/existe déjà/);
  });

  it("trois poules inégales : quarts avec les 2 meilleurs 3es à la moyenne par match, jamais contre leur poule", async () => {
    const t = await makeOpenTournament(admin);
    const [a1, a2, a3, a4, b1, b2, b3, c1, c2, c3] = (await registerTeams(admin, t, agency, 10)).map((x) => x.teamId);
    await drawAndLaunch(admin, t, [[a1, a2, a3, a4], [b1, b2, b3], [c1, c2, c3]]);
    // Poule A (4) : a3 3e avec 3 pts en 3 matchs (moyenne 1), mais +9 de différence.
    await win(t, a1, a2, a1); await win(t, a1, a3, a1, 13, 11); await win(t, a1, a4, a1);
    await win(t, a2, a3, a2, 13, 11); await win(t, a2, a4, a2); await win(t, a3, a4, a3, 13, 0);
    // Poules B et C (3) : cycles, 3 pts en 2 matchs (moyenne 1,5). 3es : b2 (−11) et c2 (−6).
    await win(t, b1, b2, b1, 13, 0); await win(t, b2, b3, b2, 13, 11); await win(t, b3, b1, b3, 13, 11);
    expect(await phaseOf(t)).toBe("groups");
    await win(t, c1, c2, c1, 13, 5); await win(t, c2, c3, c2, 13, 11); await win(t, c3, c1, c3, 13, 11);
    expect(await phaseOf(t)).toBe("playoffs");

    const q = (await slots(t)).filter((x) => x.number === 1).map((x) => [x.team_a_id, x.team_b_id]);
    // c2 (meilleur 3e) devait affronter 1A et b2 1B (sa poule) : échangés. a3 n'est pas repêché malgré sa différence.
    expect(q).toEqual([[a1, b2], [b3, c3], [b1, c2], [c1, a2]]);
    expect(q.flat()).not.toContain(a3);
  });

  it("cinq poules : huitièmes avec 1ers, 2es et meilleurs 3es ; la case sans 3e donne une exemption au 1er tête de série", async () => {
    const t = await makeOpenTournament(admin);
    const ids = (await registerTeams(admin, t, agency, 15)).map((x) => x.teamId);
    const groups = [0, 1, 2, 3, 4].map((g) => ids.slice(g * 3, g * 3 + 3));
    await drawAndLaunch(admin, t, groups);
    const rounds = await sql<{ name: string }>("select name from public.tournament_rounds where tournament_id = $1 and phase = 'playoffs' order by number", [t]);
    expect(rounds.map((r) => r.name)).toEqual(["Huitièmes de finale", "Quarts de finale", "Demi-finales", "Finale"]);
    for (const [x, y, z] of groups) { await win(t, x, y, x); await win(t, x, z, x); await win(t, y, z, y); } // x 1er, y 2e, z 3e
    expect(await phaseOf(t)).toBe("playoffs");
    const r1 = (await slots(t)).filter((s) => s.number === 1);
    const ms = await matchesOf(t, "playoffs");
    const bye = ms.filter((m) => m.is_bye);
    expect(bye).toHaveLength(1);
    expect(bye[0].winner_id).toBe(groups[0][0]); // 1er Poule A, tête de série n° 1
    const placed = r1.flatMap((s) => [s.team_a_id, s.team_b_id]).filter(Boolean);
    expect(new Set(placed)).toEqual(new Set(ids)); // les 15 équipes : 5 1ers, 5 2es, 5 3es
    for (const s of r1) { // jamais deux équipes d'une même poule au premier tour
      const g = (id: string | null) => groups.findIndex((x) => x.includes(id!));
      if (s.team_a_id && s.team_b_id) expect(g(s.team_a_id)).not.toBe(g(s.team_b_id));
    }
  });
});
