// Addendum 2, §1 et §6, par l'interface : l'administration crée et désactive une agence (plus proposée à
// l'inscription) ; un visiteur consulte les statistiques et le Hall of Fame après une finale validée.
import { expect, test } from "@playwright/test";
import { closeSql, makeAgency, makeOpenTournament, makeUser, maps, matchesOf, ok, registerTeams, uid } from "../db/helpers";
import { login } from "./utils";

test.afterAll(closeSql);

test("agence : création avec informations, désactivation, retirée de l'inscription", async ({ page, browser }) => {
  const admin = await makeUser({ admin: true });
  await login(page, admin.email);
  await page.goto("/admin/agences");
  const name = `Agence ${uid()}`;
  const add = page.locator("form", { has: page.getByRole("button", { name: "Ajouter" }) });
  await add.getByLabel("Nom").fill(name);
  await add.getByLabel("Ville ou localisation (facultatif)").fill("Lyon");
  await add.getByLabel("Informations complémentaires (facultatif)").fill("Site de la Part-Dieu");
  await add.getByRole("button", { name: "Ajouter" }).click();
  await expect(page.getByText("Agence ajoutée.")).toBeVisible();

  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto("/inscription");
  await expect(visitor.locator("select[name=agency_id] option", { hasText: name })).toHaveCount(1);

  await page.reload();
  const card = page.getByRole("listitem", { name: `Agence ${name}` });
  await card.getByText("Modifier le nom, la ville, les informations").click();
  await expect(card.getByLabel("Informations complémentaires")).toHaveValue("Site de la Part-Dieu");
  await card.getByRole("button", { name: "Désactiver" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Confirmer" }).click();
  await expect(page.getByText("Agence désactivée.")).toBeVisible();
  await page.reload();
  await expect(card.getByText("Désactivée", { exact: true })).toBeVisible();

  await visitor.reload();
  await expect(visitor.locator("select[name=agency_id] option", { hasText: name })).toHaveCount(0);
});

test("statistiques et Hall of Fame visibles sans connexion, sans données privées", async ({ page }) => {
  test.setTimeout(120_000);
  const admin = await makeUser({ admin: true });
  const agency = await makeAgency(admin, `Agence ${uid()}`);
  const t = await makeOpenTournament(admin);
  const teams = await registerTeams(admin, t, agency, 2);
  const [A, B] = teams.map((x) => x.teamId);
  await ok(admin.db, "admin_set_tournament_status", { p_tournament: t, p_status: "registration_closed" });
  await ok(admin.db, "admin_create_bracket", { p_tournament: t, p_seeds: [A, B] });
  await ok(admin.db, "admin_set_tournament_status", { p_tournament: t, p_status: "in_progress" });
  const [final] = (await matchesOf(t, "playoffs")).filter((m) => !m.is_bye);
  const cap = new Map(teams.map((x) => [x.teamId, x.captain]));
  const res = await ok<string>(cap.get(final.team_a_id)!.db, "declare_result", { p_match: final.id, p_maps: maps([13, 4], [13, 8]) });
  await ok(cap.get(final.team_b_id)!.db, "respond_result", { p_result: res, p_confirm: true });
  const { data: names } = await admin.db.from("teams").select("id, name").in("id", [A, B]);
  const champ = names!.find((n) => n.id === final.team_a_id)!.name;
  const captain = cap.get(final.team_a_id)!;

  await page.goto("/statistiques");
  await expect(page.getByRole("heading", { name: "Hall of Fame", exact: true })).toBeVisible();
  const row = page.getByRole("table", { name: "Statistiques par équipe et par édition" }).getByRole("row", { name: new RegExp(champ) });
  await expect(row).toContainText("Champion");
  await expect(row).toContainText("26–12");
  await expect(page.getByRole("table", { name: "Statistiques par joueur" }).getByRole("row", { name: new RegExp(captain.steam) })).toContainText("1");
  await expect(page.getByText(/@example\.test|Prénom|Nom[0-9a-f]{8}/)).toHaveCount(0); // ni e-mail ni nom réel
});
