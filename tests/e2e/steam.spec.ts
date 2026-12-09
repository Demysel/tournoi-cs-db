// Liaison du compte Steam par l'interface : bouton du profil → connexion Steam (seulement l'adresse : on ne quitte pas le
// site) → retour signé → la base fait vérifier la signature (réponse de Steam simulée) → profil vérifié. SteamID fictif.
import { expect, test } from "@playwright/test";
import { closeSql, makeAgency, makeOpenTournament, makeTeam, makeUser, sql } from "../db/helpers";
import { login } from "./utils";

let siteBefore: string | null = null;
test.beforeAll(async () => { siteBefore = (await sql<{ s: string | null }>("select site_url s from private.app_config"))[0]?.s ?? null; });
test.afterAll(async () => {
  await sql("update private.app_config set site_url = $1", [siteBefore]);
  await closeSql();
});

test("lier son compte Steam depuis le profil", async ({ page, baseURL }) => {
  test.setTimeout(90_000);
  await sql("update private.app_config set site_url = $1", [baseURL]);
  const p = await makeUser();
  // Nouveau compte : Steam pas encore lié.
  await sql("update public.profile_private set steam_id64 = null, steam_profile_url = null, steam_verified_at = null where id = $1", [p.id]);
  await login(page, p.email);
  await page.goto("/espace/profil");

  // 1. Le bouton mène à la connexion Steam (OpenID 2.0), retour sur ce site avec un jeton à usage unique.
  // Requête vers Steam observée (la redirection n'est pas interceptable par page.route) ; Steam n'est pas joignable ici.
  const [toSteam] = await Promise.all([
    page.waitForRequest((r) => r.url().startsWith("https://steamcommunity.com/")),
    page.getByRole("link", { name: "Lier mon compte Steam" }).click(),
  ]);
  const go = new URL(toSteam.url());
  expect(go.origin + go.pathname).toBe("https://steamcommunity.com/openid/login");
  expect(go.searchParams.get("openid.mode")).toBe("checkid_setup");
  expect(go.searchParams.get("openid.realm")).toBe(baseURL);
  const back = new URL(go.searchParams.get("openid.return_to")!);
  const state = back.searchParams.get("state")!;
  expect(back.origin + back.pathname).toBe(`${baseURL}/api/steam/retour`);

  // 2. Retour de Steam ; pendant que le site attend la vérification, Steam (simulé) confirme la signature.
  const sid = `7656119${String(Math.floor(Math.random() * 1e10)).padStart(10, "0")}`;
  const claimed = `https://steamcommunity.com/openid/id/${sid}`;
  for (const [k, v] of Object.entries({
    "openid.ns": "http://specs.openid.net/auth/2.0", "openid.mode": "id_res", "openid.op_endpoint": "https://steamcommunity.com/openid/login",
    "openid.claimed_id": claimed, "openid.identity": claimed, "openid.return_to": back.href, "openid.response_nonce": "2026-12-08T10:00:00Zxyz",
    "openid.assoc_handle": "1234567890", "openid.signed": "signed,op_endpoint,claimed_id,identity,return_to,response_nonce,assoc_handle", "openid.sig": "c2ln",
  })) back.searchParams.set(k, v);
  const arrived = page.goto(back.href);
  for (let i = 0; i < 50; i++) {
    const [l] = await sql<{ request_id: number | null }>("select request_id from private.steam_links where state = $1", [state]);
    if (l?.request_id) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  const [{ id }] = await sql<{ id: number }>("insert into net._http_response (id, status_code, content, created) values ((select coalesce(max(id), 0) + 1000 from net._http_response), 200, $1, now()) returning id",
    ["ns:http://specs.openid.net/auth/2.0\nis_valid:true\n"]);
  await sql("update private.steam_links set request_id = $1 where state = $2", [id, state]);
  await arrived;

  // 3. Profil : compte lié et vérifié (plus de saisie à la main du SteamID).
  await expect(page).toHaveURL(/\/espace\/profil\?steam=ok$/);
  await expect(page.getByText("Compte Steam lié")).toBeVisible();
  await expect(page.getByText(`Steam vérifié : SteamID64 ${sid}`)).toBeVisible();
  await expect(page.getByLabel("SteamID64")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Lier un autre compte Steam" })).toBeVisible();

  // Réponse rejouée : refusée.
  await page.goto(back.href);
  await expect(page).toHaveURL(/steam=expire$/);
  await expect(page.getByText("Lien expiré ou déjà utilisé")).toBeVisible();
});

test("avatar Steam : menu et effectif de l'équipe (sinon initiales)", async ({ page }) => {
  const admin = await makeUser({ admin: true });
  const team = await makeTeam(await makeAgency(admin), 0, await makeOpenTournament(admin));
  const cap = team.captain.id;
  const av = `https://avatars.steamstatic.com/e2e${Date.now()}_full.jpg`;
  await sql("update public.profiles set avatar_url = $2 where id = $1", [cap, av]);
  // Steam n'est pas joignable d'ici : l'image est servie localement (même adresse).
  await page.route("https://avatars.steamstatic.com/**", (r) => r.fulfill({ path: "src/app/apple-icon.png", contentType: "image/png" }));
  await login(page, team.captain.email);
  await expect(page.getByRole("link", { name: "Mon espace" }).locator("img")).toHaveAttribute("src", av);
  await page.goto(`/equipes/${team.teamId}`);
  const imgs = page.locator(`img[src="${av}"]`);
  await expect(imgs).toHaveCount(2); // menu + effectif
  await expect.poll(() => imgs.last().evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0); // CSP : image chargée
  await page.screenshot({ path: "test-results/avatar-equipe.png" });
  // Coéquipier sans avatar : initiales.
  await expect(page.locator("main span[aria-hidden]").filter({ hasText: /^[A-Z0-9_]{1,2}$/i }).first()).toBeVisible();
});
