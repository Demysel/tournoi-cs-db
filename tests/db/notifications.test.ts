// Addendum 2, §2 et §11 : notifications (invitation, créneau, résultat à confirmer, litige, nul, annonce,
// tirage publié, lu / non lu), préférences e-mail par catégorie, réglages globaux, rappel avant une rencontre.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  anon, bo1, closeSql, drawAndLaunch, ko, makeAgency, makeOpenTournament, makeTeam, makeUser, matchesOf, ok, registerTeams, sql, type User,
} from "./helpers";

let admin: User;
let agency: string;
const ALL = ["team", "match", "result", "veto", "announcement"];

beforeAll(async () => {
  admin = await makeUser({ admin: true });
  agency = await makeAgency(admin);
});
afterAll(async () => {
  await ok(admin.db, "admin_set_notification_settings", { p_email_on: ALL, p_reminder_hours: 24 });
  await closeSql();
});

const future = (days: number, hour = 20) => {
  const d = new Date(Date.now() + days * 86400_000);
  return `${d.toISOString().slice(0, 10)}T${String(hour).padStart(2, "0")}:30`;
};
const kinds = async (user: string, match?: string) =>
  (await sql<{ kind: string }>(`select kind from public.notifications where user_id = $1 ${match ? "and match_id = $2" : ""}`,
    match ? [user, match] : [user])).map((n) => n.kind);

/** Objets des e-mails reçus (Mailpit, pile locale), une fois que l'objet attendu est arrivé. */
async function subjectsOnceArrived(email: string, expected: string): Promise<string[]> {
  for (let i = 0; i < 40; i++) {
    const list = await (await fetch(`${process.env.MAILPIT_URL}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`)).json();
    const subjects = (list.messages ?? []).map((m: { Subject: string }) => m.Subject);
    if (subjects.some((x: string) => x.startsWith(expected))) return subjects;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Aucun e-mail « ${expected} » pour ${email}`);
}
const warn = (t: string, u: User, reason: string) => ok(admin.db, "admin_add_sanction", {
  p_tournament: t, p_team: null, p_profile: u.id, p_match: null, p_kind: "warning", p_points: 0, p_ends_at: null, p_reason: reason,
});

describe("préférences et réglages", () => {
  it("préférences : connexion exigée, catégories contrôlées, chacun ne lit que les siennes", async () => {
    const [u, v] = [await makeUser(), await makeUser()];
    expect(await ko(anon(), "set_my_notification_prefs", { p_email_on: ALL })).toBeTruthy();
    expect(await ko(u.db, "set_my_notification_prefs", { p_email_on: ["spam"] })).toMatch(/inconnue/);
    await ok(u.db, "set_my_notification_prefs", { p_email_on: ["match", "result"] });
    expect((await u.db.from("notification_prefs").select("email_off").single()).data!.email_off).toEqual(["team", "veto", "announcement"]);
    await ok(u.db, "set_my_notification_prefs", { p_email_on: ALL });
    expect((await u.db.from("notification_prefs").select("email_off").single()).data!.email_off).toEqual([]);
    expect((await v.db.from("notification_prefs").select("user_id")).data).toEqual([]);
  });

  it("réglages globaux : administration seule, délai contrôlé, journalisés", async () => {
    const u = await makeUser();
    expect(await ko(u.db, "admin_set_notification_settings", { p_email_on: ALL, p_reminder_hours: 24 })).toMatch(/administrat/i);
    expect(await ko(admin.db, "admin_set_notification_settings", { p_email_on: ALL, p_reminder_hours: 200 })).toMatch(/entre 0/);
    expect(await ko(admin.db, "admin_set_notification_settings", { p_email_on: ["x"], p_reminder_hours: 24 })).toMatch(/inconnue/);
    await ok(admin.db, "admin_set_notification_settings", { p_email_on: ["match"], p_reminder_hours: 12 });
    const cfg = await ok<{ email_off: string[]; match_reminder_hours: number }>(admin.db, "admin_site_config");
    expect(cfg).toMatchObject({ email_off: ["team", "result", "veto", "announcement"], match_reminder_hours: 12 });
    const [log] = await sql<{ details: { after: { match_reminder_hours: number } } }>(
      "select details from public.audit_logs where action = 'notifications.settings' order by created_at desc limit 1");
    expect(log.details.after.match_reminder_hours).toBe(12);
    await ok(admin.db, "admin_set_notification_settings", { p_email_on: ALL, p_reminder_hours: 24 });
  });

  it("e-mail coupé par le joueur ou pour tout le site ; la notification du site reste ; la discipline part toujours", async () => {
    const t = await makeOpenTournament(admin);
    const team = await makeTeam(agency, 0, t);
    const [u, v] = [team.captain, await makeUser()];
    // L'ouverture d'une édition s'annonce à tous les comptes de test : on vide la file, seul l'ordre des envois suivants compte.
    await sql("delete from net.http_request_queue");

    // Le joueur coupe les annonces : la notification est sur le site, pas l'e-mail.
    await ok(u.db, "set_my_notification_prefs", { p_email_on: ["team", "match", "result", "veto"] });
    await ok(admin.db, "admin_send_notification", { p_audience: "captain", p_target: team.teamId, p_title: "Annonce coupée", p_body: "Test" });
    expect(await kinds(u.id)).toContain("announcement");
    await warn(t, u, "Rappel au règlement");
    expect(await subjectsOnceArrived(u.email, "Décision de l'administration : Avertissement")).not.toContain("Annonce coupée");

    // L'administration coupe l'e-mail « équipe » pour tout le site, même pour qui l'a activé.
    await ok(admin.db, "admin_set_notification_settings", { p_email_on: ["match", "result", "veto", "announcement"], p_reminder_hours: 24 });
    await ok(team.captain.db, "invite_player", { p_team: team.teamId, p_profile: v.id });
    expect(await kinds(v.id)).toContain("team_invitation");
    await warn(t, v, "Rappel au règlement");
    const got = await subjectsOnceArrived(v.email, "Décision de l'administration : Avertissement");
    expect(got.some((s) => /invitation/i.test(s))).toBe(false);
    await ok(admin.db, "admin_set_notification_settings", { p_email_on: ALL, p_reminder_hours: 24 });
  });
});

describe("cas de l'addendum", () => {
  it("invitation, créneau, résultat à confirmer, litige, nul, annonce, tirage publié ; lu / non lu", async () => {
    const t = await makeOpenTournament(admin);
    const teams = await registerTeams(admin, t, agency, 2);
    const player = await makeUser();
    await ok(teams[0].captain.db, "invite_player", { p_team: teams[0].teamId, p_profile: player.id });
    expect(await kinds(player.id)).toContain("team_invitation");

    await drawAndLaunch(admin, t, [teams.map((x) => x.teamId)]);
    const announce = await sql("select 1 from public.announcements where tournament_id = $1 and title = 'Tirage au sort publié'", [t]);
    expect(announce).toHaveLength(1);
    expect(await sql("select 1 from public.notifications where user_id = $1 and title = 'Tirage au sort publié'", [player.id])).toHaveLength(1);

    const [m] = await matchesOf(t, "groups");
    const cap = new Map(teams.map((x) => [x.teamId, x.captain]));
    const [capA, capB] = [cap.get(m.team_a_id)!, cap.get(m.team_b_id)!];
    const p = await ok<string>(capA.db, "propose_slot", { p_match: m.id, p_slot_local: future(3) });
    expect(await kinds(capB.id, m.id)).toContain("proposal");
    await ok(capB.db, "respond_proposal", { p_proposal: p, p_accept: true });
    expect(await kinds(capA.id, m.id)).toContain("proposal_accepted");

    const r = await ok<string>(capA.db, "declare_result", { p_match: m.id, p_maps: bo1(13, 13) });
    expect(await kinds(capB.id, m.id)).toContain("result_to_confirm");
    await ok(capB.db, "respond_result", { p_result: r, p_confirm: true });
    expect(await kinds(capA.id, m.id)).toContain("match_draw");
    const r2 = await ok<string>(capA.db, "declare_result", { p_match: m.id, p_maps: bo1(13, 7) });
    await ok(capB.db, "respond_result", { p_result: r2, p_confirm: false, p_comment: "Score faux" });
    expect(await kinds(admin.id, m.id)).toContain("dispute");

    await ok(admin.db, "admin_send_notification", { p_audience: "team", p_target: teams[0].teamId, p_title: "Info équipe", p_body: "Test" });
    const { data: unread } = await teams[0].captain.db.from("notifications").select("id, title").is("read_at", null);
    const info = unread!.find((n) => n.title === "Info équipe")!;
    expect(info).toBeTruthy();
    await ok(teams[0].captain.db, "mark_notifications_read", { p_ids: [info.id] });
    const { data: after } = await teams[0].captain.db.from("notifications").select("id").is("read_at", null);
    expect(after!.map((n) => n.id)).not.toContain(info.id);
    expect(after!.length).toBe(unread!.length - 1);
    await ok(teams[0].captain.db, "mark_notifications_read", {});
    expect((await teams[0].captain.db.from("notifications").select("id").is("read_at", null)).data).toEqual([]);
  });

  it("rappel avant une rencontre : tous les joueurs des deux équipes, une fois par horaire, délai réglable", async () => {
    const t = await makeOpenTournament(admin);
    const teams = await registerTeams(admin, t, agency, 2);
    await drawAndLaunch(admin, t, [teams.map((x) => x.teamId)]);
    const [m] = await matchesOf(t, "groups");
    await ok(admin.db, "admin_set_match_schedule", { p_match: m.id, p_slot_local: future(5) });
    const members = (await sql<{ profile_id: string }>("select profile_id from public.team_members where team_id in ($1, $2)",
      [m.team_a_id, m.team_b_id])).map((x) => x.profile_id);
    const reminders = async () => (await sql<{ user_id: string }>(
      "select user_id from public.notifications where match_id = $1 and kind = 'match_soon'", [m.id])).map((x) => x.user_id);
    const run = () => sql("select private.send_reminders()");

    await run();
    expect(await reminders()).toEqual([]); // à 5 jours : trop tôt
    await sql("update public.matches set scheduled_at = now() + interval '3 hours' where id = $1", [m.id]);
    await run();
    expect((await reminders()).sort()).toEqual([...members].sort());
    await run();
    expect(await reminders()).toHaveLength(members.length); // une seule fois
    await sql("update public.matches set scheduled_at = now() + interval '5 hours' where id = $1", [m.id]);
    await run();
    expect(await reminders()).toHaveLength(2 * members.length); // nouvel horaire, nouveau rappel

    await ok(admin.db, "admin_set_notification_settings", { p_email_on: ALL, p_reminder_hours: 0 });
    await sql("update public.matches set scheduled_at = now() + interval '1 hour' where id = $1", [m.id]);
    await run();
    expect(await reminders()).toHaveLength(2 * members.length); // 0 = aucun rappel
    await ok(admin.db, "admin_set_notification_settings", { p_email_on: ALL, p_reminder_hours: 24 });
  });
});
