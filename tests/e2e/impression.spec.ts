// Addendum 2, §5 et §11 : documents imprimables (« Télécharger en PDF » = impression du navigateur) avec l'en-tête
// de l'édition et la date de génération ; règlement versionné et archivé ; documents privés réservés.
import { expect, test } from "@playwright/test";
import { bo1, closeSql, drawAndLaunch, makeAgency, makeOpenTournament, makeUser, matchesOf, ok, registerTeams, sql, uid } from "../db/helpers";

test.afterAll(closeSql);

test("règlement, poules, calendrier, classements et feuille de match en PDF ; versions archivées", async ({ page }) => {
  test.setTimeout(180_000);
  const admin = await makeUser({ admin: true });
  const agency = await makeAgency(admin, `Agence ${uid()}`);
  const t = await makeOpenTournament(admin);
  await ok(admin.db, "admin_save_rules", { p_tournament: t, p_sections: [{ title: "Article modifié", body: "Nouvelle rédaction." }] });
  await ok(admin.db, "admin_publish_rules", { p_tournament: t });
  const teams = await registerTeams(admin, t, agency, 2);
  await drawAndLaunch(admin, t, [teams.map((x) => x.teamId)]);
  const [m] = await matchesOf(t, "groups");
  const cap = new Map(teams.map((x) => [x.teamId, x.captain]));
  const r = await ok<string>(cap.get(m.team_a_id)!.db, "declare_result", { p_match: m.id, p_maps: bo1(13, 6) });
  await ok(cap.get(m.team_b_id)!.db, "respond_result", { p_result: r, p_confirm: true });
  const [{ name: edition }] = await sql<{ name: string }>("select name from public.tournaments where id = $1", [t]);

  for (const [path, doc] of [
    ["/reglement", "Règlement — version 2"], ["/poules", "Poules et classements"], ["/calendrier", "Calendrier"],
    ["/resultats", "Résultats"], ["/playoffs", "Tableau de la phase finale"], ["/equipes", "Équipes inscrites et effectifs"],
    ["/tournoi", "Présentation de l'édition"], [`/matchs/${m.id}`, "Feuille de match"],
  ] as const) {
    await page.emulateMedia({ media: "screen" });
    await page.goto(path);
    await expect(page.getByRole("button", { name: "Télécharger en PDF" }), path).toBeVisible();
    await page.emulateMedia({ media: "print" });
    await expect(page.getByText(`${edition} — ${doc}`), path).toBeVisible();
    await expect(page.getByText(/Document généré le .*20\d\d/), path).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Navigation principale" }), path).toBeHidden();
    await expect(page.getByRole("button", { name: "Télécharger en PDF" }), path).toBeHidden();
    const pdf = await page.pdf({ format: "A4" });
    expect(pdf.subarray(0, 4).toString(), path).toBe("%PDF");
  }

  // Règlement : version en vigueur, version 1 archivée consultable, avec date et version.
  await page.emulateMedia({ media: "screen" });
  await page.goto("/reglement");
  await expect(page.getByRole("heading", { name: /Article modifié/ })).toBeVisible();
  await page.getByRole("link", { name: /^Version 1 — publiée le/ }).click();
  await expect(page.getByText("Version archivée, remplacée par la version 2.")).toBeVisible();
  await expect(page.getByText(/Version 1, publiée le/)).toBeVisible();
  await expect(page.getByRole("heading", { name: /Article modifié/ })).toHaveCount(0);

  // Document privé (joueurs avec noms réels) : refusé sans connexion.
  await page.goto("/admin/joueurs");
  await expect(page).toHaveURL(/\/connexion/);
});
