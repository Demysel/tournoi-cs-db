// Serveurs de jeu CS2 par l'interface et l'API, comme le ferait MatchZy : déclaration du serveur, attribution,
// commande de chargement, bouton « Rejoindre », configuration lue avec le jeton, événements, résultat et statistiques.
import { createServer } from "node:http";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { closeSql, drawAndLaunch, makeAgency, makeOpenTournament, makeUser, matchesOf, ok, registerTeams, sql, uid, type User } from "../db/helpers";
import { login } from "./utils";

let siteBefore: string | null = null;
// Faux DatHost (port 4010, voir playwright.config.ts) : un serveur allumé, la console accepte tout.
const datHost: { path: string; body: string; auth: string }[] = [];
let datHostPort = 0;
const fake = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    datHost.push({ path: req.url ?? "", body, auth: req.headers.authorization ?? "" });
    res.setHeader("Content-Type", "application/json");
    res.end(req.method === "GET" ? JSON.stringify([{ id: "0123456789abcdef01234567", ip: "203.0.113.10", raw_ip: "203.0.113.10",
      on: true, booting: false, ports: { game: datHostPort } }]) : "{}");
  });
});
test.beforeAll(async () => {
  siteBefore = (await sql<{ s: string | null }>("select site_url s from private.app_config"))[0]?.s ?? null;
  await new Promise<void>((ok) => fake.listen(4010, ok));
});
test.afterAll(async () => {
  await sql("update private.app_config set site_url = $1", [siteBefore]);
  fake.close();
  await closeSql();
});

async function as(browser: Browser, email: string): Promise<Page> {
  const page = await (await browser.newContext({ locale: "fr-FR", timezoneId: "Europe/Paris" })).newPage();
  await login(page, email);
  return page;
}

test("serveur MatchZy : attribution, rejoindre, configuration, événements, résultat et statistiques", async ({ browser, request, baseURL }) => {
  test.setTimeout(240_000);
  const admin = await makeUser({ admin: true });
  const agency = await makeAgency(admin);
  const tag = uid();
  const pool = Array.from({ length: 7 }, (_, i) => `S${tag}-${i + 1}`);
  for (const name of pool) await ok(admin.db, "admin_save_map", { p_id: null, p_name: name, p_pm_available: true });
  const t = await makeOpenTournament(admin, { group_format: "bo1" });
  const teams = await registerTeams(admin, t, agency, 2);
  await drawAndLaunch(admin, t);
  await ok(admin.db, "admin_update_veto_settings", { p_tournament: t, p: { veto_enabled: true, map_pool: pool } });
  await sql("update private.app_config set site_url = $1", [baseURL]);
  const [m] = await matchesOf(t, "groups");
  const caps = new Map<string, User>(teams.map((x) => [x.teamId, x.captain]));

  // Veto BO1 joué par les capitaines (premier choix restant, côté CT).
  const veto = await ok<string>(admin.db, "start_veto", { p_match: m.id });
  for (;;) {
    const [v] = await sql<{ status: string; plan: { team: string; action: string }[]; team_a: string; team_b: string }>("select * from public.vetoes where id = $1", [veto]);
    if (v.status !== "in_progress") break;
    const [{ n }] = await sql<{ n: number }>("select coalesce(max(step), 0)::int + 1 n from public.veto_actions where veto_id = $1 and step is not null", [veto]);
    const s = v.plan[n - 1];
    const who = caps.get(s.team === "A" ? v.team_a : v.team_b)!;
    if (s.action === "side") await ok(who.db, "veto_act", { p_veto: veto, p_step: n, p_side: "CT" });
    else await ok(who.db, "veto_act", { p_veto: veto, p_step: n, p_map: (await sql<{ r: string[] }>("select private.veto_remaining($1) r", [veto]))[0].r[0] });
  }
  const [{ map }] = await sql<{ map: string }>("select map from public.veto_actions where veto_id = $1 and kind = 'decider'", [veto]);
  for (const t of [m.team_a_id, m.team_b_id]) await ok(caps.get(t)!.db, "veto_validate", { p_veto: veto });

  // 1. Administration : déclaration du serveur, attribution au match, commande de chargement.
  const adm = await as(browser, admin.email);
  await adm.goto("/admin/serveurs");
  await adm.getByLabel("Nom", { exact: true }).fill(`Serveur ${tag}`);
  await adm.getByLabel("Adresse (IP ou nom d'hôte)").fill("203.0.113.10");
  const port = 27000 + Math.floor(Math.random() * 1000);
  datHostPort = port;
  await adm.getByLabel("Port du jeu").fill(String(port));
  await adm.getByLabel("Port CSTV (facultatif)").fill("27020");
  await adm.getByRole("button", { name: "Ajouter le serveur" }).click();
  await expect(adm.getByText("Serveur ajouté.")).toBeVisible();
  await expect(adm.getByText(`Serveur ${tag}`, { exact: true })).toBeVisible();

  // 0. Serveur DatHost déclaré (attribution automatique), pas encore attribué au match : score annoncé automatique, déclaration à la main repliée (secours).
  const cap0 = await as(browser, caps.get(m.team_a_id)!.email);
  await cap0.goto(`/matchs/${m.id}`);
  await expect(cap0.getByText("rien à déclarer")).toBeVisible();
  await expect(cap0.getByRole("button", { name: "Déclarer la partie" })).toBeHidden();
  await cap0.getByText("Partie jouée hors serveur (secours)").click();
  await expect(cap0.getByRole("button", { name: "Déclarer la partie" })).toBeVisible();

  await adm.goto(`/admin/matchs?match=${m.id}`);
  await adm.getByRole("combobox", { name: /^Serveur Le veto/ }).selectOption({ label: `Serveur ${tag} (203.0.113.10:${port})` });
  await adm.getByRole("button", { name: "Attribuer le serveur" }).click();
  await expect(adm.getByText("Serveur attribué.")).toBeVisible();
  const load = (await adm.locator("code", { hasText: "matchzy_loadmatch_url" }).textContent())!;
  const [, url, token] = /^matchzy_loadmatch_url "([^"]+)" "Authorization" "Bearer ([0-9a-f]{64})"$/.exec(load)!;
  expect(url).toMatch(new RegExp(`^${baseURL}/api/cs2/matchs/\\d+$`));

  // 1 bis. Chargement par le site : le faux DatHost (playwright.config.ts) reçoit la commande dans la console du serveur.
  const no = Number(url.split("/").pop());
  expect((await request.post("/api/cs2/charger", { headers: { Authorization: `Bearer ${"0".repeat(64)}` }, data: { matchid: no } })).status()).toBe(401);
  const charge = await request.post("/api/cs2/charger", { headers: { Authorization: `Bearer ${token}` }, data: { matchid: no } });
  expect(await charge.json()).toEqual({ ok: true, error: null });
  // D'abord la fin de l'ancien match éventuel (MatchZy refuse sinon de charger), puis le chargement.
  const lines = datHost.filter((c) => c.path === "/api/0.1/game-servers/0123456789abcdef01234567/console"
    && c.auth === `Basic ${Buffer.from("organisation@example.test:essai-local").toString("base64")}`).map((c) => c.body);
  const at = lines.findIndex((b) => b.includes(load));
  expect(at).toBeGreaterThan(0);
  expect(lines[at - 1]).toContain("css_endmatch");

  // 2. Capitaine : serveur réservé, puis (match lu par le serveur) bouton « Rejoindre la partie » sans mot de passe.
  const capA = caps.get(m.team_a_id)!;
  const pa = await as(browser, capA.email);
  await pa.goto(`/matchs/${m.id}`);
  await expect(pa.getByText("Serveur réservé : le match s'y charge")).toBeVisible();
  await expect(pa.getByText("CSTV")).toHaveCount(0); // réservé à l'administration
  await expect(pa.getByText("matchzy_loadmatch_url")).toHaveCount(0);
  // Option A : sur serveur, ni code de match privé ni déclaration à la main.
  await expect(pa.getByText("rien à déclarer")).toBeVisible();
  await expect(pa.getByLabel(/code du match privé/)).toHaveCount(0);
  await expect(pa.getByRole("button", { name: /Déclarer/ })).toHaveCount(0);
  // veto validé : le serveur charge les cartes, plus aucune mention de partie privée
  await expect(pa.getByText(/Le serveur de jeu chargera ces cartes/)).toBeVisible();
  await expect(pa.getByText(/partie privée/)).toHaveCount(0);

  // 3. Le serveur lit le match (mauvais jeton refusé), puis envoie ses événements.
  expect((await request.get(url, { headers: { Authorization: `Bearer ${"0".repeat(64)}` } })).status()).toBe(401);
  const cfgRes = await request.get(url, { headers: { Authorization: `Bearer ${token}` } });
  expect(cfgRes.status()).toBe(200);
  const cfg = await cfgRes.json();
  expect(cfg).toMatchObject({ num_maps: 1, maplist: [`de_${map.toLowerCase().replace(/[^a-z0-9]/g, "")}`] });
  expect(cfg.cvars.matchzy_remote_log_url).toBe(`${baseURL}/api/cs2/evenements`);
  await pa.reload();
  await expect(pa.getByRole("link", { name: "Rejoindre la partie" })).toHaveAttribute("href", `steam://run/730//+connect%20203.0.113.10:${port}`);
  await expect(pa.getByText(`connect 203.0.113.10:${port}`, { exact: true })).toBeVisible();

  const sid = async (team: string) => (await sql<{ s: string }>("select pp.steam_id64 s from public.team_members tm join public.profile_private pp on pp.id = tm.profile_id where tm.team_id = $1", [team])).map((x) => x.s);
  const pl = (ids: string[], kills: number) => ids.map((steamid) => ({ steamid, name: "x", stats: { kills, deaths: 9, assists: 2, damage: 1900, headshot_kills: 6, rounds_played: 19, mvp: 1 } }));
  const post = (body: object, tok = token) => request.post(cfg.cvars.matchzy_remote_log_url, { headers: { Authorization: `Bearer ${tok}` }, data: { matchid: cfg.matchid, ...body } });
  expect((await post({ event: "going_live" }, "f".repeat(64))).status()).toBe(401);
  expect((await post({ event: "going_live", map_number: 0 })).status()).toBe(200);
  expect((await post({ event: "map_result", map_number: 0, team1: { score: 13, starting_side: "ct", players: pl(await sid(m.team_a_id), 18) },
    team2: { score: 9, starting_side: "t", players: pl(await sid(m.team_b_id), 11) }, winner: { side: "ct", team: "team1" } })).status()).toBe(200);
  expect((await post({ event: "series_end", team1_series_score: 1, team2_series_score: 0, winner: { side: "ct", team: "team1" } })).status()).toBe(200);

  // 4. Résultat enregistré ; statistiques publiques (visiteur non connecté).
  const visitor = await (await browser.newContext({ locale: "fr-FR" })).newPage();
  await visitor.goto(`/matchs/${m.id}`);
  await expect(visitor.getByRole("heading", { name: "Statistiques des joueurs" })).toBeVisible();
  await expect(visitor.getByRole("table")).toContainText(map);
  await expect(visitor.getByRole("table").getByRole("row")).toHaveCount(1 + 10);
  await pa.reload();
  await expect(pa.getByText("transmis par le serveur de jeu")).toBeVisible();
  await expect(pa.getByRole("link", { name: "Rejoindre la partie" })).toHaveCount(0);
});
