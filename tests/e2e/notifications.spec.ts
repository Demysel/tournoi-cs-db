// Addendum 2, §2, par l'interface : le joueur choisit ses e-mails par catégorie ; l'administration coupe une
// catégorie pour tout le site et règle le rappel avant une rencontre.
import { expect, test } from "@playwright/test";
import { closeSql, makeUser, ok, sql } from "../db/helpers";
import { login } from "./utils";

test.afterAll(closeSql);

test("préférences du joueur et réglages globaux des notifications", async ({ page, browser }) => {
  const player = await makeUser();
  await login(page, player.email);
  await page.goto("/espace/notifications");
  await page.getByLabel("Annonces et règlement").uncheck();
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByText("Préférences enregistrées.")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Annonces et règlement")).not.toBeChecked();
  await expect(page.getByLabel("Pick & Ban")).toBeChecked();

  const admin = await makeUser({ admin: true });
  const adminPage = await (await browser.newContext()).newPage();
  try {
    await login(adminPage, admin.email);
    await adminPage.goto("/admin/notifications");
    await adminPage.getByLabel("Équipe et effectif (invitations, capitanat, inscriptions)").uncheck();
    await adminPage.getByLabel("Rappel avant une rencontre (heures)").fill("6");
    await adminPage.getByRole("button", { name: "Enregistrer les réglages" }).click();
    await expect(adminPage.getByText("Réglages des notifications enregistrés.")).toBeVisible();
    const [cfg] = await sql<{ email_off: string[]; match_reminder_hours: number }>("select email_off, match_reminder_hours from private.app_config");
    expect(cfg).toEqual({ email_off: ["team"], match_reminder_hours: 6 });
  } finally {
    await ok(admin.db, "admin_set_notification_settings", { p_email_on: ["team", "match", "result", "veto", "announcement"], p_reminder_hours: 24 });
  }
});
