// Parcours complet : équipe créée et inscrite par l'interface, clôture, tirage au sort validé et lancement par l'administration,
// match planifié, déclaré, confirmé ; litige tranché ; finale jouée ; champion au palmarès.
import { expect, test, type Browser, type Page } from "@playwright/test";
import { closeSql, makeAgency, makeOpenTournament, makeTeam, makeUser, ok, publishedRules, sql, uid } from "../db/helpers";
import { confirmClick, localSlot, login } from "./utils";

test.afterAll(closeSql);

async function as(browser: Browser, email: string): Promise<Page> {
  const page = await (await browser.newContext({ locale: "fr-FR", timezoneId: "Europe/Paris" })).newPage();
  await login(page, email);
  return page;
}

test("du compte au palmarès", async ({ browser }) => {
  test.setTimeout(300_000);
  const admin = await makeUser({ admin: true });
  const agency = await makeAgency(admin, `Agence E2E ${uid()}`);
  const tournament = await makeOpenTournament(admin, { group_format: "bo1", final_format: "bo3", third_place_match: false });
  const teamName = `Équipe E2E ${uid()}`;

  // 1. Le capitaine crée son équipe dans l'interface
  const captain = await makeUser({ agencyId: agency });
  const cap = await as(browser, captain.email);
  await cap.goto("/espace/equipe");
  await cap.getByLabel("Nom de l'équipe").fill(teamName);
  await cap.getByRole("button", { name: "Créer l'équipe" }).click();
  await expect(cap.getByRole("heading", { name: teamName })).toBeVisible();
  const code = (await cap.getByRole("button", { name: /Copier le code/ }).getAttribute("aria-label"))!.split(" ").pop()!;

  // 2. Quatre coéquipiers rejoignent avec le code ; l'inscription exige le règlement accepté
  for (let i = 0; i < 4; i++) {
    const p = await makeUser({ agencyId: agency });
    await ok(p.db, "join_team_by_code", { p_code: code });
  }
  await cap.reload();
  await expect(cap.getByText("5/5 titulaires")).toBeVisible();
  const register = cap.getByRole("button", { name: "Inscrire l'équipe" });
  await expect(register).toBeDisabled();
  await cap.getByRole("checkbox").check();
  await register.click();
  await expect(cap.getByText(/en attente de validation/).first()).toBeVisible();

  // 3. Une équipe adverse, inscrite et validée par l'API
  const rival = await makeTeam(agency, 0, tournament);
  const rules = await publishedRules(admin.db, tournament);
  const reg = await ok<string>(rival.captain.db, "register_team", { p_tournament: tournament, p_team: rival.teamId, p_rules_id: rules });
  await ok(admin.db, "admin_decide_registration", { p_registration: reg, p_approve: true });

  // 4. L'administration valide, clôture, tire au sort, valide le tirage puis lance la compétition
  const adm = await as(browser, admin.email);
  await adm.goto("/admin/inscriptions");
  await adm.getByRole("button", { name: "Valider", exact: true }).click();
  await expect(adm.getByText("Inscription validée.")).toBeVisible();
  await adm.goto("/admin/tournoi");
  await confirmClick(adm, "Clôturer les inscriptions");
  await expect(adm.getByText("Inscriptions clôturées.")).toBeVisible();
  await adm.goto("/admin/poules");
  await adm.getByRole("button", { name: "Lancer le tirage au sort" }).click();
  await confirmClick(adm, /Valider le tirage/);
  await expect(adm.getByText("Tirage validé : poules et matchs créés.")).toBeVisible();
  await adm.reload();
  await confirmClick(adm, "Lancer la compétition");
  await expect(adm.getByText("Compétition lancée.")).toBeVisible();
  await expect(adm.getByRole("heading", { name: "Poule A" })).toBeVisible();

  // 5. Planification : proposition par un capitaine, acceptation par l'autre
  const [match] = await sql<{ id: string; team_a_id: string }>("select id, team_a_id from public.matches where tournament_id = $1 and phase = 'groups'", [tournament]);
  const riv = await as(browser, rival.captain.email);
  await cap.goto(`/matchs/${match.id}`);
  await cap.getByLabel("Date et heure (Paris)").fill(localSlot(3));
  await cap.getByRole("button", { name: "Proposer" }).click();
  await expect(cap.getByText("Proposition envoyée au capitaine adverse.")).toBeVisible();
  await riv.goto(`/matchs/${match.id}`);
  await riv.getByRole("button", { name: "Accepter" }).click();
  await expect(riv.getByText("Créneau confirmé.")).toBeVisible();
  await expect(riv.getByText("Date confirmée").first()).toBeVisible();

  // 6. Résultat contesté → litige, jamais compté au classement
  const capIsA = match.team_a_id !== rival.teamId;
  const fill = async (page: Page, scoreCaptain: number, scoreRival: number) => {
    // Mode serveur (serveur DatHost d'un autre test) : formulaire de secours replié
    const secours = page.getByText("Partie jouée hors serveur (secours)");
    if (await secours.isVisible()) await secours.click();
    await page.getByLabel("Carte jouée 1").fill("Mirage");
    const labels = await page.getByLabel(/Manches de .*, carte 1/).all();
    await labels[0].fill(String(capIsA ? scoreCaptain : scoreRival));
    await labels[1].fill(String(capIsA ? scoreRival : scoreCaptain));
  };
  await cap.goto(`/matchs/${match.id}`);
  await fill(cap, 13, 4);
  await expect(cap.getByText(`Vainqueur : ${teamName}`)).toBeVisible();
  await cap.getByRole("button", { name: "Déclarer la partie" }).click();
  await expect(cap.getByText(/Partie déclarée/)).toBeVisible();
  await riv.goto(`/matchs/${match.id}`);
  await riv.getByLabel("Pourquoi contestez-vous ?").fill("Le score réel était 13-11, capture à l'appui.");
  await riv.getByRole("button", { name: "Contester" }).click();
  await riv.getByRole("dialog").getByRole("button", { name: "Confirmer" }).click();
  await expect(riv.getByText(/Match en litige/)).toBeVisible();
  const [st] = await sql<{ points: number }>("select coalesce(sum(points), 0)::int as points from public.standings where tournament_id = $1", [tournament]);
  expect(st.points).toBe(0);

  // 7. L'administration tranche et saisit le score officiel
  await adm.goto("/admin/litiges");
  const dispute = adm.locator("div.glass", { hasText: "Le score réel était 13-11" }).first();
  await dispute.getByLabel("Décision motivée, expliquée aux équipes").fill("Capture vérifiée : 13-11.");
  await dispute.getByRole("button", { name: "Signalement fondé" }).click();
  await expect(adm.getByText("Litige clos.")).toBeVisible();
  await adm.goto(`/admin/matchs?match=${match.id}`);
  await adm.getByLabel("Carte jouée 1").fill("Mirage");
  const inputs = await adm.getByLabel(/Manches de .*, carte 1/).all();
  await inputs[0].fill(capIsA ? "13" : "11");
  await inputs[1].fill(capIsA ? "11" : "13");
  await adm.getByLabel("Justification de la décision").fill("Score vérifié sur capture après litige.");
  await adm.getByRole("button", { name: "Enregistrer la décision" }).click();
  await expect(adm.getByText("Décision enregistrée.")).toBeVisible();

  // 8. Classement public à jour
  const pub = await (await browser.newContext()).newPage();
  await pub.goto("/poules");
  const row = pub.getByRole("row", { name: new RegExp(teamName) });
  await expect(row).toContainText("3");
  await expect(row).toContainText("+2");

  // 9. Arbre créé au tirage, rempli à la fin de la poule (finale directe en BO3) ; finale saisie par l'administration → champion
  await pub.goto("/playoffs");
  await expect(pub.getByRole("heading", { name: "Finale" })).toBeVisible();
  await expect(pub.getByRole("link", { name: new RegExp(teamName) })).toBeVisible();
  const [final] = await sql<{ id: string; team_a_id: string }>("select id, team_a_id from public.matches where tournament_id = $1 and phase = 'playoffs'", [tournament]);
  const capFinalA = final.team_a_id !== rival.teamId;
  await adm.goto(`/admin/matchs?match=${final.id}`);
  const maps = await adm.getByLabel(/Manches de .*, carte/).all();
  const scores = capFinalA ? ["13", "7", "13", "9"] : ["7", "13", "9", "13"];
  for (const [i, v] of scores.entries()) await maps[i].fill(v);
  await adm.getByLabel("Carte jouée 1").fill("Inferno");
  await adm.getByLabel("Carte jouée 2").fill("Nuke");
  await adm.getByLabel("Justification de la décision").fill("Finale jouée en présence de l'organisation.");
  await adm.getByRole("button", { name: "Enregistrer la décision" }).click();
  await expect(adm.getByText("Décision enregistrée.")).toBeVisible();

  await pub.goto("/palmares");
  await expect(pub.getByText(teamName)).toBeVisible();
});
