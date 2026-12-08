// Configuration du serveur Discord par l'interface (superadmin) : faux Discord local (port 4011, voir playwright.config.ts)
// qui enregistre les appels. Salon déjà présent réutilisé, autres salons créés avec leurs permissions, un webhook par salon.
import { createServer } from "node:http";
import { expect, test } from "@playwright/test";
import { closeSql, makeUser, sql } from "../db/helpers";
import { login } from "./utils";

const GUILD = "900000000000000001";
const calls: { method: string; path: string; body: Record<string, unknown> | null; auth: string | undefined }[] = [];
let next = 100;
const fake = createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const path = req.url!.replace("/api/v10", "");
    const body = raw ? JSON.parse(raw) : null;
    calls.push({ method: req.method!, path, body, auth: req.headers.authorization });
    const send = (v: unknown) => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(v)); };
    if (path === "/users/@me") return send({ id: "800000000000000001", bot: true });
    if (path === "/oauth2/applications/@me") return send({ id: "700000000000000001" });
    if (path === "/users/@me/guilds") return send([{ id: GUILD, name: "Serveur essai" }]);
    if (path === `/guilds/${GUILD}/channels` && req.method === "GET") return send([{ id: "555", name: "annonces", type: 0 }]); // déjà là
    if (path === `/guilds/${GUILD}/channels`) return send({ id: String(next++), name: body.name, type: body.type });
    if (/\/channels\/\d+\/webhooks/.test(path) && req.method === "GET") return send([]);
    if (/\/channels\/\d+\/webhooks/.test(path)) return send({ id: String(next++), name: body.name, token: `jeton${next}` });
    res.writeHead(404); res.end("{}");
  });
});

let before: unknown;
test.beforeAll(async () => {
  await new Promise<void>((ok) => fake.listen(4011, ok));
  before = (await sql<{ d: unknown }>("select discord d from private.app_config"))[0].d;
});
test.afterAll(async () => {
  fake.close();
  await sql("update private.app_config set discord = $1", [before]);
  await closeSql();
});

test("le superadmin configure le serveur Discord en un clic ; un admin ne peut pas", async ({ page }) => {
  const admin = await makeUser({ admin: true });
  await login(page, admin.email);
  await page.goto("/admin/discord");
  await expect(page.getByText("Jeton présent")).toBeVisible();
  await expect(page.getByRole("button", { name: "Configurer le serveur" })).toHaveCount(0);
  await page.context().clearCookies();

  const sa = await makeUser({ superadmin: true });
  await login(page, sa.email);
  await page.goto("/admin/discord");
  await expect(page.getByRole("link", { name: "Ajouter le robot à mon serveur Discord" }))
    .toHaveAttribute("href", "https://discord.com/oauth2/authorize?client_id=700000000000000001&scope=bot&permissions=536874000");
  await page.getByRole("button", { name: "Configurer le serveur" }).click();
  await expect(page.getByText("Serveur Discord configuré")).toBeVisible();
  await expect(page.getByText("Reliée à « Serveur essai »")).toBeVisible();
  for (const c of ["#annonces", "#matchs", "#résultats", "#organisation (privé)"]) await expect(page.getByText(c, { exact: true })).toBeVisible();

  expect(calls.every((c) => c.auth === "Bot jeton-essai")).toBe(true);
  const created = calls.filter((c) => c.method === "POST" && c.path === `/guilds/${GUILD}/channels`).map((c) => c.body!);
  expect(created.map((c) => c.name)).toEqual(["Tournoi CS2", "matchs", "résultats", "organisation"]); // annonces réutilisé
  const deny = (name: string) => (created.find((c) => c.name === name)!.permission_overwrites as { id: string; deny: string }[])
    .find((o) => o.id === GUILD)!.deny;
  expect(deny("matchs")).toBe("2048"); // lecture seule
  expect(deny("organisation")).toBe("1024"); // invisible
  expect(calls.filter((c) => c.method === "POST" && c.path.endsWith("/webhooks"))).toHaveLength(4);
  const [{ d }] = await sql<{ d: Record<string, string> }>("select discord d from private.app_config");
  expect(d).toMatchObject({ guild: GUILD, annonces: expect.stringMatching(/^https:\/\/discord\.com\/api\/webhooks\/\d+\/jeton\d+$/) });
  // Adresses secrètes : jamais dans la page.
  expect(await page.content()).not.toContain("api/webhooks");
});
