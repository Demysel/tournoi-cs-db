// Discord : publications du site (annonces, matchs, résultats confirmés, étapes, alertes de l'administration),
// réglage des webhooks (superadmin) et état sans adresse secrète. Webhooks locaux fictifs : aucun envoi réel.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bo1, closeSql, drawAndLaunch, ko, makeAgency, makeOpenTournament, makeUser, matchesOf, ok, registerTeams, sql, uid, type User } from "./helpers";

let admin: User;
let superadmin: User;
let agency: string;
let before: unknown;
const HOOK = (n: number) => `http://127.0.0.1:9/api/webhooks/${n}/essai`; // port fermé : pg_net échoue sans rien envoyer

beforeAll(async () => {
  admin = await makeUser({ admin: true });
  superadmin = await makeUser({ superadmin: true });
  agency = await makeAgency(admin);
  before = (await sql<{ d: unknown }>("select discord d from private.app_config"))[0].d;
  // Écrit directement (la validation n'accepte que discord.com) : d'autres fichiers de tests tournent en parallèle.
  await sql("update private.app_config set discord = $1", [{ annonces: HOOK(1), matchs: HOOK(2), resultats: HOOK(3), organisation: HOOK(4) }]);
});
afterAll(async () => {
  await sql("update private.app_config set discord = $1", [before]);
  await closeSql();
});

const posts = async (channel: string, like: string) =>
  (await sql<{ content: string }>("select content from private.discord_log where channel = $1 and content like $2 order by id", [channel, `%${like}%`]))
    .map((r) => r.content);
const future = (days: number) => `${new Date(Date.now() + days * 86400_000).toISOString().slice(0, 10)}T18:30`;

describe("Discord", () => {
  it("matchs : date fixée, résultat confirmé seulement, forfait, « le match commence » une seule fois", async () => {
    const t = await makeOpenTournament(admin);
    const teams = await registerTeams(admin, t, agency, 3);
    await drawAndLaunch(admin, t, [teams.map((x) => x.teamId)]);
    const [m1, m2, m3] = await matchesOf(t, "groups");
    const name = async (id: string) => (await sql<{ n: string }>("select private.team_name($1) n", [id]))[0].n;
    const [a, b] = [await name(m1.team_a_id!), await name(m1.team_b_id!)];

    await ok(admin.db, "admin_set_match_schedule", { p_match: m1.id, p_slot_local: future(7) });
    const [sched] = await posts("matchs", `**${a}** vs **${b}**`);
    expect(sched).toMatch(/^📅 .* · BO1\nle \d{2}\/\d{2}\/\d{4} à 18:30/);

    // Score déclaré par un capitaine : non confirmé, rien de publié ; confirmé par l'adversaire : publié.
    const cap = (team: string) => teams.find((x) => x.teamId === team)!.captain;
    const res = await ok<string>(cap(m1.team_a_id!).db, "declare_result", { p_match: m1.id, p_maps: bo1(13, 9) });
    expect(await posts("resultats", `**${a}**`)).toEqual([]);
    await ok(cap(m1.team_b_id!).db, "respond_result", { p_result: res, p_confirm: true });
    expect(await posts("resultats", `**${a}**`)).toEqual([expect.stringMatching(new RegExp(`^✅ \\*\\*.+\\*\\* 13 - 9 \\*\\*.+\\*\\* · BO1 · Mirage\\nVainqueur : \\*\\*${a}\\*\\*`))]);

    // Litige : rien de publié tant que l'administration n'a pas tranché.
    await ok(cap(m2.team_a_id!).db, "open_dispute", { p_match: m2.id, p_kind: "no_show", p_reason: "Motif interne à ne pas publier" });
    expect((await sql("select 1 from private.discord_log where content like '%Motif interne%' and channel <> 'organisation'"))).toEqual([]);
    await ok(admin.db, "admin_forfeit", { p_match: m2.id, p_forfeiting_team: m2.team_b_id, p_note: "Pas de réponse" });
    expect(await posts("resultats", `l'emporte par forfait contre **${await name(m2.team_b_id!)}**`)).toHaveLength(1);

    // Heure de début atteinte : publié une fois, pas deux.
    await sql("update public.matches set status = 'scheduled', scheduled_at = now() - interval '1 minute' where id = $1", [m3.id]);
    await sql("select private.discord_cron()");
    await sql("select private.discord_cron()");
    expect(await posts("matchs", `**${await name(m3.team_a_id!)}** vs **${await name(m3.team_b_id!)}** : le match commence`)).toHaveLength(1);
  });

  it("annonces, champion, alertes de l'administration dans le salon privé ; mentions désactivées", async () => {
    const title = `Annonce ${uid()}`;
    await ok(admin.db, "admin_send_notification", { p_audience: "all", p_target: null, p_title: title, p_body: "@everyone venez" });
    expect(await posts("annonces", title)).toEqual([expect.stringContaining(`📢 **${title}**\n@everyone venez`)]);
    const [req] = await sql<{ body: string }>(
      "select convert_from(q.body, 'utf8') body from net.http_request_queue q join private.discord_log l on l.request_id = q.id where l.content like $1", [`%${title}%`]);
    if (req) expect(JSON.parse(req.body)).toMatchObject({ allowed_mentions: { parse: [] }, username: "Tournoi CS2" });

    const alert = `Alerte ${uid()}`;
    await sql("select private.notify_admins('server', $1, 'détail', '/admin/matchs')", [alert]);
    expect(await posts("organisation", alert)).toHaveLength(1);
    expect(await posts("annonces", alert)).toEqual([]);

    const t = await makeOpenTournament(admin);
    const [team] = await registerTeams(admin, t, agency, 2);
    await sql("update public.tournaments set champion_team_id = $1 where id = $2", [team.teamId, t]);
    expect(await posts("annonces", "🏆")).not.toEqual([]);
  });

  it("réglage : superadmin seulement, adresses Discord vérifiées, jamais renvoyées ni journalisées", async () => {
    const hook = "https://discord.com/api/webhooks/123456789/abc_DEF-123";
    expect(await ko(admin.db, "admin_discord_save", { p: { annonces: hook } })).toMatch(/superadmin|réservé|autoris/i);
    expect(await ko(superadmin.db, "admin_discord_save", { p: { annonces: "https://ailleurs.example.test/hook" } })).toMatch(/invalide/);
    const current = (await sql<{ d: unknown }>("select discord d from private.app_config"))[0].d;
    await ok(superadmin.db, "admin_discord_save", { p: { guild: "123456789012", name: "Serveur essai", annonces: hook, organisation: hook } });
    const status = await ok<{ guild: string; channels: string[]; log: unknown[] }>(admin.db, "admin_discord_status");
    expect(status).toMatchObject({ guild: "123456789012", channels: ["annonces", "organisation"] });
    expect(JSON.stringify(status)).not.toContain("abc_DEF");
    const [log] = await sql<{ details: unknown }>("select details from public.audit_logs where action = 'site.discord' and actor_id = $1", [superadmin.id]);
    expect(JSON.stringify(log.details)).not.toContain("abc_DEF");
    await sql("update private.app_config set discord = $1", [current]); // remis pour les autres tests
  });
});
