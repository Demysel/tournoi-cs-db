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

  for (const path of ["/", "/tournoi", "/equipes", "/poules", "/calendrier", "/resultats", "/reglement", "/palmares", "/annonces", "/connexion", "/inscription"]) {
    await page.goto(path);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `défilement horizontal sur ${path}`).toBeLessThanOrEqual(1);
  }
});
