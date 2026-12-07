// E-mails par modèle Brevo : clé rangée dans le coffre (super-administrateur, jamais journalisée), modèle choisi
// pour l'envoi avec ses paramètres, mise en page de secours sans modèle, réponse de création prise en compte.
// Aucun appel réel à Brevo : la pile locale envoie par Mailpit.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeSql, ko, makeUser, ok, sql, type User } from "./helpers";

let admin: User;
let superadmin: User;
const KEY = `xkeysib-${"0".repeat(32)}-test`; // fictive

beforeAll(async () => {
  admin = await makeUser({ admin: true });
  superadmin = await makeUser({ superadmin: true });
});
afterAll(async () => {
  await sql("delete from vault.secrets where name = 'brevo_api_key'");
  await sql("update private.app_config set brevo_template_id = null, brevo_template_request = null");
  await closeSql();
});

const payload = async (params: object | null) =>
  (await sql<{ p: Record<string, unknown> }>("select private.brevo_payload('a@example.test', 'Objet', '<p>secours</p>', $1::jsonb) as p",
    [params === null ? null : JSON.stringify(params)]))[0].p;

describe("modèle Brevo", () => {
  it("clé API : super-administrateur seul, format contrôlé, rangée dans le coffre, jamais journalisée", async () => {
    expect(await ko(admin.db, "admin_set_brevo_key", { p_key: KEY })).toMatch(/super-administrateur/);
    expect(await ko(superadmin.db, "admin_set_brevo_key", { p_key: "xsmtpsib-abc" })).toMatch(/xkeysib-/);
    await ok(superadmin.db, "admin_set_brevo_key", { p_key: KEY });
    await ok(superadmin.db, "admin_set_brevo_key", { p_key: `${KEY}2` }); // remplacement
    const secrets = await sql<{ s: string }>("select decrypted_secret as s from vault.decrypted_secrets where name = 'brevo_api_key'");
    expect(secrets).toEqual([{ s: `${KEY}2` }]);
    const logs = await sql<{ d: string }>("select details::text as d from public.audit_logs where action = 'site.brevo_key'");
    expect(logs.length).toBeGreaterThanOrEqual(2);
    expect(logs.some((l) => l.d.includes("xkeysib"))).toBe(false);
    const cfg = await ok<Record<string, unknown>>(admin.db, "admin_site_config");
    expect(cfg.brevo_key).toBe(true);
    expect(JSON.stringify(cfg)).not.toContain("xkeysib");
  });

  it("envoi : modèle et paramètres s'il existe, mise en page de secours sinon", async () => {
    await ok(superadmin.db, "admin_set_brevo_template", { p_id: null });
    expect(await payload({ title: "T" })).toMatchObject({ subject: "Objet", htmlContent: "<p>secours</p>" });
    expect(await payload({ title: "T" })).not.toHaveProperty("templateId");

    expect(await ko(admin.db, "admin_set_brevo_template", { p_id: 7 })).toMatch(/super-administrateur/);
    await ok(superadmin.db, "admin_set_brevo_template", { p_id: 7 });
    const p = await payload({ title: "Match nul", body: "Ligne 1\nLigne 2", button: null, link: null });
    expect(p).toMatchObject({ subject: "Objet", templateId: 7, to: [{ email: "a@example.test" }] });
    expect(p).not.toHaveProperty("htmlContent");
    const params = p.params as Record<string, string>;
    expect(params).toMatchObject({ title: "Match nul", body: "Ligne 1\nLigne 2", button: "Ouvrir le site" }); // bouton par défaut
    expect(params.logo).toMatch(/\/logo-email\.png$/);
    expect(await payload(null)).toHaveProperty("htmlContent"); // appel sans paramètres : secours
  });

  it("création du modèle : refusée sans clé ; numéro repris de la réponse de Brevo ; refus affiché", async () => {
    await sql("delete from vault.secrets where name = 'brevo_api_key'");
    expect(await ko(superadmin.db, "admin_create_brevo_template")).toMatch(/clé API Brevo/);

    const [{ id }] = await sql<{ id: number }>(
      "insert into net._http_response (id, status_code, content, created) values ((select coalesce(max(id), 0) + 1000 from net._http_response), 201, '{\"id\": 42}', now()) returning id");
    await sql("update private.app_config set brevo_template_id = null, brevo_template_request = $1", [id]);
    expect((await ok<Record<string, unknown>>(admin.db, "admin_site_config")).brevo_template_id).toBe(42);
    expect((await sql<{ t: number }>("select brevo_template_id as t from private.app_config"))[0].t).toBe(42);

    const [{ id: bad }] = await sql<{ id: number }>(
      "insert into net._http_response (id, status_code, content, created) values ((select max(id) + 1 from net._http_response), 400, '{\"code\":\"invalid_parameter\",\"message\":\"sender is invalid\"}', now()) returning id");
    await sql("update private.app_config set brevo_template_id = null, brevo_template_request = $1", [bad]);
    const cfg = await ok<Record<string, unknown>>(admin.db, "admin_site_config");
    expect(cfg.brevo_template_id).toBeNull();
    expect(cfg.brevo_template_error).toMatch(/refusé.*400.*sender is invalid/);
  });

  it("e-mail d'essai envoyé à sa propre adresse", async () => {
    await sql("delete from net.http_request_queue"); // annonces des tests précédents à tous les comptes de test
    await ok(admin.db, "admin_send_test_email");
    for (let i = 0; i < 40; i++) {
      const list = await (await fetch(`${process.env.MAILPIT_URL}/api/v1/search?query=${encodeURIComponent(`to:"${admin.email}"`)}`)).json();
      if ((list.messages ?? []).some((m: { Subject: string }) => m.Subject === "E-mail d'essai du tournoi")) return;
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error("E-mail d'essai non reçu");
  });
});
