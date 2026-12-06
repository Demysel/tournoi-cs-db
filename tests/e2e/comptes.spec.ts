// Parcours compte : inscription, confirmation par e-mail, connexion, erreurs, mot de passe oublié, déconnexion.
import { expect, test } from "@playwright/test";
import { closeSql, makeAgency, makeUser, uid } from "../db/helpers";
import { PASSWORD, login, mailLink } from "./utils";

test.afterAll(closeSql);

test("inscription, confirmation de l'e-mail puis connexion", async ({ page }) => {
  const admin = await makeUser({ admin: true });
  await makeAgency(admin, `Agence E2E ${uid()}`);
  const email = `e2e-${uid()}@example.test`;

  await page.goto("/inscription");
  await page.getByLabel("Prénom").fill("Camille");
  await page.getByLabel("Nom", { exact: true }).fill("Test");
  await page.getByLabel(/Adresse e-mail/).fill(email);
  await page.getByLabel("Agence").selectOption({ index: 1 });
  await page.getByLabel(/Pseudo Steam/).fill(`Camille_${uid()}`);
  await page.getByLabel(/^Mot de passe/).fill(PASSWORD);
  await page.getByLabel("Confirmation").fill("autre-mot-de-passe");
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Créer mon compte" }).click();
  await expect(page.getByText("Les deux mots de passe ne sont pas identiques.")).toBeVisible();

  await page.getByLabel("Confirmation").fill(PASSWORD);
  await page.getByRole("button", { name: "Créer mon compte" }).click();
  await expect(page.getByText("Compte créé.")).toBeVisible();

  // Avant confirmation : connexion refusée
  await page.goto("/connexion");
  await page.getByLabel("Adresse e-mail").fill(email);
  await page.getByLabel("Mot de passe").fill(PASSWORD);
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByText(/Confirmez d'abord votre adresse e-mail/)).toBeVisible();

  // Lien de l'e-mail : vérifié côté serveur, session ouverte, arrivée dans l'espace
  await page.goto(await mailLink(email, "/auth/confirm"));
  await expect(page).toHaveURL(/\/espace$/);
  await expect(page.getByRole("heading", { name: /Salut Camille_/i })).toBeVisible();

  // Un lien déjà utilisé est refusé proprement
  await page.context().clearCookies();
  await page.goto(await mailLink(email, "/auth/confirm"));
  await expect(page.getByText("Ce lien n'est plus valable")).toBeVisible();
  await login(page, email);
});

test("mauvais mot de passe, mot de passe oublié et déconnexion", async ({ page }) => {
  const user = await makeUser();
  await page.goto("/connexion");
  await page.getByLabel("Adresse e-mail").fill(user.email);
  await page.getByLabel("Mot de passe").fill("mauvais-mot-de-passe");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByText("E-mail ou mot de passe incorrect.")).toBeVisible();

  await page.goto("/mot-de-passe-oublie");
  await page.getByLabel(/Adresse e-mail/).fill(user.email);
  await page.getByRole("button", { name: "Recevoir le lien" }).click();
  await expect(page.getByText(/Si un compte existe pour cette adresse/)).toBeVisible();

  await page.goto(await mailLink(user.email, "type=recovery"));
  await expect(page).toHaveURL(/\/reinitialiser$/);
  await page.getByLabel("Nouveau mot de passe").fill("NouveauMotDePasse-456");
  await page.getByLabel("Confirmation").fill("NouveauMotDePasse-456");
  await page.getByRole("button", { name: "Enregistrer le mot de passe" }).click();
  await expect(page).toHaveURL(/\/espace$/);

  await page.goto("/espace/profil");
  await page.getByRole("button", { name: "Se déconnecter", exact: true }).click();
  await expect(page).toHaveURL("/");
  await page.goto("/espace");
  await expect(page).toHaveURL(/\/connexion\?suite=%2Fespace/);

  await login(page, user.email, "NouveauMotDePasse-456");
});

test("pages protégées : l'administration est refusée à un joueur", async ({ page }) => {
  const user = await makeUser();
  await login(page, user.email);
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/espace$/);
});
