// Addendum 2, §3 et §11, par l'interface : un visiteur sans compte consulte toutes les pages publiques ; le résultat
// confirmé est affiché, le litige et le résultat non confirmé ne le sont pas, ni le motif d'un refus, ni un nom réel.
import { expect, test } from "@playwright/test";
import { bo1, closeSql, drawAndLaunch, makeAgency, makeOpenTournament, makeTeam, makeUser, matchesOf, ok, publishedRules, registerTeams, sql, uid } from "../db/helpers";

test.afterAll(closeSql);

test("consultation sans connexion, sans litige ni information interne", async ({ page }) => {
  test.setTimeout(120_000);
  const admin = await makeUser({ admin: true });
  const agency = await makeAgency(admin, `Agence ${uid()}`);
  const t = await makeOpenTournament(admin);
  const teams = await registerTeams(admin, t, agency, 3);
  const refused = await makeTeam(agency, 0, t);
  const reg = await ok<string>(refused.captain.db, "register_team", { p_tournament: t, p_team: refused.teamId, p_rules_id: await publishedRules(admin.db, t) });
  await ok(admin.db, "admin_decide_registration", { p_registration: reg, p_approve: false, p_note: "Motif interne confidentiel" });
  await drawAndLaunch(admin, t, [teams.map((x) => x.teamId)]);
  const cap = new Map(teams.map((x) => [x.teamId, x.captain]));
  const [m1, m3] = await matchesOf(t, "groups");
  const r1 = await ok<string>(cap.get(m1.team_a_id)!.db, "declare_result", { p_match: m1.id, p_maps: bo1(13, 6) });
  await ok(cap.get(m1.team_b_id)!.db, "respond_result", { p_result: r1, p_confirm: true });
  const r3 = await ok<string>(cap.get(m3.team_a_id)!.db, "declare_result", { p_match: m3.id, p_maps: bo1(13, 2) });
  await ok(cap.get(m3.team_b_id)!.db, "respond_result", { p_result: r3, p_confirm: false, p_comment: "Score faux" });

  const forbidden = /Litige|Motif interne|Score faux|@example\.test|Nom[0-9a-f]{8}|7656119\d{10}/;
  for (const path of ["/", "/tournoi", "/reglement", "/equipes", `/equipes/${teams[0].teamId}`, "/poules", "/calendrier",
    "/resultats", "/playoffs", "/palmares", "/statistiques", "/annonces", `/matchs/${m1.id}`, `/matchs/${m3.id}`]) {
    const res = await page.goto(path);
    expect(res!.status(), path).toBe(200);
    await expect(page.locator("main"), path).not.toContainText(forbidden);
  }
  await page.goto(`/matchs/${m1.id}`);
  await expect(page.locator("main")).toContainText("13");
  await page.goto(`/matchs/${m3.id}`);
  await expect(page.locator("main")).toContainText("Résultat à confirmer");
  await page.goto("/equipes");
  const [{ name }] = await sql<{ name: string }>("select name from public.teams where id = $1", [refused.teamId]);
  await expect(page.locator("main")).toContainText(name); // l'équipe reste publique, son refus non
  await expect(page.locator("main")).not.toContainText(/refusée/i);
});
