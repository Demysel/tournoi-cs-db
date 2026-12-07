// Addendum 2, §4, par l'interface : décision (suspension) par l'administration, notification et blocage visibles,
// « suspendu » dans l'effectif public, recours du joueur, réponse motivée, historique de la décision.
import { expect, test, type Browser, type Page } from "@playwright/test";
import { closeSql, makeAgency, makeOpenTournament, makeTeam, makeUser } from "../db/helpers";
import { confirmClick, localSlot, login } from "./utils";

test.afterAll(closeSql);

async function as(browser: Browser, email?: string): Promise<Page> {
  const page = await (await browser.newContext({ locale: "fr-FR", timezoneId: "Europe/Paris" })).newPage();
  if (email) await login(page, email);
  return page;
}

test("suspension, badge public, recours du joueur et réponse de l'administration", async ({ browser }) => {
  test.setTimeout(180_000);
  const admin = await makeUser({ admin: true });
  const agency = await makeAgency(admin);
  const t = await makeOpenTournament(admin);
  const team = await makeTeam(agency, 0, t);
  const p = team.players[0];
  const card = (page: Page) => page.getByRole("article", { name: `Suspension — Joueur ${p.steam}` });

  // 1. L'administration suspend le joueur
  const adm = await as(browser, admin.email);
  await adm.goto("/admin/discipline");
  const form = adm.locator("form", { has: adm.getByRole("button", { name: "Enregistrer la décision" }) });
  await form.getByLabel("Type de décision").selectOption({ label: "Suspension" });
  await form.getByLabel("Joueur visé").selectOption({ label: p.steam });
  await form.getByLabel("Fin de la suspension (heure de Paris)").fill(localSlot(10));
  await form.getByLabel("Motif détaillé").fill("Propos insultants dans le salon du match.");
  await confirmClick(adm, "Enregistrer la décision");
  await expect(adm.getByText("Décision enregistrée et notifiée.")).toBeVisible();
  await expect(card(adm).getByText("En vigueur", { exact: true }).first()).toBeVisible(); // badge (l'option du formulaire suit)

  // 2. « Suspendu » dans l'effectif public, sans le motif
  const visitor = await as(browser);
  await visitor.goto(`/equipes/${team.teamId}`);
  await expect(visitor.getByText("Suspendu", { exact: true })).toBeVisible();
  await expect(visitor.getByText("Propos insultants")).toHaveCount(0);

  // 3. Le joueur voit la décision, le blocage et dépose un recours motivé
  const pp = await as(browser, p.email);
  await expect(pp.getByText(/Vous êtes suspendu jusqu'au/)).toBeVisible();
  await card(pp).getByLabel("Votre recours, motivé").fill("Les propos viennent d'un autre joueur, captures à l'appui.");
  await confirmClick(pp, "Déposer le recours");
  await expect(pp.getByText("Recours déposé : l'administration va l'examiner.")).toBeVisible();
  await pp.reload();
  await expect(card(pp).getByText("En vigueur · recours en cours")).toBeVisible();

  // 4. L'administration répond : décision annulée
  await adm.goto("/admin/discipline");
  await expect(adm.getByRole("heading", { name: /^Recours à examiner/ })).toBeVisible();
  await card(adm).getByLabel("Issue du recours").selectOption({ label: "Décision annulée" });
  await card(adm).getByLabel("Réponse motivée").fill("Erreur d'attribution : les captures désignent un autre joueur.");
  await card(adm).getByRole("button", { name: "Répondre au recours" }).click();
  await expect(adm.getByText("Réponse envoyée.")).toBeVisible();

  // 5. Le joueur voit la réponse et l'historique ; plus de blocage ni de badge
  await pp.reload();
  await expect(card(pp).getByText("Annulée", { exact: true })).toBeVisible();
  await expect(card(pp).getByText(/décision annulée\./)).toBeVisible();
  await expect(pp.getByText(/Vous êtes suspendu/)).toHaveCount(0);
  await card(pp).getByText("Historique (4)").click();
  await expect(card(pp).getByText("Réponse au recours")).toBeVisible();
  await visitor.reload();
  await expect(visitor.getByText("Suspendu", { exact: true })).toHaveCount(0);
});
