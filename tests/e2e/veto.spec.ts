// Addendum 2, §9, par l'interface : catalogue et pool par l'administration, veto BO1 joué par les deux capitaines
// (tour par tour, carte restante, côté, validation), puis écart de côté signalé à la déclaration du résultat.
import { expect, test, type Browser, type Page } from "@playwright/test";
import { closeSql, drawAndLaunch, makeAgency, makeOpenTournament, makeUser, matchesOf, registerTeams, sql, uid } from "../db/helpers";
import { confirmClick, login } from "./utils";

test.afterAll(closeSql);

async function as(browser: Browser, email: string): Promise<Page> {
  const page = await (await browser.newContext({ locale: "fr-FR", timezoneId: "Europe/Paris" })).newPage();
  await login(page, email);
  return page;
}

test("veto BO1 par les deux capitaines, côté, validation et écart signalé", async ({ browser }) => {
  test.setTimeout(240_000);
  const admin = await makeUser({ admin: true });
  const agency = await makeAgency(admin);
  const t = await makeOpenTournament(admin, { group_format: "bo1" });
  const teams = await registerTeams(admin, t, agency, 2);
  await drawAndLaunch(admin, t);
  const [m] = await matchesOf(t, "groups");
  const [{ name: nameA }] = await sql<{ name: string }>("select name from public.teams where id = $1", [m.team_a_id]);
  const capA = teams.find((x) => x.teamId === m.team_a_id)!.captain;
  const capB = teams.find((x) => x.teamId === m.team_b_id)!.captain;
  const tag = uid();
  const pool = Array.from({ length: 7 }, (_, i) => `V${tag}-${i + 1}`);

  // 1. Administration : catalogue, pool des poules, activation
  const adm = await as(browser, admin.email);
  await adm.goto("/admin/cartes");
  for (const name of pool) {
    await adm.getByLabel("Nom de la carte").fill(name);
    await adm.getByRole("button", { name: "Ajouter la carte" }).click();
    await expect(adm.getByRole("group", { name: "Pool des poules" }).getByRole("checkbox", { name })).toBeVisible();
  }
  // image de la première carte (bucket public « map-images ») : affichée dans sa tuile du veto
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  await adm.getByLabel(`Image de ${pool[0]}`).setInputFiles({ name: "carte.png", mimeType: "image/png", buffer: png });
  await expect(adm.getByText(`Image de ${pool[0]} enregistrée.`)).toBeVisible();
  await expect(adm.getByRole("img", { name: `Image de ${pool[0]}` })).toBeVisible();
  for (const name of pool) await adm.getByRole("group", { name: "Pool des poules" }).getByRole("checkbox", { name }).check();
  await adm.getByLabel("Veto des cartes activé").check();
  await adm.getByRole("button", { name: "Enregistrer le veto" }).click();
  await expect(adm.getByText("Réglages du veto enregistrés.")).toBeVisible();

  // 2. Capitaines : ouverture, mauvais tour impossible, six bans à tour de rôle
  const pa = await as(browser, capA.email);
  const pb = await as(browser, capB.email);
  await pa.goto(`/matchs/${m.id}`);
  await confirmClick(pa, "Ouvrir le veto de la partie n° 1");
  await expect(pa.getByText("Veto ouvert, capitaine adverse prévenu.")).toBeVisible();
  await pb.goto(`/matchs/${m.id}`);
  await expect(pb.getByText(`Au tour de ${nameA}`)).toBeVisible();
  await expect(pb.getByRole("button", { name: `${pool[0]} : disponible` })).toBeDisabled();
  await expect(pb.getByRole("button", { name: `${pool[0]} : disponible` })).toHaveAttribute("style", /map-images/);
  await expect(pb.getByRole("button", { name: `${pool[1]} : disponible` })).toHaveAttribute("style", /radial-gradient/);

  for (let i = 0; i < 6; i++) {
    const p = i % 2 ? pb : pa; // l'autre page se met à jour toute seule
    await p.getByRole("button", { name: `${pool[i]} : disponible, sélectionner` }).click();
    await p.getByRole("button", { name: `Bannir ${pool[i]}` }).click();
    await expect(p.getByText(`${pool[i]} bannie.`)).toBeVisible();
  }

  // 3. Carte restante jouée d'office ; l'équipe qui n'a pas fait le dernier ban choisit son côté ; validation des deux capitaines
  await expect(pa.getByRole("button", { name: `${pool[6]} : carte restante` })).toBeVisible();
  await pa.getByRole("button", { name: `Commencer CT sur ${pool[6]}` }).click();
  await expect(pa.getByText("Côté enregistré : CT.")).toBeVisible();
  await confirmClick(pa, "Valider le veto");
  await expect(pa.getByText("Veto validé pour votre équipe.")).toBeVisible();
  await confirmClick(pb, "Valider le veto");
  await expect(pb.getByText("Veto validé pour votre équipe.")).toBeVisible();
  await expect(pb.getByRole("status").filter({ hasText: "Cartes à jouer :" })).toContainText(`1. ${pool[6]} (${nameA} commence CT)`);

  // 4. Résultat : carte du veto proposée ; côté obtenu différent → écart signalé, rien n'est modifié
  await pa.reload();
  // Un serveur DatHost créé par un autre test fait passer en mode serveur : formulaire de secours replié
  const secours = pa.getByText("Partie jouée hors serveur (secours)");
  if (await secours.isVisible()) await secours.click();
  await expect(pa.getByLabel("Carte jouée 1")).toHaveValue(pool[6]);
  await pa.getByLabel(`Côté de départ de ${nameA}, carte 1`).selectOption("T");
  await pa.getByLabel(`Manches de ${nameA}, carte 1`).fill("13");
  await pa.getByLabel(/^Manches de .*, carte 1$/).last().fill("5");
  await pa.getByRole("button", { name: "Déclarer la partie" }).click();
  await expect(pa.getByText("Partie déclarée : l'équipe adverse doit la confirmer.")).toBeVisible();
  await expect(pa.getByText(/Écart avec le veto/)).toContainText(`${nameA} devait commencer CT, a commencé T`);
});
