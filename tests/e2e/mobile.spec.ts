// Lecture sur téléphone : menu plein écran, pages publiques lisibles sans défilement horizontal.
import { expect, test } from "@playwright/test";

test("menu mobile et pages publiques", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Ouvrir le menu" }).click();
  const menu = page.getByRole("dialog", { name: "Menu" });
  await expect(menu).toBeVisible();
  await menu.getByRole("link", { name: "Règlement" }).click();
  await expect(page).toHaveURL(/\/reglement$/);
  await expect(menu).toBeHidden();

  for (const path of ["/", "/tournoi", "/equipes", "/poules", "/calendrier", "/resultats", "/reglement", "/palmares", "/annonces", "/connexion", "/inscription", "/confidentialite", "/mentions-legales"]) {
    await page.goto(path);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `défilement horizontal sur ${path}`).toBeLessThanOrEqual(1);
  }
  // Mentions légales et Discord accessibles depuis le pied de page.
  await page.getByRole("contentinfo").getByRole("link", { name: "Mentions légales" }).click();
  await expect(page.getByRole("heading", { name: "Directeur de la publication" })).toBeVisible();
  await expect(page.getByRole("link", { name: /@deutschebahn\.com$/ }).first()).toHaveAttribute("href", /^mailto:/);
  await expect(page.getByRole("contentinfo").getByRole("link", { name: "Discord" })).toHaveAttribute("href", /^https:\/\/discord\.gg\//);
});
