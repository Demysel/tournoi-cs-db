// Serveurs de jeu CS2 par l'interface et l'API, comme le ferait MatchZy : déclaration du serveur, attribution,
// commande de chargement, bouton « Rejoindre », configuration lue avec le jeton, événements, résultat et statistiques.
import { expect, test, type Browser, type Page } from "@playwright/test";
import { closeSql, drawAndLaunch, makeAgency, makeOpenTournament, makeUser, matchesOf, ok, registerTeams, sql, uid, type User } from "../db/helpers";
import { login } from "./utils";

let siteBefore: string | null = null;
test.beforeAll(async () => { siteBefore = (await sql<{ s: string | null }>("select site_url s from private.app_config"))[0]?.s ?? null; });
test.afterAll(async () => { await sql("update private.app_config set site_url = $1", [siteBefore]); await closeSql(); });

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

  // 1. Administration : déclaration du serveur, attribution au match, commande de chargement.
  const adm = await as(browser, admin.email);
  await adm.goto("/admin/serveurs");
  await adm.getByLabel("Nom", { exact: true }).fill(`Serveur ${tag}`);
  await adm.getByLabel("Adresse (IP ou nom d'hôte)").fill("203.0.113.10");
  const port = 27000 + Math.floor(Math.random() * 1000);
  await adm.getByLabel("Port du jeu").fill(String(port));
  await adm.getByLabel("Port CSTV (facultatif)").fill("27020");
  await adm.getByRole("button", { name: "Ajouter le serveur" }).click();
  await expect(adm.getByText("Serveur ajouté.")).toBeVisible();
  await expect(adm.getByText(`Serveur ${tag}`, { exact: true })).toBeVisible();

  await adm.goto(`/admin/matchs?match=${m.id}`);
  await adm.getByRole("combobox", { name: /^Serveur Le veto/ }).selectOption({ label: `Serveur ${tag} (203.0.113.10:${port})` });
  await adm.getByRole("button", { name: "Attribuer le serveur" }).click();
  await expect(adm.getByText("Serveur attribué : collez la commande dans sa console.")).toBeVisible();
  const load = await adm.locator("code", { hasText: "matchzy_loadmatch_url" }).innerText();
  const [, url, token] = /^matchzy_loadmatch_url "([^"]+)" "Authorization" "Bearer ([0-9a-f]{64})"$/.exec(load)!;
  expect(url).toMatch(new RegExp(`^${baseURL}/api/cs2/matchs/\\d+$`));

  // 2. Capitaine : bouton « Rejoindre la partie » (steam://) et commande de console.
  const capA = caps.get(m.team_a_id)!;
  const pa = await as(browser, capA.email);
  await pa.goto(`/matchs/${m.id}`);
  const join = pa.getByRole("link", { name: "Rejoindre la partie" });
  await expect(join).toHaveAttribute("href", new RegExp(`^steam://connect/203\\.0\\.113\\.10:${port}/[0-9a-f]{10}$`));
  await expect(pa.getByText(`connect 203.0.113.10:${port}; password`)).toBeVisible();
  await expect(pa.getByText("CSTV")).toHaveCount(0); // réservé à l'administration
  await expect(pa.getByText("matchzy_loadmatch_url")).toHaveCount(0);

  // 3. Le serveur lit le match (mauvais jeton refusé), puis envoie ses événements.
  expect((await request.get(url, { headers: { Authorization: `Bearer ${"0".repeat(64)}` } })).status()).toBe(401);
  const cfgRes = await request.get(url, { headers: { Authorization: `Bearer ${token}` } });
  expect(cfgRes.status()).toBe(200);
  const cfg = await cfgRes.json();
  expect(cfg).toMatchObject({ num_maps: 1, maplist: [`de_${map.toLowerCase().replace(/[^a-z0-9]/g, "")}`] });
  expect(cfg.cvars.matchzy_remote_log_url).toBe(`${baseURL}/api/cs2/evenements`);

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

test("jeton Hetzner et jetons Steam saisis par le super-administrateur, jamais réaffichés", async ({ browser }) => {
  const boss = await makeUser({ superadmin: true });
  const page = await as(browser, boss.email);
  await page.goto("/admin/serveurs");
  await expect(page.getByText("Absent", { exact: true })).toBeVisible();
  const token = "Zz9".repeat(21) + "q"; // fictif
  await page.getByLabel("Jeton API Hetzner").fill(token);
  await page.getByRole("button", { name: "Enregistrer le jeton" }).click();
  await expect(page.getByText("Jeton enregistré dans le coffre.")).toBeVisible();
  await page.getByLabel("Jetons Steam, un par ligne").fill("0123456789ABCDEF0123456789ABCDEF\nAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA");
  await page.getByRole("button", { name: "Enregistrer les jetons" }).click();
  await expect(page.getByText("Jetons enregistrés dans le coffre.")).toBeVisible();
  await page.reload();
  await expect(page.getByText("Enregistré dans le coffre")).toBeVisible();
  await expect(page.getByText("2 enregistrés")).toBeVisible();
  expect(await page.content()).not.toContain(token);
  await sql("delete from vault.secrets where name in ('hetzner_api_token', 'steam_gslt_tokens')");
});
