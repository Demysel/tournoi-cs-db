// Addendum 2, §7 : mode maintenance, suspension d'une phase, suppression d'une édition de test.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  anon, bo1, closeSql, drawAndLaunch, ko, makeAgency, makeOpenTournament, makeTeam, makeUser, matchesOf, ok,
  publishedRules, registerTeams, sql, uid, type User,
} from "./helpers";

let admin: User;
let agency: string;

beforeAll(async () => {
  admin = await makeUser({ admin: true });
  agency = await makeAgency(admin);
});
afterAll(async () => {
  await sql("update private.app_config set maintenance = false, maintenance_message = null where id");
  await closeSql();
});

const count = async (q: string, p: unknown[] = []) => (await sql<{ n: number }>(`select count(*)::int as n from ${q}`, p))[0].n;
const png = () => new Blob([Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])], { type: "image/png" });

describe("mode maintenance", () => {
  it("bloque inscriptions, résultats et création de matchs pour tous, sans rien supprimer ; journalisé", async () => {
    const t1 = await makeOpenTournament(admin);
    const teams1 = await registerTeams(admin, t1, agency, 2);
    await drawAndLaunch(admin, t1);
    const [m] = await matchesOf(t1, "groups");
    const capA = teams1.find((x) => x.teamId === m.team_a_id)!.captain;

    const t2 = await makeOpenTournament(admin);
    await registerTeams(admin, t2, agency, 2);
    await ok(admin.db, "admin_close_registrations", { p_tournament: t2 });
    await ok(admin.db, "admin_run_draw", { p_tournament: t2 });

    const t3 = await makeOpenTournament(admin);
    const team3 = await makeTeam(agency, 0, t3);
    const rules3 = await publishedRules(admin.db, t3);
    const newCaptain = await makeUser({ agencyId: agency });

    const player = await makeUser();
    expect(await ko(player.db, "admin_set_maintenance", { p_on: true })).toMatch(/administration/);

    const before = [await count("public.teams"), await count("public.matches"), await count("public.tournament_registrations")];
    await ok(admin.db, "admin_set_maintenance", { p_on: true, p_message: "Mise à jour du site jusqu'à 14 h." });
    try {
      expect((await anon().rpc("site_notice")).data).toEqual({ maintenance: true, message: "Mise à jour du site jusqu'à 14 h." });
      expect(await ko(team3.captain.db, "register_team", { p_tournament: t3, p_team: team3.teamId, p_rules_id: rules3 }))
        .toMatch(/maintenance.*14 h/);
      expect(await ko(newCaptain.db, "create_team", { p_name: `Team ${uid()}`, p_tag: null, p_agency_id: agency, p_tournament: t3 }))
        .toMatch(/maintenance/);
      expect(await ko(capA.db, "declare_result", { p_match: m.id, p_maps: bo1(13, 5) })).toMatch(/maintenance/);
      expect(await ko(admin.db, "admin_forfeit", { p_match: m.id, p_forfeiting_team: m.team_b_id, p_note: "Équipe absente." }))
        .toMatch(/maintenance/);
      expect(await ko(admin.db, "admin_validate_draw", { p_tournament: t2 })).toMatch(/maintenance/);
      expect([await count("public.teams"), await count("public.matches"), await count("public.tournament_registrations")]).toEqual(before);
    } finally {
      await ok(admin.db, "admin_set_maintenance", { p_on: false });
    }

    expect((await anon().rpc("site_notice")).data).toEqual({ maintenance: false, message: null });
    await ok(team3.captain.db, "register_team", { p_tournament: t3, p_team: team3.teamId, p_rules_id: rules3 });
    await ok(capA.db, "declare_result", { p_match: m.id, p_maps: bo1(13, 5) });
    await ok(admin.db, "admin_validate_draw", { p_tournament: t2 });
    const log = await sql<{ action: string }>(
      "select action from public.audit_logs where actor_id = $1 and action like 'site.maintenance%' order by created_at", [admin.id]);
    expect(log.map((x) => x.action)).toEqual(["site.maintenance_on", "site.maintenance_off"]);
  }, 120_000);
});

describe("suspension d'une phase", () => {
  it("gèle créneaux et résultats des joueurs, pas de l'administration ; équipes prévenues ; journalisé", async () => {
    const t = await makeOpenTournament(admin);
    const teams = await registerTeams(admin, t, agency, 3);
    await drawAndLaunch(admin, t);
    const [m1, m2] = await matchesOf(t, "groups");
    const captains = new Map(teams.map((x) => [x.teamId, x.captain]));
    const cap1 = captains.get(m1.team_a_id)!;
    const args = { p_tournament: t, p_phase: "groups" };

    expect(await ko((await makeUser()).db, "admin_suspend_phase", { ...args, p_suspend: true, p_reason: "Serveurs indisponibles" }))
      .toMatch(/administration/);
    expect(await ko(admin.db, "admin_suspend_phase", { ...args, p_suspend: true })).toMatch(/raison/);
    await ok(admin.db, "admin_suspend_phase", { ...args, p_suspend: true, p_reason: "Serveurs indisponibles" });
    expect(await ko(admin.db, "admin_suspend_phase", { ...args, p_suspend: true, p_reason: "Encore" })).toMatch(/déjà suspendue/);

    const slot = new Date(Date.now() + 3 * 86400_000).toISOString().slice(0, 10) + "T20:30";
    expect(await ko(cap1.db, "propose_slot", { p_match: m1.id, p_slot_local: slot })).toMatch(/suspendue/);
    expect(await ko(cap1.db, "declare_result", { p_match: m1.id, p_maps: bo1(13, 5) })).toMatch(/suspendue/);
    await ok(admin.db, "admin_set_result", { p_match: m2.id, p_maps: bo1(13, 7), p_note: "Décision de l'organisation pendant la suspension." });
    const members = await count("public.team_members where tournament_id = $1", [t]);
    expect(await count("public.notifications n join public.team_members tm on tm.profile_id = n.user_id and tm.tournament_id = $1 where n.kind = 'phase' and n.title like 'Suspension%'", [t]))
      .toBe(members);

    await ok(admin.db, "admin_suspend_phase", { ...args, p_suspend: false });
    await ok(cap1.db, "declare_result", { p_match: m1.id, p_maps: bo1(13, 5) });
    const log = await sql<{ action: string; details: { reason: string | null } }>(
      "select action, details from public.audit_logs where tournament_id = $1 and action like 'phase.%' order by created_at", [t]);
    expect(log.map((x) => x.action)).toEqual(["phase.suspend", "phase.resume"]);
    expect(log[0].details.reason).toBe("Serveurs indisponibles");
  }, 120_000);
});

describe("suppression d'une édition de test", () => {
  it("super-administrateur seulement, nom tapé ; tout part, fichiers compris ; les autres éditions restent", async () => {
    const superadmin = await makeUser({ superadmin: true });
    const keep = await makeOpenTournament(admin);
    const kept = await makeTeam(agency, 0, keep);

    const t = await makeOpenTournament(admin);
    const teams = await registerTeams(admin, t, agency, 2);
    await drawAndLaunch(admin, t);
    const [m] = await matchesOf(t, "groups");
    const capA = teams.find((x) => x.teamId === m.team_a_id)!.captain;
    expect((await capA.db.storage.from("match-evidence").upload(`${m.id}/capture.png`, png(), { contentType: "image/png" })).error).toBeNull();
    expect((await teams[1].captain.db.storage.from("team-logos").upload(`${teams[0].teamId}/intrus.png`, png(), { contentType: "image/png" })).error).not.toBeNull();
    expect((await teams[0].captain.db.storage.from("team-logos").upload(`${teams[0].teamId}/logo.png`, png(), { contentType: "image/png" })).error).toBeNull();
    // Une capture d'un match encore existant n'est pas effaçable.
    expect((await superadmin.db.storage.from("match-evidence").remove([`${m.id}/capture.png`])).data).toEqual([]);
    const [{ name }] = await sql<{ name: string }>("select name from public.tournaments where id = $1", [t]);

    expect(await ko(admin.db, "admin_delete_tournament", { p_tournament: t, p_confirm: name })).toMatch(/super-administrateur/);
    expect(await ko(superadmin.db, "admin_delete_tournament", { p_tournament: t, p_confirm: "oui" })).toMatch(/Confirmation incorrecte/);
    const files = await ok<{ evidence: string[]; logos: string[] }>(superadmin.db, "admin_delete_tournament", { p_tournament: t, p_confirm: ` ${name} ` });
    expect(files).toEqual({ evidence: [`${m.id}/capture.png`], logos: [`${teams[0].teamId}/logo.png`] });
    expect((await superadmin.db.storage.from("match-evidence").remove(files.evidence)).data).toHaveLength(1);
    expect((await superadmin.db.storage.from("team-logos").remove(files.logos)).data).toHaveLength(1);

    expect(await count("public.tournaments where id = $1", [t])).toBe(0);
    expect(await count("public.teams where tournament_id = $1", [t])).toBe(0);
    expect(await count("public.matches where tournament_id = $1", [t])).toBe(0);
    expect(await count("storage.objects where name = any ($1)", [[...files.evidence, ...files.logos]])).toBe(0);
    expect(await count("public.teams where id = $1", [kept.teamId])).toBe(1);
    const [entry] = await sql<{ details: { name: string; teams: number } }>(
      "select details from public.audit_logs where action = 'tournament.delete' and entity_id = $1", [t]);
    expect(entry.details).toMatchObject({ name, teams: 2 });

    // Une édition archivée se supprime aussi.
    await sql("update public.tournaments set archived_at = now() where id = $1", [keep]);
    const [{ name: keepName }] = await sql<{ name: string }>("select name from public.tournaments where id = $1", [keep]);
    await ok(superadmin.db, "admin_delete_tournament", { p_tournament: keep, p_confirm: keepName });
    expect(await count("public.teams where id = $1", [kept.teamId])).toBe(0);
  }, 120_000);
});
