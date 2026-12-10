// Discord : publications du site (annonces, matchs, résultats confirmés, étapes, alertes de l'administration),
// réglage des webhooks (superadmin) et état sans adresse secrète. Webhooks locaux fictifs : aucun envoi réel.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { anon, bo1, closeSql, drawAndLaunch, ko, makeAgency, makeOpenTournament, makeUser, matchesOf, ok, registerTeams, sql, uid, type User } from "./helpers";

let admin: User;
let superadmin: User;
let agency: string;
let before: unknown;
const GUILD = "900000000000000001";
const HOOK = (n: number) => `http://127.0.0.1:9/api/webhooks/${n}/essai`; // port fermé : pg_net échoue sans rien envoyer

beforeAll(async () => {
  admin = await makeUser({ admin: true });
  superadmin = await makeUser({ superadmin: true });
  agency = await makeAgency(admin);
  before = (await sql<{ d: unknown }>("select discord d from private.app_config"))[0].d;
  // Écrit directement (la validation n'accepte que discord.com) : d'autres fichiers de tests tournent en parallèle.
  await sql("update private.app_config set discord = $1", [{ guild: GUILD, annonces: HOOK(1), matchs: HOOK(2), resultats: HOOK(3), organisation: HOOK(4) }]);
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
    const [sched] = await posts("matchs", `## ${a} vs ${b}`);
    expect(sched).toMatch(/^MATCH PROGRAMMÉ · BO1\n## .+ vs .+\n-# .+ vs .+\n\*\*<t:\d+:F>\*\*\n-# <t:\d+:R>/);

    // Score déclaré par un capitaine : non confirmé, rien de publié ; confirmé par l'adversaire : publié.
    const cap = (team: string) => teams.find((x) => x.teamId === team)!.captain;
    const res = await ok<string>(cap(m1.team_a_id!).db, "declare_result", { p_match: m1.id, p_maps: bo1(13, 9) });
    expect(await posts("resultats", `## ${a}`)).toEqual([]);
    await ok(cap(m1.team_b_id!).db, "respond_result", { p_result: res, p_confirm: true });
    const [result] = await posts("resultats", `## ${a}`);
    expect(result).toMatch(new RegExp(`^RÉSULTAT · BO1\\n## .+  13 – 9  .+\\n-# .+ vs .+\\n\\*\\*${a}\\*\\* l'emporte`));
    expect(result).toContain(`\n\`\`\`\nMirage    13 – 9   ${a}\n\`\`\``); // tableau des scores

    // Litige : rien de publié tant que l'administration n'a pas tranché.
    await ok(cap(m2.team_a_id!).db, "open_dispute", { p_match: m2.id, p_kind: "no_show", p_reason: "Motif interne à ne pas publier" });
    expect((await sql("select 1 from private.discord_log where content like '%Motif interne%' and channel <> 'organisation'"))).toEqual([]);
    await ok(admin.db, "admin_forfeit", { p_match: m2.id, p_forfeiting_team: m2.team_b_id, p_note: "Pas de réponse" });
    expect(await posts("resultats", `l'emporte par forfait\ncontre **${await name(m2.team_b_id!)}**`)).toHaveLength(1);

    // Heure de début atteinte : publié une fois, pas deux.
    await sql("update public.matches set status = 'scheduled', scheduled_at = now() - interval '1 minute' where id = $1", [m3.id]);
    await sql("select private.discord_cron()");
    await sql("select private.discord_cron()");
    const head3 = `## ${await name(m3.team_a_id!)} vs ${await name(m3.team_b_id!)}\n`;
    expect((await posts("matchs", "Le match commence")).filter((x) => x.includes(head3))).toHaveLength(1);
  });

  it("annonces, champion, alertes de l'administration dans le salon privé ; mentions désactivées", async () => {
    const title = `Annonce ${uid()}`;
    await ok(admin.db, "admin_send_notification", { p_audience: "all", p_target: null, p_title: title, p_body: "@everyone venez" });
    expect(await posts("annonces", title)).toEqual([expect.stringContaining(`ANNONCE\n## ${title}\n@everyone venez`)]);
    const [req] = await sql<{ body: string }>(
      "select convert_from(q.body, 'utf8') body from net.http_request_queue q join private.discord_log l on l.request_id = q.id where l.content like $1", [`%${title}%`]);
    if (req) expect(JSON.parse(req.body)).toMatchObject({ allowed_mentions: { parse: [] }, username: "Tournoi CS2",
      embeds: [{ color: 0xffb020, author: { name: "ANNONCE" }, description: expect.stringContaining(`## ${title}`) }] });

    const alert = `Alerte ${uid()}`;
    await sql("select private.notify_admins('server', $1, 'détail', '/admin/matchs')", [alert]);
    expect(await posts("organisation", alert)).toHaveLength(1);
    expect(await posts("annonces", alert)).toEqual([]);

    const t = await makeOpenTournament(admin);
    const [team] = await registerTeams(admin, t, agency, 2);
    await sql("update public.tournaments set champion_team_id = $1 where id = $2", [team.teamId, t]);
    expect(await posts("annonces", "🏆")).not.toEqual([]);
  });

  it("salon d'équipe : date, début, veto et serveur prêt (connect) ; jamais les litiges ; adresse du webhook jamais renvoyée", async () => {
    const t = await makeOpenTournament(admin);
    const teams = await registerTeams(admin, t, agency, 2);
    await drawAndLaunch(admin, t, [teams.map((x) => x.teamId)]);
    const [m] = await matchesOf(t, "groups");
    const [A, B] = [m.team_a_id!, m.team_b_id!];
    await sql("insert into private.discord_objects (key, discord_id, data) values ($1, '500000000000000101', $3), ($2, '500000000000000102', $4)",
      [`hook:team:${A}`, `hook:team:${B}`, { c: "1", url: HOOK(5) }, { c: "2", url: HOOK(6) }]);
    const team = (id: string) => `hook:team:${id}`;

    await ok(admin.db, "admin_set_match_schedule", { p_match: m.id, p_slot_local: future(5) });
    expect(await posts(team(A), "MATCH PROGRAMMÉ")).toHaveLength(1);
    expect(await posts(team(B), "MATCH PROGRAMMÉ")).toHaveLength(1);

    await sql("select private.notify_team($1, true, 'dispute', 'Litige interne', 'à ne pas publier', '/x', $2)", [A, m.id]);
    await sql("select private.notify_team($1, false, 'groups', 'Les poules sont publiées', 'Poule A', '/tournoi')", [A]);
    expect(await posts(team(A), "Litige interne")).toEqual([]);
    expect(await posts(team(A), "Les poules sont publiées")).toEqual([expect.stringContaining("Poule A")]);
    expect(await sql("select 1 from public.notifications where team_id = $1 and title = 'Litige interne'", [A])).not.toEqual([]); // site inchangé

    const [{ id: gs }] = await sql<{ id: string }>("insert into public.game_servers (label, host, port) values ('Essai', $1, 27015) returning id", [`srv-${uid().slice(0, 8)}.example.test`]);
    await sql("insert into private.match_servers (match_id, server_id, loaded_at) values ($1, $2, now())", [m.id, gs]);
    await sql("select private.notify_team($1, false, 'match_ready', 'Serveur prêt : rejoignez la partie', 'Le serveur attend', '/matchs/x', $2)", [B, m.id]);
    expect(await posts(team(B), "Serveur prêt")).toEqual([expect.stringMatching(/^SERVEUR PRÊT · .+\n## Serveur prêt[^]*Dans la console de CS2 :\n```\nconnect srv-.+\.example\.test:27015\n```/)]);

    // Rappel 30 minutes avant : salon de chaque équipe seulement, rôle de l'équipe mentionné, une fois par horaire.
    await sql("insert into private.discord_objects (key, discord_id) values ($1, '500000000000000201')", [`role:team:${A}`]);
    await sql("update public.matches set scheduled_at = now() + interval '20 minutes' where id = $1", [m.id]);
    await sql("select private.discord_cron()");
    await sql("select private.discord_cron()");
    expect(await posts(team(A), "RAPPEL")).toEqual([expect.stringMatching(/^<@&500000000000000201>\nRAPPEL · BO1\n## Contre .+ <t:\d+:R>\n-# .+\nDébut à \*\*<t:\d+:t>\*\*/)]);
    expect(await posts(team(B), "RAPPEL")).toEqual([expect.stringMatching(/^RAPPEL · BO1\n## Contre /)]); // rôle inconnu : sans mention
    expect(await posts("matchs", "RAPPEL")).toEqual([]);
    expect(await posts(team(A), "prévoyez le temps")).toEqual([]); // BO1 : pas de mention du BO
    await sql("update public.matches set format = 'bo3', scheduled_at = now() + interval '25 minutes' where id = $1", [m.id]); // reprogrammé : nouveau rappel
    await sql("select private.discord_cron()");
    expect(await posts(team(A), "RAPPEL")).toHaveLength(2);
    expect(await posts(team(A), "prévoyez le temps")).toEqual([expect.stringMatching(/\*\*BO3\*\* : les cartes s'enchaînent, prévoyez le temps de jouer tout le BO \(jusqu'à 3 cartes\)/)]);
    await sql("delete from private.discord_objects where key = $1", [`role:team:${A}`]);

    await sql("update public.matches set scheduled_at = now() - interval '1 minute' where id = $1", [m.id]);
    await sql("select private.discord_cron()");
    expect(await posts(team(A), "Le match commence")).toHaveLength(1);

    // État de synchronisation : adresse retirée ; enregistrement sans adresse : adresse gardée.
    await sql("update private.app_config set discord_sync_started = null");
    const st = await ok<{ objects: Record<string, { id: string; data: Record<string, unknown> }> }>(admin.db, "discord_sync_state", { p_token: null });
    expect(st.objects[team(A)]).toEqual({ id: "500000000000000101", data: { c: "1" } });
    expect(JSON.stringify(st)).not.toContain("api/webhooks");
    await ok(admin.db, "discord_sync_save", { p_token: null, p_objects: st.objects, p_members: null, p_dirty: null, p_error: null });
    expect((await sql<{ u: string }>("select data ->> 'url' u from private.discord_objects where key = $1", [team(A)]))[0].u).toBe(HOOK(5));
    await sql("delete from private.discord_objects where key like 'hook:team:%'");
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

/** Réponse simulée de Discord à « à qui appartient ce jeton ? » (la vraie requête ne part pas d'ici). */
async function discordSays(state: string, status: number, content: string) {
  const [{ id }] = await sql<{ id: number }>("insert into net._http_response (id, status_code, content, created) values (-floor(random() * 1e12)::bigint - 1, $1, $2, now()) returning id", [status, content]);
  await sql("update private.discord_links set request_id = $1 where state = $2", [id, state]);
}
const fakeId = () => `1${String(Math.floor(Math.random() * 1e17)).padStart(17, "0")}`;
async function link(u: User, id = fakeId()) {
  const { state } = await ok<{ state: string }>(u.db, "discord_link_begin");
  expect(await ok(u.db, "discord_link_check", { p_state: state, p_token: "jeton-acces-essai" })).toBeNull();
  await discordSays(state, 200, JSON.stringify({ id, username: "essai_discord" }));
  return { state, id, result: await ok<string>(u.db, "discord_link_finish", { p_state: state }) };
}

describe("Discord : liaison des comptes et synchronisation", () => {
  let siteBefore: string | null;
  beforeAll(async () => {
    siteBefore = (await sql<{ s: string | null }>("select site_url s from private.app_config"))[0].s;
    await sql("update private.app_config set site_url = 'https://tournoi.example.test', discord_sync_started = null");
  });
  afterAll(async () => { await sql("update private.app_config set site_url = $1, discord_sync_started = null, discord_dirty = null", [siteBefore]); });

  it("liaison : confirmée par Discord, compte déjà pris refusé, jeton refusé, déliaison ; journal", async () => {
    const p = await makeUser();
    const { id, result } = await link(p);
    expect(result).toBe("ok");
    expect((await sql("select discord_id, discord_name from public.profile_private where id = $1", [p.id]))[0]).toEqual({ discord_id: id, discord_name: "essai_discord" });
    expect(await sql("select 1 from public.audit_logs where action = 'player.discord_link' and entity_id = $1", [p.id])).toHaveLength(1);

    const other = await makeUser();
    expect((await link(other, id)).result).toBe("pris");
    const { state } = await ok<{ state: string }>(other.db, "discord_link_begin");
    expect(await ok(p.db, "discord_link_check", { p_state: state, p_token: "jeton-acces-essai" })).toBe("expire"); // jeton d'un autre joueur
    await ok(other.db, "discord_link_check", { p_state: state, p_token: "jeton-acces-essai" });
    expect(await ok(other.db, "discord_link_finish", { p_state: state })).toBe("attente");
    await discordSays(state, 401, '{"message": "401: Unauthorized"}');
    expect(await ok(other.db, "discord_link_finish", { p_state: state })).toBe("refuse");
    expect(await ko(anon(), "discord_link_begin")).toBeTruthy();

    await ok(p.db, "discord_unlink");
    expect((await sql("select discord_id from public.profile_private where id = $1", [p.id]))[0].discord_id).toBeNull();
  });

  it("état voulu : jeton ou administrateur seulement ; équipes actives, rôles et pseudo ; une synchronisation à la fois ; joueur délié à nettoyer", async () => {
    const t = await makeOpenTournament(admin);
    const [team] = await registerTeams(admin, t, agency, 2);
    const cap = team.captain;
    const { id } = await link(cap);
    const [{ token, dirty }] = await sql<{ token: string; dirty: string | null }>("select discord_sync_token token, discord_dirty dirty from private.app_config");
    expect(dirty).not.toBeNull(); // liaison = changement à reporter

    expect(await ok(anon(), "discord_sync_state", { p_token: null })).toBeNull();
    expect(await ok(anon(), "discord_sync_state", { p_token: "0".repeat(64) })).toBeNull();
    expect(await ok(cap.db, "discord_sync_state", { p_token: null })).toBeNull();
    await sql("update public.profiles set agency_id = $1 where id = $2", [agency, cap.id]); // agence propre du joueur → rôle d'agence
    type St = { guild: string; dirty: string; teams: { id: string; name: string }[]; agencies: { id: string; name: string }[];
      members: { p: string; d: string; nick: string; captain: boolean; teams: string[]; agency: string | null }[]; gone: { p: string }[] };
    const st = await ok<St>(anon(), "discord_sync_state", { p_token: token });
    expect(st.agencies.map((x) => x.id)).toContain(agency);
    expect(st.members.find((m) => m.p === cap.id)?.agency).toBe(agency);
    expect(st.guild).toBe(GUILD);
    const [{ name, steam_name }] = await sql<{ name: string; steam_name: string }>("select t.name, p.steam_name from public.teams t, public.profiles p where t.id = $1 and p.id = $2", [team.teamId, cap.id]);
    expect(st.teams).toContainEqual({ id: team.teamId, name });
    expect(st.members.find((m) => m.p === cap.id)).toMatchObject({ d: id, captain: true, teams: [team.teamId], nick: `${steam_name} [${name}]`.length <= 32 ? `${steam_name} [${name}]` : expect.stringMatching(/ \[.+\]$/) });
    expect(await ok(admin.db, "discord_sync_state", { p_token: null })).toEqual({ busy: true }); // déjà en cours

    // Enregistrement : objets gardés, changement soldé, verrou levé ; rôles du joueur prévus pour sa prochaine liaison.
    await ok(anon(), "discord_sync_save", { p_token: token, p_objects: { "role:joueur": { id: "500000000000000001" }, [`role:team:${team.teamId}`]: { id: "500000000000000002" } },
      p_members: [{ p: cap.id, d: id }], p_dirty: st.dirty, p_error: null });
    expect((await sql("select discord_dirty, discord_sync_started from private.app_config"))[0]).toEqual({ discord_dirty: null, discord_sync_started: null });
    const plan = await ok<{ guild: string; discord_id: string; roles: string[]; managed: string[] }>(cap.db, "discord_member_plan");
    expect(plan).toMatchObject({ guild: GUILD, discord_id: id });
    expect(plan.roles.sort()).toEqual(["500000000000000001", "500000000000000002"]);

    // Renommer l'équipe : changement à reporter ; délier : le joueur passe dans « à nettoyer ».
    await sql("update public.teams set name = $1 where id = $2", [`Renommée ${uid()}`, team.teamId]);
    expect((await sql<{ d: string | null }>("select discord_dirty d from private.app_config"))[0].d).not.toBeNull();
    await ok(cap.db, "discord_unlink");
    const st2 = await ok<St>(admin.db, "discord_sync_state", { p_token: null });
    expect(st2.gone).toContainEqual({ p: cap.id, d: id });
    expect(st2.members.some((m) => m.p === cap.id)).toBe(false);
    await ok(admin.db, "discord_sync_save", { p_token: null, p_objects: null, p_members: null, p_dirty: null, p_error: "essai d'erreur" });
    expect((await sql("select discord_sync_error e, discord_dirty is not null d from private.app_config"))[0]).toEqual({ e: "essai d'erreur", d: true });
    expect(await ko(cap.db, "discord_sync_save", { p_token: null, p_objects: {}, p_members: [], p_dirty: null, p_error: null })).toMatch(/refusé/);
  });

  it("tâche planifiée : appelle la synchronisation du site après un changement, pas plus d'une fois toutes les 2 minutes", async () => {
    await sql("update private.app_config set discord_dirty = now(), discord_sync_sent = null, discord_sync_started = null");
    await sql("select private.discord_cron()");
    await sql("select private.discord_cron()");
    const sent = await sql<{ url: string }>("select url from net.http_request_queue where url = 'https://tournoi.example.test/api/discord/sync'");
    const [{ s }] = await sql<{ s: string | null }>("select discord_sync_sent s from private.app_config");
    expect(s).not.toBeNull();
    expect(sent.length).toBeLessThanOrEqual(1); // déjà parti ou en file : une seule fois
    await sql("update private.app_config set discord_dirty = null");
  });

  it("accueil des arrivants : jeton seulement, salons et message du robot, repère et message enregistrés, appel chaque minute", async () => {
    const [{ token }] = await sql<{ token: string }>("select discord_sync_token token from private.app_config");
    const cap = await makeUser();
    expect(await ok(anon(), "discord_welcome_state", { p_token: "0".repeat(64) })).toBeNull();
    expect(await ok(admin.db, "discord_welcome_state", { p_token: null })).toBeNull(); // la tâche seulement, pas l'administration
    expect(await ko(cap.db, "discord_welcome_save", { p_token: null, p_since: null, p_msg: null, p_data: null, p_error: null })).toMatch(/refusé/);

    await sql("update private.app_config set discord_sync_started = null, discord_dirty = null, discord_welcome_since = null");
    await ok(anon(), "discord_sync_save", { p_token: token, p_objects: { "ch:bienvenue": { id: "500000000000000101" }, "role:joueur": { id: "500000000000000102" } },
      p_members: null, p_dirty: null, p_error: null });
    type W = { guild: string; since: string | null; objects: Record<string, { id: string }> };
    const st = await ok<W>(anon(), "discord_welcome_state", { p_token: token });
    expect(st).toMatchObject({ guild: GUILD, since: null });
    expect(Object.keys(st.objects)).toEqual(["ch:bienvenue"]); // ni rôles ni webhooks

    await ok(anon(), "discord_welcome_save", { p_token: token, p_since: "2026-12-10T19:05:00+00:00", p_msg: "500000000000000103",
      p_data: { c: "500000000000000101", h: "1" }, p_error: null });
    const st2 = await ok<W>(anon(), "discord_welcome_state", { p_token: token });
    expect(Date.parse(st2.since!)).toBe(Date.parse("2026-12-10T19:05:00Z"));
    expect(st2.objects["msg:bienvenue"]).toEqual({ id: "500000000000000103", data: { c: "500000000000000101", h: "1" } });
    await ok(anon(), "discord_welcome_save", { p_token: token, p_since: null, p_msg: null, p_data: null, p_error: "intention absente" });
    expect((await sql("select discord_welcome_error e, discord_welcome_since is not null s from private.app_config"))[0]).toEqual({ e: "intention absente", s: true });
    expect(await ok(admin.db, "admin_discord_status")).toMatchObject({ welcome_error: "intention absente" });

    // Tâche planifiée : appelle l'accueil quand aucune synchronisation n'est en attente ; occupé pendant une synchronisation.
    await sql("select private.discord_cron()");
    expect((await sql("select 1 from net.http_request_queue where url = 'https://tournoi.example.test/api/discord/accueil'")).length).toBeGreaterThan(0);
    await sql("update private.app_config set discord_sync_started = now()");
    expect(await ok(anon(), "discord_welcome_state", { p_token: token })).toEqual({ busy: true });
    await sql("update private.app_config set discord_sync_started = null, discord_welcome_error = null");
  });
});
