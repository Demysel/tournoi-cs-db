import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  anon, bo1, closeSql, drawAndLaunch, ko, makeAgency, makeOpenTournament, makeTeam, makeUser, maps, matchesOf, ok,
  publishedRules, registerTeams, sql, uid, type User,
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

const closeAndGroups = (t: string, groups: string[][]) => drawAndLaunch(admin, t, groups);

/** Arbre direct (sans poules) puis lancement. */
async function bracketAndLaunch(t: string, seeds: string[]) {
  await ok(admin.db, "admin_set_tournament_status", { p_tournament: t, p_status: "registration_closed" });
  await ok(admin.db, "admin_create_bracket", { p_tournament: t, p_seeds: seeds });
  await ok(admin.db, "admin_set_tournament_status", { p_tournament: t, p_status: "in_progress" });
}

/** Joue un match : déclaration par le capitaine A, confirmation par B. */
async function play(m: { id: string; team_a_id: string; team_b_id: string }, captains: Map<string, User>, maps: unknown) {
  const a = captains.get(m.team_a_id)!;
  const b = captains.get(m.team_b_id)!;
  const res = await ok<string>(a.db, "declare_result", { p_match: m.id, p_maps: maps });
  await ok(b.db, "respond_result", { p_result: res, p_confirm: true });
}

describe("inscriptions", () => {
  it("exige un règlement publié, des inscriptions ouvertes et un effectif complet", async () => {
    const t = await ok<string>(admin.db, "admin_create_tournament", { p_name: `Tournoi ${uid()}`, p_slug: `t-${uid()}` });
    expect(await ko(admin.db, "admin_set_tournament_status", { p_tournament: t, p_status: "registration_open" })).toMatch(/Publiez/);
    const { teamId, captain, players } = await makeTeam(agency, 0, t);
    expect(await ko(captain.db, "register_team", { p_tournament: t, p_team: teamId, p_rules_id: null })).toMatch(/pas ouvertes/);
    await ok(admin.db, "admin_publish_rules", { p_tournament: t });
    await ok(admin.db, "admin_set_tournament_status", { p_tournament: t, p_status: "registration_open" });
    const rules = await publishedRules(captain.db, t);
    expect(await ko(players[0].db, "register_team", { p_tournament: t, p_team: teamId, p_rules_id: rules })).toMatch(/capitaine/);
    expect(await ko(captain.db, "register_team", { p_tournament: t, p_team: teamId, p_rules_id: null })).toMatch(/règlement a été mis à jour/);
    // 4 titulaires seulement → refus
    await ok(captain.db, "set_member_role", { p_team: teamId, p_profile: players[0].id, p_role: "substitute" });
    expect(await ko(captain.db, "register_team", { p_tournament: t, p_team: teamId, p_rules_id: rules })).toMatch(/exactement 5 titulaires/);
    await ok(captain.db, "set_member_role", { p_team: teamId, p_profile: players[0].id, p_role: "starter" });
    // Compte Steam non lié (SteamID absent ou non vérifié) → refus qui nomme le joueur
    await sql("update public.profile_private set steam_verified_at = null where id = $1", [players[1].id]);
    expect(await ko(captain.db, "register_team", { p_tournament: t, p_team: teamId, p_rules_id: rules })).toContain(`Compte Steam non lié : ${players[1].steam}`);
    await sql("update public.profile_private set steam_verified_at = now() where id = $1", [players[1].id]);
    const reg = await ok<string>(captain.db, "register_team", { p_tournament: t, p_team: teamId, p_rules_id: rules });
    expect(await ko(captain.db, "register_team", { p_tournament: t, p_team: teamId, p_rules_id: rules })).toMatch(/déjà inscrite/);
    const acc = await sql("select 1 from public.rule_acceptances where rules_id = $1 and profile_id = $2", [rules, captain.id]);
    expect(acc).toHaveLength(1);
    // Un joueur ne peut pas valider ; l'admin oui ; refus avec motif obligatoire
    expect(await ko(captain.db, "admin_decide_registration", { p_registration: reg, p_approve: true })).toMatch(/administration/);
    expect(await ko(admin.db, "admin_decide_registration", { p_registration: reg, p_approve: false })).toMatch(/motif/);
    await ok(admin.db, "admin_decide_registration", { p_registration: reg, p_approve: true });
    // Les admins ont été notifiés de l'inscription
    expect((await admin.db.from("notifications").select("id").eq("kind", "registration")).data!.length).toBeGreaterThan(0);
  });

  it("applique le nombre maximal d'équipes et fige la composition après la clôture", async () => {
    const t = await makeOpenTournament(admin, { max_teams: 2 });
    const [first] = await registerTeams(admin, t, agency, 2);
    const second = await makeTeam(agency, 0, t);
    const rules = await publishedRules(second.captain.db, t);
    expect(await ko(second.captain.db, "register_team", { p_tournament: t, p_team: second.teamId, p_rules_id: rules })).toMatch(/nombre maximal/);
    await ok(admin.db, "admin_set_tournament_status", { p_tournament: t, p_status: "registration_closed" });
    expect(await ko(first.players[0].db, "leave_team")).toMatch(/engagée/);
    expect(await ko(first.captain.db, "update_team", { p_team: first.teamId, p_name: "Renommée", p_tag: null, p_agency_id: agency }))
      .toMatch(/ne peuvent plus être modifiés/);
    const newcomer = await makeUser();
    expect(await ko(newcomer.db, "join_team_by_code", { p_code: first.code })).toMatch(/figée/);
    expect(await ko(first.captain.db, "withdraw_registration", { p_tournament: t, p_team: first.teamId })).toMatch(/contactez/);
  });

  it("exige au moins 2 équipes pour le tirage au sort", async () => {
    const t = await makeOpenTournament(admin);
    await registerTeams(admin, t, agency, 1);
    await ok(admin.db, "admin_close_registrations", { p_tournament: t });
    expect(await ko(admin.db, "admin_run_draw", { p_tournament: t })).toMatch(/au moins 2 équipes/);
  });
});

describe("poules et classement", () => {
  it("refuse le tirage avant la clôture et une poule où une équipe manque", async () => {
    const t = await makeOpenTournament(admin);
    const teams = await registerTeams(admin, t, agency, 3);
    expect(await ko(admin.db, "admin_run_draw", { p_tournament: t })).toMatch(/Clôturez/);
    await ok(admin.db, "admin_close_registrations", { p_tournament: t });
    await ok(admin.db, "admin_run_draw", { p_tournament: t });
    expect(await ko(admin.db, "admin_edit_draw", { p_tournament: t, p_groups: [{ name: "A", teams: [teams[0].teamId, teams[1].teamId] }] }))
      .toMatch(/exactement une poule/);
  });

  it("nombre impair : chaque équipe joue toutes les autres, une fois", async () => {
    const t = await makeOpenTournament(admin);
    const teams = await registerTeams(admin, t, agency, 5);
    await closeAndGroups(t, [teams.map((x) => x.teamId)]);
    const ms = await matchesOf(t, "groups");
    expect(ms).toHaveLength(10);
    for (const team of teams) {
      expect(ms.filter((m) => [m.team_a_id, m.team_b_id].includes(team.teamId))).toHaveLength(4);
    }
    const pairs = new Set(ms.map((m) => [m.team_a_id, m.team_b_id].sort().join("|")));
    expect(pairs.size).toBe(10);
    const rounds = await sql("select * from public.tournament_rounds where tournament_id = $1 and phase = 'groups'", [t]);
    expect(rounds).toHaveLength(5);
    const [tr] = await sql<{ status: string; phase: string }>("select status, phase from public.tournaments where id = $1", [t]);
    expect(tr).toMatchObject({ status: "in_progress", phase: "groups" });
  });

  it("calcule le classement : points, confrontation directe, différence de manches", async () => {
    const t = await makeOpenTournament(admin);
    const teams = await registerTeams(admin, t, agency, 4);
    const [A, B, C, D] = teams.map((x) => x.teamId);
    await closeAndGroups(t, [[A, B, C, D]]);
    const captains = new Map(teams.map((x) => [x.teamId, x.captain]));
    const ms = await matchesOf(t, "groups");
    const find = (x: string, y: string) => ms.find((m) => [m.team_a_id, m.team_b_id].sort().join() === [x, y].sort().join())!;
    const win = (m: (typeof ms)[0], winner: string, w: number, l: number) =>
      bo1(m.team_a_id === winner ? w : l, m.team_a_id === winner ? l : w);
    // A bat B, B bat C, C bat A (cycle) ; tous battent D. A, B, C à 6 points.
    // Différences : A +2+8+? ; on choisit des scores pour que la confrontation directe ne départage pas.
    await play(find(A, B), captains, win(find(A, B), A, 13, 11));
    await play(find(B, C), captains, win(find(B, C), B, 13, 11));
    await play(find(C, A), captains, win(find(C, A), C, 13, 11));
    await play(find(A, D), captains, win(find(A, D), A, 13, 0));
    await play(find(B, D), captains, win(find(B, D), B, 13, 5));
    await play(find(C, D), captains, win(find(C, D), C, 13, 8));
    const st = await sql<{ team_id: string; points: number; rank: number; round_diff: number; h2h_points: number; played: number }>(
      "select * from public.standings where tournament_id = $1 order by rank", [t]);
    expect(st.map((s) => s.team_id)).toEqual([A, B, C, D]); // diff : A +13, B +8, C +5
    expect(st.slice(0, 3).every((s) => s.points === 6 && s.h2h_points === 1)).toBe(true); // 1 victoire chacun entre eux
    expect(st[3]).toMatchObject({ points: 0, played: 3 });
  });

  it("la confrontation directe départage deux équipes à égalité de points", async () => {
    const t = await makeOpenTournament(admin);
    const teams = await registerTeams(admin, t, agency, 3);
    const [A, B, C] = teams.map((x) => x.teamId);
    await closeAndGroups(t, [[A, B, C]]);
    const captains = new Map(teams.map((x) => [x.teamId, x.captain]));
    const ms = await matchesOf(t, "groups");
    const find = (x: string, y: string) => ms.find((m) => [m.team_a_id, m.team_b_id].sort().join() === [x, y].sort().join())!;
    const win = (m: (typeof ms)[0], winner: string, w: number, l: number) =>
      bo1(m.team_a_id === winner ? w : l, m.team_a_id === winner ? l : w);
    // B bat A de peu, A écrase C, B perd contre C : A et B à 3 pts… on fait A=3, B=3, C=3 ? Non :
    // A bat C (13-0), B bat A (13-11), C bat B (13-11) → cycle, tous à 3, h2h égal → différence : A +11, B 0, C -11
    await play(find(A, C), captains, win(find(A, C), A, 13, 0));
    await play(find(B, A), captains, win(find(B, A), B, 13, 11));
    await play(find(C, B), captains, win(find(C, B), C, 13, 11));
    let st = await sql<{ team_id: string }>("select team_id from public.standings where tournament_id = $1 order by rank", [t]);
    expect(st.map((s) => s.team_id)).toEqual([A, B, C]);
    // Correction admin du dernier match : B bat C → B 6 pts, A 3, C 0
    await ok(admin.db, "admin_set_result", { p_match: find(C, B).id, p_maps: win(find(C, B), B, 16, 14), p_note: "correction" });
    st = await sql("select team_id from public.standings where tournament_id = $1 order by rank", [t]);
    expect(st.map((s) => s.team_id)).toEqual([B, A, C]);
  });

  it("départage manuel en cas d'égalité parfaite", async () => {
    const t = await makeOpenTournament(admin);
    const teams = await registerTeams(admin, t, agency, 2);
    const [A, B] = teams.map((x) => x.teamId);
    await closeAndGroups(t, [[A, B]]);
    const [g] = await sql<{ id: string }>("select id from public.groups where tournament_id = $1", [t]);
    await ok(admin.db, "admin_set_tiebreak", { p_group: g.id, p_team: B, p_tiebreak: 1 });
    await ok(admin.db, "admin_set_tiebreak", { p_group: g.id, p_team: A, p_tiebreak: 2 });
    const st = await sql<{ team_id: string }>("select team_id from public.standings where group_id = $1 order by rank", [g.id]);
    expect(st[0].team_id).toBe(B);
  });

  it("déplacer une équipe régénère les matchs tant qu'aucun résultat n'existe", async () => {
    const t = await makeOpenTournament(admin);
    const teams = await registerTeams(admin, t, agency, 6);
    const ids = teams.map((x) => x.teamId);
    await closeAndGroups(t, [ids.slice(0, 3), ids.slice(3)]);
    const groups = await sql<{ id: string; position: number }>("select id, position from public.groups where tournament_id = $1 order by position", [t]);
    await ok(admin.db, "admin_move_group_team", { p_team: ids[0], p_group: groups[1].id });
    const ms = await matchesOf(t, "groups");
    expect(ms.filter((m) => m.group_id === groups[0].id)).toHaveLength(1); // 2 équipes
    expect(ms.filter((m) => m.group_id === groups[1].id)).toHaveLength(6); // 4 équipes
  });
});

describe("planification libre", () => {
  it("propositions, refus, acceptation, report", async () => {
    const t = await makeOpenTournament(admin, { group_deadline: future(30) });
    const teams = await registerTeams(admin, t, agency, 2);
    await closeAndGroups(t, [teams.map((x) => x.teamId)]);
    const [m] = await matchesOf(t, "groups");
    const capA = teams.find((x) => x.teamId === m.team_a_id)!.captain;
    const capB = teams.find((x) => x.teamId === m.team_b_id)!.captain;
    const playerA = teams.find((x) => x.teamId === m.team_a_id)!.players[0];

    expect(await ko(playerA.db, "propose_slot", { p_match: m.id, p_slot_local: future(2) })).toMatch(/capitaines/);
    expect(await ko(capA.db, "propose_slot", { p_match: m.id, p_slot_local: "2020-01-01T20:00" })).toMatch(/futur/);
    expect(await ko(capA.db, "propose_slot", { p_match: m.id, p_slot_local: future(60) })).toMatch(/date limite/);

    const p1 = await ok<string>(capA.db, "propose_slot", { p_match: m.id, p_slot_local: future(2), p_message: "Après le travail" });
    const p2 = await ok<string>(capA.db, "propose_slot", { p_match: m.id, p_slot_local: future(3) });
    expect((await sql<{ status: string }>("select status from public.matches where id = $1", [m.id]))[0].status).toBe("proposal_pending");
    expect(await ko(capA.db, "respond_proposal", { p_proposal: p1, p_accept: true })).toMatch(/capitaine adverse/);
    // Les coulisses du match sont invisibles pour un visiteur
    expect((await anon().from("match_scheduling_proposals").select("id").eq("match_id", m.id)).data).toEqual([]);
    expect((await capB.db.from("match_scheduling_proposals").select("id").eq("match_id", m.id)).data).toHaveLength(2);

    await ok(capB.db, "respond_proposal", { p_proposal: p1, p_accept: false, p_comment: "Indisponible" });
    await ok(capB.db, "respond_proposal", { p_proposal: p2, p_accept: true });
    const [mm] = await sql<{ status: string; scheduled_at: Date }>("select status, scheduled_at from public.matches where id = $1", [m.id]);
    expect(mm.status).toBe("scheduled");
    // Heure de Paris respectée : 20:30 à Paris
    const paris = new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", hour: "2-digit", minute: "2-digit" }).format(mm.scheduled_at);
    expect(paris).toBe("20:30");

    expect(await ko(capA.db, "propose_slot", { p_match: m.id, p_slot_local: future(4) })).toMatch(/report/);
    expect(await ko(capB.db, "request_postponement", { p_match: m.id, p_message: "?" })).toMatch(/raison/);
    const rp = await ok<string>(capB.db, "request_postponement", { p_match: m.id, p_message: "Réunion imprévue" });
    await ok(capA.db, "respond_proposal", { p_proposal: rp, p_accept: true });
    expect((await sql<{ status: string }>("select status from public.matches where id = $1", [m.id]))[0].status).toBe("postponed");

    // Report avec nouvelle date, validé par l'administration
    const p3 = await ok<string>(capA.db, "propose_slot", { p_match: m.id, p_slot_local: future(5) });
    await ok(capB.db, "respond_proposal", { p_proposal: p3, p_accept: true });
    const rp2 = await ok<string>(capA.db, "request_postponement", { p_match: m.id, p_slot_local: future(6), p_message: "Joueur malade" });
    await ok(admin.db, "respond_proposal", { p_proposal: rp2, p_accept: true });
    expect((await sql<{ status: string }>("select status from public.matches where id = $1", [m.id]))[0].status).toBe("scheduled");
    // L'administration peut fixer une date
    await ok(admin.db, "admin_set_match_schedule", { p_match: m.id, p_slot_local: future(7, 18) });
    const notifs = await capA.db.from("notifications").select("kind").eq("match_id", m.id);
    expect(notifs.data!.map((n) => n.kind)).toContain("schedule");
  });
});

describe("résultats, contestations et litiges", () => {
  it("déclaration, correction, confirmation ; scores invalides refusés", async () => {
    const t = await makeOpenTournament(admin, { group_format: "bo3" });
    const teams = await registerTeams(admin, t, agency, 2);
    await closeAndGroups(t, [teams.map((x) => x.teamId)]);
    const [m] = await matchesOf(t, "groups");
    const capA = teams.find((x) => x.teamId === m.team_a_id)!.captain;
    const capB = teams.find((x) => x.teamId === m.team_b_id)!.captain;
    const player = teams[0].players[0];

    expect(await ko(player.db, "declare_result", { p_match: m.id, p_maps: [] })).toMatch(/capitaine/);
    expect(await ko(capA.db, "declare_result", { p_match: m.id, p_maps: [{ a: 13, b: 5 }] })).toMatch(/incomplète/);
    expect(await ko(capA.db, "declare_result", { p_match: m.id, p_maps: [{ a: 13, b: 13 }] })).toMatch(/carte nulle se rejoue/);
    expect(await ko(capA.db, "declare_result", { p_match: m.id, p_maps: [{ a: 13, b: 5 }, { a: 13, b: 7 }] })).toMatch(/carte jouée/);
    expect(await ko(capA.db, "declare_result", { p_match: m.id, p_maps: [{ a: 13, b: 5 }, { a: 13, b: 7 }, { a: 2, b: 13 }] })).toMatch(/Trop de cartes/);

    const r1 = await ok<string>(capA.db, "declare_result", { p_match: m.id, p_maps: [{ map: "Nuke", a: 13, b: 5 }, { map: "Inferno", a: 13, b: 7 }] });
    expect(await ko(capB.db, "declare_result", { p_match: m.id, p_maps: [{ a: 5, b: 13 }, { a: 5, b: 13 }] })).toMatch(/confirmez-le ou contestez-le/);
    // Le déclarant corrige sa saisie
    const r2 = await ok<string>(capA.db, "declare_result", { p_match: m.id, p_maps: maps([13, 5], [10, 13], [16, 14]) });
    expect(await ko(capB.db, "respond_result", { p_result: r1, p_confirm: true })).toMatch(/déjà été traité/);
    expect(await ko(capA.db, "respond_result", { p_result: r2, p_confirm: true })).toMatch(/capitaine adverse/);
    // Classement inchangé tant que non confirmé
    expect((await sql<{ played: number }>("select played from public.standings where tournament_id = $1", [t]))[0].played).toBe(0);
    await ok(capB.db, "respond_result", { p_result: r2, p_confirm: true });
    const [mm] = await sql<{ status: string; score_a: number; score_b: number; rounds_a: number; rounds_b: number; winner_id: string }>(
      "select * from public.matches where id = $1", [m.id]);
    expect(mm).toMatchObject({ status: "completed", score_a: 2, score_b: 1, rounds_a: 39, rounds_b: 32, winner_id: m.team_a_id });
    const st = await sql<{ team_id: string; points: number; round_diff: number }>("select * from public.standings where tournament_id = $1 order by rank", [t]);
    expect(st[0]).toMatchObject({ team_id: m.team_a_id, points: 3, round_diff: 7 });
    expect(await ko(capA.db, "declare_result", { p_match: m.id, p_maps: [{ a: 13, b: 5 }, { a: 13, b: 5 }] })).toMatch(/déjà terminé/);
  });

  it("contestation → litige ; le classement n'est pas modifié ; l'admin tranche", async () => {
    const t = await makeOpenTournament(admin);
    const teams = await registerTeams(admin, t, agency, 2);
    await closeAndGroups(t, [teams.map((x) => x.teamId)]);
    const [m] = await matchesOf(t, "groups");
    const capA = teams.find((x) => x.teamId === m.team_a_id)!.captain;
    const capB = teams.find((x) => x.teamId === m.team_b_id)!.captain;
    const r = await ok<string>(capA.db, "declare_result", { p_match: m.id, p_maps: bo1(13, 9) });
    expect(await ko(capB.db, "respond_result", { p_result: r, p_confirm: false })).toMatch(/raison/);
    await ok(capB.db, "respond_result", { p_result: r, p_confirm: false, p_comment: "Score faux : 9-13 pour nous" });
    const [mm] = await sql<{ status: string }>("select status from public.matches where id = $1", [m.id]);
    expect(mm.status).toBe("disputed");
    expect((await sql<{ played: number }>("select played from public.standings where tournament_id = $1", [t]))[0].played).toBe(0);
    const { data: disputes } = await admin.db.from("match_disputes").select("id, status, kind").eq("match_id", m.id);
    expect(disputes).toMatchObject([{ status: "open", kind: "result" }]);
    expect((await admin.db.from("notifications").select("id").eq("match_id", m.id).eq("kind", "dispute")).data!.length).toBeGreaterThan(0);
    expect(await ko(capA.db, "declare_result", { p_match: m.id, p_maps: bo1(13, 9) })).toMatch(/litige/);
    // L'administration valide le score de B
    await ok(admin.db, "admin_set_result", { p_match: m.id, p_maps: bo1(9, 13), p_note: "Capture vérifiée" });
    const { data: closed } = await admin.db.from("match_disputes").select("status, resolution").eq("match_id", m.id);
    expect(closed).toMatchObject([{ status: "resolved", resolution: "Capture vérifiée" }]);
    const [done] = await sql<{ winner_id: string }>("select winner_id from public.matches where id = $1", [m.id]);
    expect(done.winner_id).toBe(m.team_b_id);
    const logs = await admin.db.from("audit_logs").select("action").eq("entity_id", m.id);
    expect(logs.data!.map((l) => l.action)).toEqual(expect.arrayContaining(["result.declare", "result.contest", "result.admin_set"]));
    expect((await capA.db.from("audit_logs").select("id")).data).toEqual([]);
  });

  it("match non joué avant la date limite : signalement puis forfait", async () => {
    const t = await makeOpenTournament(admin);
    const teams = await registerTeams(admin, t, agency, 2);
    await closeAndGroups(t, [teams.map((x) => x.teamId)]);
    const [m] = await matchesOf(t, "groups");
    const capA = teams.find((x) => x.teamId === m.team_a_id)!.captain;
    const d = await ok<string>(capA.db, "open_dispute", { p_match: m.id, p_kind: "no_show", p_reason: "Aucune réponse de l'adversaire" });
    expect((await sql<{ status: string }>("select status from public.matches where id = $1", [m.id]))[0].status).toBe("disputed");
    await ok(admin.db, "admin_forfeit", { p_match: m.id, p_forfeiting_team: m.team_b_id, p_note: "Pas de réponse" });
    const [mm] = await sql<{ status: string; score_a: number; score_b: number; is_forfeit: boolean }>("select * from public.matches where id = $1", [m.id]);
    expect(mm).toMatchObject({ status: "forfeit", score_a: 13, score_b: 0, is_forfeit: true });
    const [dd] = await sql<{ status: string }>("select status from public.match_disputes where id = $1", [d]);
    expect(dd.status).toBe("resolved");
    const st = await sql<{ team_id: string; forfeits: number }>("select * from public.standings where tournament_id = $1 order by rank", [t]);
    expect(st[1]).toMatchObject({ team_id: m.team_b_id, forfeits: 1 });
  });

  it("une équipe retirée en cours de tournoi perd ses matchs restants par forfait", async () => {
    const t = await makeOpenTournament(admin);
    const teams = await registerTeams(admin, t, agency, 3);
    await closeAndGroups(t, [teams.map((x) => x.teamId)]);
    const [reg] = await sql<{ id: string }>("select id from public.tournament_registrations where tournament_id = $1 and team_id = $2", [t, teams[0].teamId]);
    const n = await ok<number>(admin.db, "admin_remove_registration", { p_registration: reg.id, p_reason: "Équipe dissoute" });
    expect(n).toBe(2);
    const ms = await matchesOf(t, "groups");
    expect(ms.filter((m) => m.status === "forfeit")).toHaveLength(2);
  });

  it("preuves : dépôt réservé aux capitaines, lecture réservée aux deux équipes", async () => {
    const t = await makeOpenTournament(admin);
    const teams = await registerTeams(admin, t, agency, 2);
    await closeAndGroups(t, [teams.map((x) => x.teamId)]);
    const [m] = await matchesOf(t, "groups");
    const capA = teams.find((x) => x.teamId === m.team_a_id)!.captain;
    const playerB = teams.find((x) => x.teamId === m.team_b_id)!.players[0];
    const outsider = await makeUser();
    const png = new Blob([Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])], { type: "image/png" });
    const path = `${m.id}/capture-${uid()}.png`;
    const bad = await outsider.db.storage.from("match-evidence").upload(`${m.id}/intrus.png`, png, { contentType: "image/png" });
    expect(bad.error).not.toBeNull();
    const up = await capA.db.storage.from("match-evidence").upload(path, png, { contentType: "image/png" });
    expect(up.error).toBeNull();
    await ok(capA.db, "add_match_evidence", { p_match: m.id, p_path: path });
    expect(await ko(capA.db, "add_match_evidence", { p_match: m.id, p_path: `autre/${uid()}.png` })).toMatch(/invalide/);
    expect((await playerB.db.storage.from("match-evidence").download(path)).error).toBeNull();
    expect((await outsider.db.storage.from("match-evidence").download(path)).error).not.toBeNull();
    expect((await admin.db.storage.from("match-evidence").download(path)).error).toBeNull();
  });
});

describe("phase finale", () => {
  it("6 qualifiés : tableau de 8, exemptions, progression, petite et grande finale, champion", async () => {
    const t = await makeOpenTournament(admin);
    const teams = await registerTeams(admin, t, agency, 6);
    const ids = teams.map((x) => x.teamId);
    await closeAndGroups(t, [ids.slice(0, 3), ids.slice(3)]);
    // L'arbre automatique existe dès le tirage : il faut le réinitialiser pour le refaire à la main.
    expect(await ko(admin.db, "admin_create_bracket", { p_tournament: t, p_seeds: ids })).toMatch(/existe déjà/);
    await ok(admin.db, "admin_reset_bracket", { p_tournament: t });
    expect(await ko(admin.db, "admin_create_bracket", { p_tournament: t, p_seeds: ids })).toMatch(/restent à terminer/);
    await ok(admin.db, "admin_create_bracket", { p_tournament: t, p_seeds: ids, p_force: true });
    const captains = new Map(teams.map((x) => [x.teamId, x.captain]));

    const rounds = await sql<{ number: number; name: string }>(
      "select number, name from public.tournament_rounds where tournament_id = $1 and phase = 'playoffs' order by number", [t]);
    expect(rounds.map((r) => r.name)).toEqual(["Quarts de finale", "Demi-finales", "Finale"]);
    let ms = await matchesOf(t, "playoffs");
    const byes = ms.filter((m) => m.is_bye);
    expect(byes.map((m) => m.winner_id).sort()).toEqual([ids[0], ids[1]].sort()); // têtes de série 1 et 2 exemptées
    const quarters = ms.filter((m) => !m.is_bye && m.team_a_id && m.team_b_id);
    expect(quarters).toHaveLength(2); // 3v6 et 4v5

    for (const q of quarters) await play(q, captains, maps([13, 2], [13, 4]));
    ms = await matchesOf(t, "playoffs");
    const semis = ms.filter((m) => !m.is_bye && m.status === "to_schedule" && m.team_a_id && m.team_b_id);
    expect(semis).toHaveLength(2);
    // Seed 1 affronte le vainqueur de 4v5 (= 4)
    expect(semis.some((s) => [s.team_a_id, s.team_b_id].sort().join() === [ids[0], ids[3]].sort().join())).toBe(true);

    for (const s of semis) await play(s, captains, maps([13, 10], [13, 11]));
    const slots = await sql<{ match_id: string; is_third_place: boolean; next_slot_id: string | null }>(
      "select match_id, is_third_place, next_slot_id from public.bracket_slots where tournament_id = $1", [t]);
    const finalId = slots.find((s) => !s.is_third_place && !s.next_slot_id)!.match_id;
    const thirdId = slots.find((s) => s.is_third_place)!.match_id;
    ms = await matchesOf(t, "playoffs");
    const final = ms.find((m) => m.id === finalId)!;
    const third = ms.find((m) => m.id === thirdId)!;
    expect([final.team_a_id, final.team_b_id].sort()).toEqual(semis.map((s) => s.team_a_id).sort());
    expect([third.team_a_id, third.team_b_id].sort()).toEqual(semis.map((s) => s.team_b_id).sort());

    await play(final, captains, maps([13, 3], [13, 3]));
    let [tr] = await sql<{ status: string; champion_team_id: string }>("select * from public.tournaments where id = $1", [t]);
    expect(tr.champion_team_id).toBe(final.team_a_id);
    expect(tr.status).toBe("in_progress"); // petite finale à jouer
    await play(third, captains, maps([3, 13], [3, 13]));
    [tr] = await sql("select * from public.tournaments where id = $1", [t]);
    expect(tr.status).toBe("finished");
  });

  it("correction d'un résultat : l'équipe est remplacée au tour suivant tant qu'il n'est pas joué", async () => {
    const t = await makeOpenTournament(admin, { playoff_format: "bo1", final_format: "bo1", third_place_match: false });
    const teams = await registerTeams(admin, t, agency, 4);
    const ids = teams.map((x) => x.teamId);
    await bracketAndLaunch(t, ids);
    const captains = new Map(teams.map((x) => [x.teamId, x.captain]));
    let ms = await matchesOf(t, "playoffs");
    const semis = ms.filter((m) => m.team_a_id && m.team_b_id);
    expect(semis).toHaveLength(2);
    await play(semis[0], captains, bo1(13, 7));
    await ok(admin.db, "admin_set_result", { p_match: semis[0].id, p_maps: bo1(7, 13), p_note: "Inversion" });
    ms = await matchesOf(t, "playoffs");
    const final = ms.find((m) => !semis.some((s) => s.id === m.id))!;
    expect([final.team_a_id, final.team_b_id]).toContain(semis[0].team_b_id);
    await play(semis[1], captains, bo1(13, 7));
    ms = await matchesOf(t, "playoffs");
    const f2 = ms.find((m) => m.id === final.id)!;
    await play(f2, captains, bo1(13, 1));
    expect(await ko(admin.db, "admin_set_result", { p_match: semis[0].id, p_maps: bo1(13, 7) })).toMatch(/Justifiez/);
    expect(await ko(admin.db, "admin_set_result", { p_match: semis[0].id, p_maps: bo1(13, 7), p_note: "Erreur" })).toMatch(/déjà commencé/);
    const [tr] = await sql<{ status: string }>("select status from public.tournaments where id = $1", [t]);
    expect(tr.status).toBe("finished");
  });

  it("3 qualifiés : une exemption ; 16 qualifiés : huitièmes sans exemption", async () => {
    const t3 = await makeOpenTournament(admin);
    const teams3 = await registerTeams(admin, t3, agency, 3);
    await ok(admin.db, "admin_set_tournament_status", { p_tournament: t3, p_status: "registration_closed" });
    await ok(admin.db, "admin_create_bracket", { p_tournament: t3, p_seeds: teams3.map((x) => x.teamId) });
    const ms3 = await matchesOf(t3, "playoffs");
    expect(ms3.filter((m) => m.is_bye)).toHaveLength(1);
    expect(await ko(admin.db, "admin_create_bracket", { p_tournament: t3, p_seeds: teams3.map((x) => x.teamId) })).toMatch(/existe déjà/);
    await ok(admin.db, "admin_reset_bracket", { p_tournament: t3 });
    expect(await matchesOf(t3, "playoffs")).toHaveLength(0);

    const t16 = await makeOpenTournament(admin);
    const teams16 = await registerTeams(admin, t16, agency, 16);
    await ok(admin.db, "admin_set_tournament_status", { p_tournament: t16, p_status: "registration_closed" });
    await ok(admin.db, "admin_create_bracket", { p_tournament: t16, p_seeds: teams16.map((x) => x.teamId) });
    const rounds = await sql<{ name: string }>("select name from public.tournament_rounds where tournament_id = $1 and phase = 'playoffs' order by number", [t16]);
    expect(rounds.map((r) => r.name)).toEqual(["Huitièmes de finale", "Quarts de finale", "Demi-finales", "Finale"]);
    const ms16 = await matchesOf(t16, "playoffs");
    expect(ms16.filter((m) => m.is_bye)).toHaveLength(0);
    expect(ms16).toHaveLength(16); // 8 + 4 + 2 + 1 + petite finale
  }, 120_000);
});
