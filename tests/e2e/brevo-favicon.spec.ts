// Réglages Brevo par l'interface (clé saisie par le super-administrateur, jamais réaffichée ; e-mail d'essai)
// et icônes du site (onglet, écran d'accueil, logo des e-mails).
import { expect, test } from "@playwright/test";
import { closeSql, makeUser, sql } from "../db/helpers";
import { login, mailLink } from "./utils";

test.afterAll(async () => {
  await sql("delete from vault.secrets where name = 'brevo_api_key'");
  await closeSql();
});

test("clé API Brevo saisie dans l'administration, e-mail d'essai", async ({ page }) => {
  const superadmin = await makeUser({ superadmin: true });
  await login(page, superadmin.email);
  await page.goto("/admin/site");
  await expect(page.getByText("Absente", { exact: true })).toBeVisible();
  const key = `xkeysib-${"1".repeat(32)}-e2e`; // fictive
  await page.getByLabel("Clé API Brevo").fill(key);
  await expect(page.getByLabel("Clé API Brevo")).toHaveAttribute("type", "password");
  await page.locator("form").filter({ has: page.getByLabel("Clé API Brevo") }).getByRole("button", { name: "Enregistrer la clé" }).click();
  await expect(page.getByText("Clé API enregistrée dans le coffre.")).toBeVisible();
  await page.reload();
  await expect(page.getByText("Enregistrée dans le coffre")).toBeVisible();
  await expect(page.locator("body")).not.toContainText(key);

  await page.getByRole("button", { name: "M'envoyer un e-mail d'essai" }).first().click();
  await expect(page.getByText("E-mail d'essai envoyé à votre adresse.")).toBeVisible();
  expect(await mailLink(superadmin.email, "http")).toBeTruthy(); // reçu (Mailpit), avec le lien du site
});

test("icônes : onglet, écran d'accueil et logo des e-mails", async ({ page, request }) => {
  await page.goto("/");
  await expect(page.locator('link[rel="icon"][href*="favicon.ico"]')).toHaveCount(1);
  await expect(page.locator('link[rel="icon"][type="image/svg+xml"]')).toHaveCount(1);
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveCount(1);
  for (const path of ["/favicon.ico", "/logo-email.png", await page.locator('link[rel="apple-touch-icon"]').getAttribute("href")]) {
    const res = await request.get(path!);
    expect(res.status(), path!).toBe(200);
  }
});
