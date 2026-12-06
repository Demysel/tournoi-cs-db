import { expect, type Page } from "@playwright/test";

process.loadEnvFile(".env.test.local");
export const PASSWORD = "MotDePasse-123";

export async function login(page: Page, email: string, password = PASSWORD) {
  await page.goto("/connexion");
  await page.getByLabel("Adresse e-mail").fill(email);
  await page.getByLabel("Mot de passe").fill(password);
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page).toHaveURL(/\/espace$/);
}

/** Dernier lien reçu par e-mail (Mailpit, pile locale) pour cette adresse. */
export async function mailLink(email: string, contains: string): Promise<string> {
  const api = process.env.MAILPIT_URL!;
  for (let i = 0; i < 30; i++) {
    const list = await (await fetch(`${api}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`)).json();
    for (const m of list.messages ?? []) {
      const full = await (await fetch(`${api}/api/v1/message/${m.ID}`)).json();
      const link = String(full.HTML ?? full.Text).match(/https?:\/\/[^"'\s<>]+/g)?.find((l: string) => l.includes(contains));
      if (link) return link.replaceAll("&amp;", "&");
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Aucun e-mail pour ${email}`);
}

/** Clique un bouton qui ouvre la boîte de confirmation, puis confirme. */
export async function confirmClick(page: Page, name: string | RegExp) {
  await page.getByRole("button", { name }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Confirmer" }).click();
}

/** Dans N jours, à hh:30, au format d'un champ datetime-local (heure de Paris). */
export function localSlot(days: number, hour = 20) {
  const d = new Date(Date.now() + days * 86_400_000);
  return `${d.toISOString().slice(0, 10)}T${String(hour).padStart(2, "0")}:30`;
}
