// Addendum 2, §4 : discipline (décisions et effets, suspension bloquante, exclusion, recours, historique, droits).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  anon, bo1, closeSql, drawAndLaunch, ko, makeAgency, makeOpenTournament, makeTeam, makeUser, matchesOf, ok, registerTeams, sql, uid, type User,
} from "./helpers";

let admin: User;
let agency: string;

beforeAll(async () => {
  admin = await makeUser({ admin: true });
  agency = await makeAgency(admin);
});
afterAll(closeSql);

const future = (days: number, hour = 20) => {
  const d = new Date(Date.now() + days * 86400_000);
  return `${d.toISOString().slice(0, 10)}T${String(hour).padStart(2, "0")}:30`;
};
const decide = (args: Record<string, unknown>) =>
  ok<string>(admin.db, "admin_add_sanction", { p_team: null, p_profile: null, p_match: null, p_points: 0, p_ends_at: null, ...args });
const sanction = async (id: string) =>
  (await sql<{ status: string; points: number; ends_at: string | null }>("select * from public.sanctions where id = $1", [id]))[0];
const history = async (id: string) =>
  (await sql<{ kind: string }>("select kind from public.sanction_events where sanction_id = $1 order by id", [id])).map((e) => e.kind);
const notes = async (user: string, kind: string) =>
  (await sql<{ n: number }>("select count(*)::int as n from public.notifications where user_id = $1 and kind = $2", [user, kind]))[0].n;
const suspended = async (ids: string[]) => {
  const { data, error } = await anon().rpc("suspended_players", { p_ids: ids });
  if (error) throw error;
  return data as string[];
};

describe("décisions", () => {
  it("réservées à l'administration ; type, cible, durée et motif contrôlés ; notifiées, journalisées, historisées", async () => {
    const t = await makeOpenTournament(admin);
    const team = await makeTeam(agency, 0, t);
    const base = { p_tournament: t, p_reason: "Comportement antisportif" };

    expect(await ko(team.captain.db, "admin_add_sanction", { ...base, p_team: team.teamId, p_profile: null, p_match: null, p_kind: "warning", p_points: 0 }))
      .toMatch(/administration/);
    expect(await ko(admin.db, "admin_add_sanction", { ...base, p_team: team.teamId, p_profile: null, p_match: null, p_kind: "blame", p_points: 0 }))
      .toMatch(/type de décision/);
    expect(await ko(admin.db, "admin_add_sanction", { ...base, p_team: null, p_profile: team.players[0].id, p_match: null, p_kind: "points", p_points: 2 }))
      .toMatch(/vise une équipe/);
    expect(await ko(admin.db, "admin_add_sanction", { ...base, p_team: team.teamId, p_profile: null, p_match: null, p_kind: "points", p_points: 0 }))
      .toMatch(/1 à 99/);
    expect(await ko(admin.db, "admin_add_sanction", { ...base, p_team: team.teamId, p_profile: team.captain.id, p_match: null, p_kind: "suspension", p_points: 0 }))
      .toMatch(/joueur seul/);
    expect(await ko(admin.db, "admin_add_sanction", { ...base, p_team: team.teamId, p_profile: null, p_match: null, p_kind: "warning", p_points: 0, p_ends_at: future(3) }))
      .toMatch(/Seule une suspension/);
    expect(await ko(admin.db, "admin_add_sanction", { ...base, p_team: null, p_profile: team.captain.id, p_match: null, p_kind: "suspension", p_points: 0, p_ends_at: "2020-01-01T10:00" }))
      .toMatch(/futur/);
    expect(await ko(admin.db, "admin_add_sanction", { ...base, p_reason: "non", p_team: team.teamId, p_profile: null, p_match: null, p_kind: "warning", p_points: 0 }))
      .toMatch(/5 caractères/);

    const id = await decide({ ...base, p_team: team.teamId, p_kind: "warning" });
    expect(await sanction(id)).toMatchObject({ status: "active", points: 0, ends_at: null });
    expect(await history(id)).toEqual(["create"]);
    for (const u of [team.captain, ...team.players]) expect(await notes(u.id, "sanction")).toBe(1);
    expect(await sql("select 1 from public.audit_logs where action = 'sanction.create' and entity_id = $1 and team_id = $2", [id, team.teamId])).toHaveLength(1);
  });

  it("forfait, retrait de points et disqualification s'appliquent tout de suite ; annuler un retrait de points rend les points", async () => {
    const t = await makeOpenTournament(admin);
    const [x, y, z] = await registerTeams(admin, t, agency, 3);
    await drawAndLaunch(admin, t, [[x.teamId, y.teamId, z.teamId]]);
    const ms = await matchesOf(t, "groups");
    const base = { p_tournament: t, p_reason: "Absence non justifiée" };

    const m = ms.find((g) => g.team_a_id === x.teamId || g.team_b_id === x.teamId)!;
    expect(await ko(admin.db, "admin_add_sanction", { ...base, p_team: x.teamId, p_profile: null, p_match: null, p_kind: "forfeit", p_points: 0 }))
      .toMatch(/match perdu par forfait/);
    await decide({ ...base, p_team: x.teamId, p_match: m.id, p_kind: "forfeit" });
    const [after] = await sql<{ status: string; winner_id: string }>("select status, winner_id from public.matches where id = $1", [m.id]);
    expect(after.status).toBe("forfeit");
    expect(after.winner_id).not.toBe(x.teamId);

    const penalty = async (team: string) => (await sql<{ penalty: number }>("select penalty from public.standings where team_id = $1", [team]))[0].penalty;
    const pts = await decide({ ...base, p_team: y.teamId, p_kind: "points", p_points: 2 });
    expect(await penalty(y.teamId)).toBe(2);
    await ok(admin.db, "admin_update_sanction", { p_sanction: pts, p_status: "active", p_points: 3, p_ends_at: null, p_reason: "Récidive constatée" });
    expect(await penalty(y.teamId)).toBe(3);
    expect(await ko(admin.db, "admin_update_sanction", { p_sanction: pts, p_status: "lifted", p_points: 3, p_ends_at: null, p_reason: "Levée demandée" }))
      .toMatch(/se lèvent/);
    await ok(admin.db, "admin_update_sanction", { p_sanction: pts, p_status: "annulled", p_points: 3, p_ends_at: null, p_reason: "Erreur de saisie" });
    expect(await penalty(y.teamId)).toBe(0);
    expect(await history(pts)).toEqual(["create", "update", "update"]);

    // Disqualification : matchs restants perdus par forfait, résultats déjà acquis conservés
    const open = (await matchesOf(t, "groups"))
      .filter((g) => (z.teamId === g.team_a_id || z.teamId === g.team_b_id) && !["completed", "forfeit"].includes(g.status)).map((g) => g.id);
    expect(open.length).toBeGreaterThan(0);
    await decide({ ...base, p_team: z.teamId, p_kind: "disqualification" });
    const [reg] = await sql<{ status: string }>("select status from public.tournament_registrations where tournament_id = $1 and team_id = $2", [t, z.teamId]);
    expect(reg.status).toBe("withdrawn");
    for (const g of (await matchesOf(t, "groups")).filter((g) => open.includes(g.id))) {
      expect([g.status, g.winner_id === z.teamId]).toEqual(["forfeit", false]);
    }
    expect((await sql<{ status: string }>("select status from public.matches where id = $1", [m.id]))[0].status).toBe("forfeit");
    expect(await ko(admin.db, "admin_add_sanction", { ...base, p_team: z.teamId, p_profile: null, p_match: null, p_kind: "disqualification", p_points: 0 }))
      .toMatch(/pas inscrite/);
  });
});

describe("suspension (bloque le joueur)", () => {
  it("ni rejoindre ni changer d'équipe, ni agir comme capitaine ; transfert du capitanat possible ; fin, levée et badge public", async () => {
    const t = await makeOpenTournament(admin, { group_deadline: future(30) });
    const teams = await registerTeams(admin, t, agency, 2);
    await drawAndLaunch(admin, t);
    const [m] = await matchesOf(t, "groups");
    const teamA = teams.find((x) => x.teamId === m.team_a_id)!;
    const capA = teamA.captain;
    const t2 = await makeOpenTournament(admin);
    const other = await makeTeam(agency, 0, t2);
    const free = await makeUser({ agencyId: agency });

    const s1 = await decide({ p_tournament: t, p_profile: capA.id, p_kind: "suspension", p_reason: "Propos insultants", p_ends_at: future(10) });
    expect(await ko(capA.db, "propose_slot", { p_match: m.id, p_slot_local: future(2) })).toMatch(/Vous êtes suspendu jusqu'au .* capitaine/);
    expect(await ko(capA.db, "declare_result", { p_match: m.id, p_maps: bo1(13, 5) })).toMatch(/suspendu/);
    expect(await ko(capA.db, "invite_player", { p_team: teamA.teamId, p_profile: free.id })).toMatch(/suspendu/);
    expect(await ko(capA.db, "join_team_by_code", { p_code: other.code })).toMatch(/suspendu .* rejoindre/); // toutes éditions

    const s2 = await decide({ p_tournament: t, p_profile: free.id, p_kind: "suspension", p_reason: "Triche avérée" });
    expect(await ko(free.db, "join_team_by_code", { p_code: other.code })).toMatch(/Vous êtes suspendu jusqu'à nouvel ordre/);
    expect(await ko(admin.db, "admin_add_member", { p_team: other.teamId, p_profile: free.id })).toMatch(/Ce joueur est suspendu/);
    expect(await ko(free.db, "create_team", { p_name: `Team ${uid()}`, p_tournament: t2 })).toMatch(/suspendu/);

    // Le capitaine suspendu passe la main ; un joueur suspendu ne devient pas capitaine.
    const [p0, p1] = teamA.players;
    await decide({ p_tournament: t, p_profile: p1.id, p_kind: "suspension", p_reason: "Propos insultants" });
    expect(await ko(capA.db, "transfer_captaincy", { p_team: teamA.teamId, p_profile: p1.id })).toMatch(/ne peut pas devenir capitaine/);
    await ok(capA.db, "transfer_captaincy", { p_team: teamA.teamId, p_profile: p0.id });
    await ok(p0.db, "propose_slot", { p_match: m.id, p_slot_local: future(2) });

    expect((await suspended([capA.id, free.id, p0.id])).sort()).toEqual([capA.id, free.id].sort());
    await ok(admin.db, "admin_update_sanction", { p_sanction: s2, p_status: "lifted", p_points: null, p_ends_at: null, p_reason: "Erreur de personne" });
    await ok(free.db, "join_team_by_code", { p_code: other.code });
    await sql("update public.sanctions set ends_at = now() - interval '1 minute' where id = $1", [s1]);
    expect(await suspended([capA.id, free.id])).toEqual([]);
  });

  it("veto : un capitaine suspendu ne l'ouvre pas et n'y joue pas", async () => {
    const tag = uid();
    const pool = Array.from({ length: 7 }, (_, i) => `Disc${i + 1}-${tag}`);
    for (const name of pool) await ok(admin.db, "admin_save_map", { p_id: null, p_name: name, p_pm_available: true });
    const t = await makeOpenTournament(admin);
    const teams = await registerTeams(admin, t, agency, 2);
    await drawAndLaunch(admin, t);
    await ok(admin.db, "admin_update_veto_settings", { p_tournament: t, p: { veto_enabled: true, map_pool: pool } });
    const [m] = await matchesOf(t, "groups");
    const capA = teams.find((x) => x.teamId === m.team_a_id)!.captain;

    await decide({ p_tournament: t, p_profile: capA.id, p_kind: "suspension", p_reason: "Propos insultants", p_ends_at: future(5) });
    expect(await ko(capA.db, "start_veto", { p_match: m.id })).toMatch(/suspendu/);
    const veto = await ok<string>(admin.db, "start_veto", { p_match: m.id, p_starter: m.team_a_id, p_note: "Ouverture par l'organisation" });
    expect(await ko(capA.db, "veto_act", { p_veto: veto, p_step: 1, p_map: pool[0] })).toMatch(/suspendu/);
  });
});

describe("exclusion du tournoi", () => {
  it("retire le joueur de son équipe et lui ferme l'édition, pas les suivantes ; capitaine protégé ; levée", async () => {
    const t = await makeOpenTournament(admin);
    const team = await makeTeam(agency, 0, t);
    const team2 = await makeTeam(agency, 0, t);
    const p = team.players[0];
    const base = { p_tournament: t, p_kind: "exclusion", p_reason: "Triche avérée" };

    expect(await ko(admin.db, "admin_add_sanction", { ...base, p_team: null, p_profile: team.captain.id, p_match: null, p_points: 0 }))
      .toMatch(/capitaine/);
    const id = await decide({ ...base, p_profile: p.id });
    expect(await sql("select 1 from public.team_members where profile_id = $1 and tournament_id = $2", [p.id, t])).toHaveLength(0);
    expect(await notes(team.captain.id, "team_removed")).toBe(1);
    expect(await ko(p.db, "join_team_by_code", { p_code: team2.code })).toMatch(/exclu de cette édition/);

    const t2 = await makeOpenTournament(admin);
    const team3 = await makeTeam(agency, 0, t2);
    await ok(p.db, "join_team_by_code", { p_code: team3.code });

    await ok(admin.db, "admin_update_sanction", { p_sanction: id, p_status: "lifted", p_points: null, p_ends_at: null, p_reason: "Sanction purgée" });
    await ok(p.db, "join_team_by_code", { p_code: team2.code });
  });
});

describe("recours", () => {
  it("joueur visé ou capitaine, une fois, sous 7 jours ; réponse motivée ; historique ; lecture réservée", async () => {
    const t = await makeOpenTournament(admin);
    const team = await makeTeam(agency, 0, t);
    const [p, q] = team.players;
    const stranger = await makeUser();
    const body = "Les captures montrent que ce n'était pas nous.";

    const warn = await decide({ p_tournament: t, p_team: team.teamId, p_kind: "warning", p_reason: "Retard au match" });
    expect(await ko(p.db, "file_appeal", { p_sanction: warn, p_body: body })).toMatch(/capitaine de l'équipe visée/);
    expect(await ko(stranger.db, "file_appeal", { p_sanction: warn, p_body: body })).toMatch(/capitaine de l'équipe visée/);
    expect(await ko(team.captain.db, "file_appeal", { p_sanction: warn, p_body: "Non." })).toMatch(/10 caractères/);
    const appeal = await ok<string>(team.captain.db, "file_appeal", { p_sanction: warn, p_body: body });
    expect(await ko(team.captain.db, "file_appeal", { p_sanction: warn, p_body: body })).toMatch(/déjà été déposé/);
    expect(await notes(admin.id, "appeal")).toBeGreaterThan(0);

    expect(await ko(team.captain.db, "admin_answer_appeal", { p_appeal: appeal, p_outcome: "annulled", p_answer: "Je m'annule moi-même" })).toMatch(/administration/);
    expect(await ko(admin.db, "admin_answer_appeal", { p_appeal: appeal, p_outcome: "modified", p_answer: "Durée réduite de moitié" }))
      .toMatch(/Modifiez d'abord/);
    expect(await ko(admin.db, "admin_answer_appeal", { p_appeal: appeal, p_outcome: "upheld", p_answer: "Court" })).toMatch(/10 caractères/);
    await ok(admin.db, "admin_answer_appeal", { p_appeal: appeal, p_outcome: "upheld", p_answer: "Retard confirmé par l'arbitre du match." });
    expect(await ko(admin.db, "admin_answer_appeal", { p_appeal: appeal, p_outcome: "annulled", p_answer: "Changement d'avis tardif" })).toMatch(/déjà reçu/);
    expect(await history(warn)).toEqual(["create", "appeal", "answer"]);

    // Recours d'un joueur accepté : décision annulée, réponse notifiée
    const other = await decide({ p_tournament: t, p_profile: p.id, p_kind: "other", p_reason: "Propos déplacés" });
    const a2 = await ok<string>(p.db, "file_appeal", { p_sanction: other, p_body: body });
    await ok(admin.db, "admin_answer_appeal", { p_appeal: a2, p_outcome: "annulled", p_answer: "Erreur d'identification du joueur." });
    expect((await sanction(other)).status).toBe("annulled");
    expect(await history(other)).toEqual(["create", "appeal", "update", "answer"]);
    expect(await sql("select 1 from public.notifications where user_id = $1 and title like 'Réponse à votre recours : décision annulée%'", [p.id])).toHaveLength(1);

    // Recours accepté en partie : décision modifiée d'abord
    const susp = await decide({ p_tournament: t, p_profile: q.id, p_kind: "suspension", p_reason: "Propos insultants", p_ends_at: future(10) });
    const a3 = await ok<string>(q.db, "file_appeal", { p_sanction: susp, p_body: body });
    await ok(admin.db, "admin_update_sanction", { p_sanction: susp, p_status: "active", p_points: null, p_ends_at: future(3), p_reason: "Durée réduite après recours" });
    await ok(admin.db, "admin_answer_appeal", { p_appeal: a3, p_outcome: "modified", p_answer: "Suspension ramenée à trois jours." });

    // Délai dépassé
    const late = await decide({ p_tournament: t, p_profile: p.id, p_kind: "warning", p_reason: "Retard au match" });
    await sql("update public.sanctions set created_at = now() - interval '8 days' where id = $1", [late]);
    expect(await ko(p.db, "file_appeal", { p_sanction: late, p_body: body })).toMatch(/délai de recours/);

    // Lecture : équipe visée oui, inconnu et visiteur non
    for (const table of ["sanctions", "sanction_appeals", "sanction_events"]) {
      const col = table === "sanctions" ? "id" : "sanction_id";
      expect((await p.db.from(table).select("*").eq(col, warn)).data).not.toHaveLength(0);
      expect((await stranger.db.from(table).select("*").eq(col, warn)).data ?? []).toHaveLength(0);
      expect((await anon().from(table).select("*").eq(col, warn)).data ?? []).toHaveLength(0);
    }
    expect((await q.db.from("sanctions").select("id").eq("id", other)).data).toHaveLength(0); // décision d'un autre joueur

    // Suppression du compte d'un joueur sanctionné : la décision reste, sans nom
    await ok(p.db, "delete_my_account");
    expect(await sql("select profile_id from public.sanctions where id = $1", [other])).toEqual([{ profile_id: null }]);
  });
});
