// Addendum 2, §7, par l'interface : maintenance (bandeau public), suspension d'une phase, suppression d'une édition de test.
import { expect, test } from "@playwright/test";
import { closeSql, drawAndLaunch, makeAgency, makeOpenTournament, makeUser, registerTeams, sql } from "../db/helpers";
import { confirmClick, login } from "./utils";

test.afterAll(async () => {
  await sql("update private.app_config set maintenance = false, maintenance_message = null where id");
  await closeSql();
});

test("maintenance, suspension d'une phase et suppression d'une édition de test", async ({ browser }) => {
  test.setTimeout(180_000);
  const superadmin = await makeUser({ superadmin: true });
  const agency = await makeAgency(superadmin);
  const t = await makeOpenTournament(superadmin);
  await registerTeams(superadmin, t, agency, 2);
  await drawAndLaunch(superadmin, t);
  const [{ name, slug }] = await sql<{ name: string; slug: string }>("select name, slug from public.tournaments where id = $1", [t]);
  const [m] = await sql<{ id: string }>("select id from public.matches where tournament_id = $1", [t]);

  const page = await (await browser.newContext({ locale: "fr-FR", timezoneId: "Europe/Paris" })).newPage();
  await login(page, superadmin.email);

  // 1. Maintenance : bandeau visible sans connexion, puis retiré
  await page.goto("/admin/site");
  await page.getByLabel("Site en maintenance").check();
  await page.getByLabel("Message du bandeau").fill("Mise à jour jusqu'à 14 h.");
  await confirmClick(page, "Appliquer");
  await expect(page.getByText("Mode maintenance mis à jour.")).toBeVisible();
  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto("/");
  await expect(visitor.getByText("Mise à jour jusqu'à 14 h.")).toBeVisible();
  await page.reload();
  await page.getByLabel("Site en maintenance").uncheck();
  await confirmClick(page, "Appliquer");
  await expect(page.getByText("Mode maintenance mis à jour.").last()).toBeVisible();
  await visitor.reload();
  await expect(visitor.getByText("Maintenance en cours")).toHaveCount(0);

  // 2. Suspension de la phase de poules : motif, notice sur la page du match, reprise
  await page.goto(`/admin/tournoi?edition=${slug}`);
  await page.getByText("Suspendre une phase", { exact: true }).click();
  await page.getByLabel("Motif de la suspension (phase de poules)").fill("Serveurs indisponibles");
  await confirmClick(page, "Suspendre la phase de poules");
  await expect(page.getByText("Phase suspendue.")).toBeVisible();
  await page.goto(`/matchs/${m.id}`);
  await expect(page.getByText(/Phase suspendue par l'organisation/)).toBeVisible();
  await page.goto(`/admin/tournoi?edition=${slug}`);
  await confirmClick(page, "Reprendre la phase de poules");
  await expect(page.getByText("Phase reprise.")).toBeVisible();

  // 3. Suppression : bouton actif seulement une fois le nom exact tapé
  const del = page.getByRole("button", { name: "Supprimer l'édition" });
  await page.getByLabel("Édition à supprimer").selectOption({ label: name });
  await page.getByLabel("Nom de l'édition, tapé pour confirmer").fill("oui");
  await expect(del).toBeDisabled();
  await page.getByLabel("Nom de l'édition, tapé pour confirmer").fill(name);
  await confirmClick(page, "Supprimer l'édition");
  await expect(page.getByText("Édition supprimée.")).toBeVisible();
  await expect(page).toHaveURL(/\/admin\/tournoi$/);
  expect(await sql("select 1 from public.tournaments where id = $1", [t])).toHaveLength(0);
});
