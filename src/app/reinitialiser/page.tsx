import type { Metadata } from "next";
import { NewPasswordForm } from "@/components/auth-forms";
import { AuthShell } from "@/components/auth-shell";
import { LinkButton, Notice } from "@/components/ui";
import { getViewer } from "@/lib/data";

export const metadata: Metadata = { title: "Nouveau mot de passe" };

// On arrive ici après /auth/confirm (lien de réinitialisation vérifié, session ouverte).
export default async function ReinitialiserPage() {
  const viewer = await getViewer();
  return (
    <AuthShell eyebrow="Mon espace" title="Nouveau mot de passe">
      {viewer ? (
        <NewPasswordForm />
      ) : (
        <div className="grid gap-4">
          <Notice tone="bad">Ce lien n&apos;est plus valable. Demandez-en un nouveau.</Notice>
          <LinkButton href="/mot-de-passe-oublie" variant="glass">Recevoir un nouveau lien</LinkButton>
        </div>
      )}
    </AuthShell>
  );
}
