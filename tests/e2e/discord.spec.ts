// Discord par l'interface, contre un faux Discord local (port 4011, voir playwright.config.ts) :
// configuration complète par le superadmin, liaison d'un compte joueur, synchronisation, boutons signés (tickets).
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import type { Server } from "node:http";
import { expect, test } from "@playwright/test";
import { FakeDiscord } from "../../src/lib/discord-fake";
import { closeSql, makeAgency, makeOpenTournament, makeUser, registerTeams, sql, type User } from "../db/helpers";
import { login } from "./utils";

test.describe.configure({ mode: "serial" }); // les tests suivants utilisent le serveur construit par le premier
const fake = new FakeDiscord();
let server: Server;
let privateKey: KeyObject;
let before: { discord: unknown; site_url: string | null };
let admin: User;

test.beforeAll(async () => {
  const keys = generateKeyPairSync("ed25519");
  privateKey = keys.privateKey;
  fake.verifyKey = (keys.publicKey.export({ format: "der", type: "spki" }) as Buffer).subarray(12).toString("hex");
  server = await fake.listen(4011);
  [before] = await sql<typeof before>("select discord, site_url from private.app_config");
  admin = await makeUser({ superadmin: true });
});
test.afterAll(async () => {
  server.close();
  await sql("update private.app_config set discord = $1, site_url = $2, discord_dirty = null, discord_sync_started = null", [before.discord, before.site_url]);
  await sql("delete from private.discord_objects where true");
  await sql("delete from private.discord_members where true");
  await closeSql();
});

test("le superadmin construit le serveur en un clic ; un admin ne peut pas", async ({ page, baseURL }) => {
  await sql("update private.app_config set site_url = $1", [baseURL]);
  const simple = await makeUser({ admin: true });
  await login(page, simple.email);
  await page.goto("/admin/discord");
  await expect(page.getByText("Jeton présent")).toBeVisible();
  await expect(page.getByText("Secret présent")).toBeVisible();
  await expect(page.getByRole("button", { name: "Configurer le serveur" })).toHaveCount(0);
  await page.context().clearCookies();

  await login(page, admin.email);
  await page.goto("/admin/discord");
  await expect(page.getByText(`${baseURL}/api/discord/retour`)).toBeVisible(); // adresse de retour à déclarer chez Discord
  await expect(page.getByRole("link", { name: "Ajouter le robot à mon serveur Discord" }))
    .toHaveAttribute("href", "https://discord.com/oauth2/authorize?client_id=700000000000000001&scope=bot&permissions=378899909649");
  await page.getByRole("button", { name: "Configurer le serveur" }).click();
  // Adresse du site en http (essai local) : boutons de ticket non branchés, tout le reste en place.
  await expect(page.getByText("Serveur Discord configuré. Les boutons de ticket")).toBeVisible();
  await expect(page.getByText("Reliée à « Serveur essai »")).toBeVisible();
  await expect(page.getByText("Message Content Intent").first()).toBeVisible();

  for (const n of ["bienvenue", "règlement", "annonces", "matchs", "résultats", "général", "aide", "stream", "organisation", "🎫 Tickets"]) {
    expect(fake.channels.some((c) => c.name === n), n).toBe(true);
  }
  const pub = ["annonces", "matchs", "résultats", "organisation"].map((n) => `/channels/${fake.channels.find((c) => c.name === n)!.id}/webhooks`);
  expect(fake.calls.filter((c) => c.method === "POST" && pub.includes(c.path))).toHaveLength(4); // (plus un par salon d'équipe)
  expect(fake.calls.every((c) => !c.path.includes("/applications/@me") || c.method === "GET")).toBe(true);
  const [{ d }] = await sql<{ d: Record<string, string> }>("select discord d from private.app_config");
  expect(d).toMatchObject({ guild: fake.guild, organisation: expect.stringMatching(/^https:\/\/discord\.com\/api\/webhooks\/\d+\/jeton\d+$/) });
  expect(await page.content()).not.toContain("api/webhooks");

  // Relancé : rien n'est dupliqué.
  const channels = fake.channels.length;
  await page.getByText("Mise en place (une seule fois)").click(); // replié une fois relié
  await page.getByRole("button", { name: "Configurer le serveur" }).click();
  await expect(page.getByText("Serveur Discord configuré")).toBeVisible();
  expect(fake.channels.length).toBe(channels);
});

test("un joueur lie son compte Discord : ajouté au serveur avec ses rôles, son équipe et son pseudo", async ({ page, baseURL }) => {
  test.setTimeout(90_000);
  const t = await makeOpenTournament(admin);
  const [team] = await registerTeams(admin, t, await makeAgency(admin), 2);
  const cap = team.captain;
  await login(page, cap.email);
  await page.goto("/espace/profil");
  const [toDiscord] = await Promise.all([
    page.waitForRequest((r) => r.url().startsWith("https://discord.com/oauth2/authorize")),
    page.getByRole("link", { name: "Lier mon compte Discord" }).click(),
  ]);
  const go = new URL(toDiscord.url());
  expect(go.searchParams.get("scope")).toBe("identify guilds.join");
  expect(go.searchParams.get("redirect_uri")).toBe(`${baseURL}/api/discord/retour`);
  const state = go.searchParams.get("state")!;

  // Retour de Discord ; pendant que le site attend, Discord (simulé) confirme à qui appartient le jeton.
  const discordId = `1${String(Math.floor(Math.random() * 1e17)).padStart(17, "0")}`; // fictif, différent à chaque essai
  const arrived = page.goto(`${baseURL}/api/discord/retour?code=code-essai&state=${state}`);
  for (let i = 0; i < 50; i++) {
    const [l] = await sql<{ request_id: number | null }>("select request_id from private.discord_links where state = $1", [state]);
    if (l?.request_id) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  const [{ id }] = await sql<{ id: number }>("insert into net._http_response (id, status_code, content, created) values (-floor(random() * 1e12)::bigint - 1, 200, $1, now()) returning id",
    [JSON.stringify({ id: discordId, username: "capitaine_essai" })]);
  await sql("update private.discord_links set request_id = $1 where state = $2", [id, state]);
  await arrived;
  await expect(page).toHaveURL(/\/espace\/profil\?discord=ok$/);
  await expect(page.getByText("Compte Discord lié")).toBeVisible();
  await expect(page.getByText("capitaine_essai")).toBeVisible();
  expect(fake.calls.some((c) => c.path === "/oauth2/token")).toBe(true);
  expect(fake.members.has(discordId)).toBe(true);

  // Synchronisation (bouton de l'administration) : salon et rôle de l'équipe, pseudo « Pseudo [Équipe] ».
  await page.context().clearCookies();
  await login(page, admin.email);
  await page.goto("/admin/discord");
  await page.getByRole("button", { name: "Synchroniser maintenant" }).click();
  await expect(page.getByText("Synchronisation terminée.")).toBeVisible();
  const [{ name, steam_name }] = await sql<{ name: string; steam_name: string }>("select t.name, p.steam_name from public.teams t, public.profiles p where t.id = $1 and p.id = $2", [team.teamId, cap.id]);
  const teamRole = fake.roles.find((r) => r.name === name)!;
  expect(fake.members.get(discordId)!.roles).toEqual(expect.arrayContaining([teamRole.id, fake.roles.find((r) => r.name === "Capitaine")!.id]));
  expect(fake.members.get(discordId)!.nick).toBe(`${steam_name.slice(0, 29 - Math.min(name.length, 20))} [${name.slice(0, 20)}]`);
  expect(fake.channels.some((c) => c.name === name)).toBe(true); // vocal de l'équipe
});

test("boutons Discord : signature vérifiée, ticket privé ouvert", async ({ request }) => {
  const signed = (body: object, key = privateKey) => {
    const raw = JSON.stringify(body), ts = String(Math.floor(Date.now() / 1000));
    return { data: raw, headers: { "Content-Type": "application/json", "X-Signature-Timestamp": ts, "X-Signature-Ed25519": sign(null, Buffer.from(ts + raw), key).toString("hex") } };
  };
  expect((await request.post("/api/discord/interactions", signed({ type: 1 }, generateKeyPairSync("ed25519").privateKey))).status()).toBe(401);
  const ping = await request.post("/api/discord/interactions", signed({ type: 1 }));
  expect(await ping.json()).toEqual({ type: 1 });
  // Réponse « en cours » immédiate (délai de 3 s de Discord), puis le vrai message à sa place.
  const open = await request.post("/api/discord/interactions", signed({ type: 3, token: "jeton-ouvrir", guild_id: fake.guild, data: { custom_id: "ticket:ouvrir" },
    member: { user: { id: "100000000000000888", username: "membre" }, roles: [] } }));
  expect(await open.json()).toEqual({ type: 5, data: { flags: 64 } });
  await expect.poll(() => fake.originals.get("jeton-ouvrir")?.content).toMatch(/^Ticket ouvert : <#\d+>$/);
  const ticket = fake.channels.find((c) => c.name === "ticket-membre")!;
  // Fermeture : réponse immédiate, puis ticket recopié dans un fil de #archives-tickets et salon supprimé.
  const close = await request.post("/api/discord/interactions", signed({ type: 3, token: "jeton-fermer", guild_id: fake.guild, channel_id: ticket.id, data: { custom_id: "ticket:fermer" },
    member: { user: { id: "100000000000000888", username: "membre" }, roles: [] } }));
  expect(await close.json()).toEqual({ type: 5, data: { flags: 0 } });
  await expect.poll(() => fake.originals.get("jeton-fermer")?.content).toContain("Ticket fermé par membre");
  await expect.poll(() => fake.channels.some((c) => c.id === ticket.id)).toBe(false);
  const archives = fake.channels.find((c) => c.name === "archives-tickets")!;
  const thread = fake.channels.find((c) => c.parent_id === archives.id && c.type === 11)!;
  expect(String(fake.messages.get(thread.id)?.[0].content)).toContain("Ticket de membre");
});
