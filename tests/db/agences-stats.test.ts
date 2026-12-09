// Addendum 2, §1 et §6 : référentiel des agences (création, modification, désactivation, rattachement,
// équipes mono- et multi-agences, droits) et exactitude des statistiques (données validées seulement).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  anon, bo1, closeSql, drawAndLaunch, ko, makeAgency, makeOpenTournament, makeTeam, makeUser, maps, matchesOf, ok,
  publishedRules, registerTeams, sql, uid, type User,
} from "./helpers";

let admin: User;
beforeAll(async () => { admin = await makeUser({ admin: true }); });
afterAll(closeSql);

type Stat = {
  tournament_id: string; team_id: string; played: number; wins: number; losses: number; draws: number; tiebreaks: number;
  rounds_won: number; rounds_lost: number; forfeit_wins: number; forfeit_losses: number; finalist: boolean; champion: boolean;
};

/** Paramètres d'admin_update_player qui gardent l'identité et le Steam du joueur. */
const ident = async (id: string, steam: string) => {
  const [pp] = await sql<{ steam_id64: string; steam_profile_url: string }>("select * from public.profile_private where id = $1", [id]);
  return { p_profile: id, p_steam_name: steam, p_first_name: "Prénom", p_last_name: "Nom", p_steam_id64: pp.steam_id64, p_steam_profile_url: pp.steam_profile_url };
};

describe("agences", () => {
  it("création, modification, désactivation, réactivation ; droits ; journal", async () => {
    const player = await makeUser();
    expect(await ko(player.db, "admin_upsert_agency", { p_id: null, p_name: `X ${uid()}` })).toMatch(/administrat/i);
    const name = `Agence ${uid()}`;
    const id = await ok<string>(admin.db, "admin_upsert_agency", { p_id: null, p_name: name, p_city: "Lyon", p_info: "Site Part-Dieu" });
    await ok(admin.db, "admin_upsert_agency", { p_id: id, p_name: name, p_city: "Lyon", p_info: "" });
    expect(await ko(admin.db, "admin_upsert_agency", { p_id: id, p_name: name, p_info: "x".repeat(501) })).toMatch(/500 caractères/);
    const [a] = await sql<{ city: string; info: string | null; is_active: boolean }>("select * from public.agencies where id = $1", [id]);
    expect(a).toMatchObject({ city: "Lyon", info: null, is_active: true });

    expect(await ko(player.db, "admin_set_agency_active", { p_id: id, p_active: false })).toMatch(/administrat/i);
    await ok(admin.db, "admin_set_agency_active", { p_id: id, p_active: false });
    expect(await ko(admin.db, "admin_set_agency_active", { p_id: id, p_active: false })).toMatch(/déjà désactivée/);
    // Lisible par tous, marquée inactive
    const { data } = await anon().from("agencies").select("is_active").eq("id", id).single();
    expect(data!.is_active).toBe(false);
    await ok(admin.db, "admin_set_agency_active", { p_id: id, p_active: true });
    const logs = await sql<{ action: string }>("select action from public.audit_logs where entity_id = $1 order by created_at", [id]);
    expect(logs.map((l) => l.action)).toEqual(["agency.create", "agency.update", "agency.deactivate", "agency.activate"]);
  });

  it("agence désactivée : plus choisissable, rattachements existants conservés", async () => {
    const id = await makeAgency(admin);
    const other = await makeAgency(admin);
    const t = await makeOpenTournament(admin);
    const p = await makeUser({ agencyId: id });
    const team = await makeTeam(id, 0, t);
    await ok(admin.db, "admin_set_agency_active", { p_id: id, p_active: false });

    // Inscription sur le site, profil, équipe, administration : refusés
    await expect(makeUser({ agencyId: id })).rejects.toThrow();
    const free = await makeUser({ agencyId: other });
    expect(await ko(free.db, "update_my_profile", { p_steam_name: "Libre", p_agency_id: id, p_first_name: "A", p_last_name: "B" }))
      .toMatch(/désactivée/);
    expect(await ko(free.db, "create_team", { p_name: `T ${uid()}`, p_tag: null, p_agency_id: id, p_tournament: t })).toMatch(/désactivée/);
    expect(await ko(admin.db, "admin_update_player", { ...await ident(free.id, free.steam), p_agency_id: id }))
      .toMatch(/désactivée/);

    // Le joueur et l'équipe déjà rattachés gardent l'agence et peuvent modifier le reste
    await ok(p.db, "update_my_profile", { p_steam_name: `Garde-${uid()}`, p_agency_id: id, p_first_name: "A", p_last_name: "B" });
    await ok(team.captain.db, "update_team", { p_team: team.teamId, p_name: `Renommée ${uid()}`, p_tag: null, p_agency_id: id });
    const [pp] = await sql<{ agency_id: string }>("select agency_id from public.profiles where id = $1", [p.id]);
    expect(pp.agency_id).toBe(id);
    // Changement de rattachement par l'administration vers une agence active
    await ok(admin.db, "admin_update_player", { ...await ident(p.id, "Garde"), p_agency_id: other });
    expect(await ko(admin.db, "admin_delete_agency", { p_id: id })).toMatch(/utilisée/);
  });

  it("équipe mono-agence refusée si un joueur vient d'une autre agence ; multi-agences acceptée", async () => {
    const a1 = await makeAgency(admin);
    const a2 = await makeAgency(admin);
    const mixed = async (t: string) => {
      const team = await makeTeam(a1, 0, t);
      await ok(admin.db, "admin_update_player", { ...await ident(team.players[0].id, team.players[0].steam), p_agency_id: a2 });
      return team;
    };
    const mono = await makeOpenTournament(admin, { require_same_agency: true });
    const t1 = await mixed(mono);
    expect(await ko(t1.captain.db, "register_team", { p_tournament: mono, p_team: t1.teamId, p_rules_id: await publishedRules(admin.db, mono) }))
      .toMatch(/même agence|agence de l'équipe/);
    const same = await makeTeam(a1, 0, mono);
    await ok(same.captain.db, "register_team", { p_tournament: mono, p_team: same.teamId, p_rules_id: await publishedRules(admin.db, mono) });

    const multi = await makeOpenTournament(admin, { require_same_agency: false });
    const t2 = await mixed(multi);
    await ok(t2.captain.db, "register_team", { p_tournament: multi, p_team: t2.teamId, p_rules_id: await publishedRules(admin.db, multi) });
  });
});

describe("statistiques", () => {
  it("comptent les seules données validées : nuls, départages, rounds, forfaits à part, finale et titre", async () => {
    const agency = await makeAgency(admin);
    const t = await makeOpenTournament(admin);
    const teams = await registerTeams(admin, t, agency, 3);
    const [A, B, C] = teams.map((x) => x.teamId);
    await drawAndLaunch(admin, t, [[A, B, C]]);
    const cap = new Map(teams.map((x) => [x.teamId, x.captain]));
    const ms = await matchesOf(t, "groups");
    const pair = (x: string, y: string) => ms.find((m) => [m.team_a_id, m.team_b_id].sort().join() === [x, y].sort().join())!;
    /** Déclaré par le capitaine de team_a, confirmé (ou contesté) par celui de team_b. */
    const play = async (m: (typeof ms)[number], s: unknown, confirm = true) => {
      const res = await ok<string>(cap.get(m.team_a_id)!.db, "declare_result", { p_match: m.id, p_maps: s });
      await ok(cap.get(m.team_b_id)!.db, "respond_result", confirm
        ? { p_result: res, p_confirm: true } : { p_result: res, p_confirm: false, p_comment: "Score contesté" });
    };
    const side = (m: (typeof ms)[number], team: string, a: number, b: number) => (m.team_a_id === team ? bo1(a, b) : bo1(b, a));

    // A–B : nul 13-13 confirmé, puis départage gagné par A 13-7
    const ab = pair(A, B);
    await play(ab, side(ab, A, 13, 13));
    await play(ab, side(ab, A, 13, 7));
    // B–C : B déclaré forfait
    const bc = pair(B, C);
    await ok(admin.db, "admin_forfeit", { p_match: bc.id, p_forfeiting_team: B, p_note: "Absence" });
    // A–C : résultat contesté, donc non compté
    const ac = pair(A, C);
    await play(ac, side(ac, A, 13, 9), false);

    // Finale A–C, gagnée par C (BO3 par défaut en phase finale) : C championne, A finaliste
    await ok(admin.db, "admin_reset_bracket", { p_tournament: t }); // arbre automatique remplacé par une finale à la main
    await ok(admin.db, "admin_create_bracket", { p_tournament: t, p_seeds: [A, C], p_force: true });
    const [final] = (await matchesOf(t, "playoffs")).filter((m) => !m.is_bye);
    const cWins = final.team_a_id === C ? maps([13, 5], [13, 6]) : maps([5, 13], [6, 13]);
    await play(final, cWins);

    const { data, error } = await anon().rpc("team_stats"); // lisible sans connexion
    expect(error).toBeNull();
    const of = (team: string) => (data as Stat[]).find((s) => s.tournament_id === t && s.team_id === team)!;
    expect(of(A)).toMatchObject({
      played: 2, wins: 1, losses: 1, draws: 1, tiebreaks: 1, rounds_won: 13 + 13 + 5 + 6, rounds_lost: 13 + 7 + 26,
      forfeit_wins: 0, forfeit_losses: 0, finalist: true, champion: false,
    });
    expect(of(B)).toMatchObject({
      played: 1, wins: 0, losses: 1, draws: 1, tiebreaks: 1, rounds_won: 20, rounds_lost: 26,
      forfeit_wins: 0, forfeit_losses: 1, finalist: false, champion: false,
    });
    expect(of(C)).toMatchObject({
      played: 1, wins: 1, losses: 0, draws: 0, tiebreaks: 0, rounds_won: 26, rounds_lost: 11,
      forfeit_wins: 1, forfeit_losses: 0, finalist: true, champion: true,
    });

    // L'administration tranche le litige A–C : la rencontre entre alors dans les statistiques
    await ok(admin.db, "admin_set_result", { p_match: ac.id, p_maps: side(ac, A, 13, 9), p_note: "Capture vérifiée" });
    const { data: after } = await anon().rpc("team_stats");
    const a2 = (after as Stat[]).find((s) => s.tournament_id === t && s.team_id === A)!;
    expect(a2).toMatchObject({ played: 3, wins: 2, rounds_won: 37 + 13, rounds_lost: 46 + 9 });

    // Les statistiques d'une édition restent après la création d'une nouvelle
    await makeOpenTournament(admin);
    const { data: kept } = await anon().rpc("team_stats");
    expect((kept as Stat[]).filter((s) => s.tournament_id === t)).toHaveLength(3);
  });
});
